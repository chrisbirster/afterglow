import { execFile } from "node:child_process";
import { chmod, link, lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const hour = 3600;
const fileOnly = ["-protocol_whitelist", "file", "-f", "mov"];
const ffmpeg = ["-nostdin", "-v", "error", "-xerror", "-n"];

function localMp4(name: string) {
  if (!/\.mp4$/i.test(name) || /[\x00-\x1f]|^[a-z][a-z0-9+.-]*:/i.test(name))
    throw new Error("Expected a local MP4 path.");
  return resolve(name);
}

async function probe(file: string) {
  if (!(await lstat(file)).isFile()) throw new Error("Use a regular MP4 file, without a link.");
  const { stdout } = await run("ffprobe", [
    "-v", "error", ...fileOnly, "-show_data_hash", "sha256", "-show_entries",
    "format=duration:stream=codec_name,width,height,pix_fmt,sample_rate,channels,start_time,duration,nb_frames,time_base,avg_frame_rate,extradata_hash",
    "-of", "json", "-i", file,
  ], { timeout: 60_000 });
  const { format, streams } = JSON.parse(stdout);
  const seconds = Number(format?.duration);
  const [video, audio] = streams;
  if (
    streams.length !== 2 || video?.codec_name !== "h264" || video.pix_fmt !== "yuv420p" ||
    video.width !== 1920 || video.height !== 1080 || video.avg_frame_rate !== "24/1" ||
    audio?.codec_name !== "aac" || audio.channels !== 2 || audio.sample_rate !== "44100" ||
    !video.extradata_hash || !audio.extradata_hash || !Number.isInteger(seconds) ||
    seconds < 60 || seconds > hour || seconds % 30 || Number(video.nb_frames) !== seconds * 24 ||
    [video, audio].some(s => Number(s.start_time) !== 0 || Number(s.duration) !== seconds)
  ) throw new Error(`Expected a 1080p24 H.264 / stereo 44.1 kHz AAC session with aligned 30s loops: ${basename(file)}`);
  return {
    seconds,
    signature: [video.time_base, video.extradata_hash, audio.time_base, audio.extradata_hash].join("/"),
  };
}

async function verifyHour(file: string) {
  if ((await probe(file)).seconds !== hour) throw new Error("Expected exactly one hour of audio and video.");
}

/** Repeat the supplied sessions in order. The last session may stop at the hour. */
export async function renderHour(inputs: string[], output: string) {
  const target = localMp4(output);
  if (!inputs.length) throw new Error("Supply at least one session.");
  const files = inputs.map(localMp4);
  try {
    await lstat(target);
    throw new Error("Refusing to overwrite an existing output.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const dir = await mkdtemp(join(dirname(target), ".afterglow-hour-"));
  try {
    const durations: number[] = [];
    let signature: string | undefined;
    let total = 0;
    for (const [index, file] of files.entries()) {
      if (total >= hour) throw new Error("An entire input would fall outside the hour.");
      const session = await probe(file);
      signature ??= session.signature;
      if (signature !== session.signature) throw new Error("Sessions need matching codecs and time bases.");
      durations.push(session.seconds);
      total += session.seconds;
      // Only numbered local names enter the concat script, even for paths with quotes.
      await symlink(file, join(dir, index + ".mp4"));
    }

    const chapters = [];
    const playlist: string[] = [];
    for (let seconds = 0; seconds < hour;) {
      const index = playlist.length % files.length;
      chapters.push({ startSeconds: seconds, source: basename(files[index]!) });
      playlist.push("file " + index + ".mp4\n");
      seconds += durations[index]!;
    }
    const list = join(dir, "list.txt");
    const movie = join(dir, "hour.mp4");
    await writeFile(list, playlist.join(""), { flag: "wx" });
    // Preserve zero-based video timestamps. Drop duplicate AAC priming packets
    // at joins (PTS <= previous PTS) and cap the last AAC packet and reordered
    // H.264 frames at 3600s. amount=0 keeps the compressed payloads unchanged.
    await run("ffmpeg", [
      ...ffmpeg, "-copyts", "-protocol_whitelist", "file", "-format_whitelist", "concat,mov",
      "-f", "concat", "-safe", "1", "-i", list, "-map", "0:v:0", "-map", "0:a:0",
      "-map_metadata", "-1", "-map_chapters", "-1", "-c", "copy",
      "-bsf:a", "noise=amount=0:drop='gt(n,0)*lte(pts,ld(0))+0*st(0,pts)',setts=duration='min(DURATION,3600/TB-PTS)'",
      "-bsf:v", "noise=amount=0:drop='gte(pts*tb,3600)'",
      "-t", String(hour), "-movflags", "+faststart", movie,
    ], { timeout: 900_000 });
    await verifyHour(movie);
    await chmod(movie, 0o600);
    // Atomic exclusive creation protects a file created while FFmpeg was running.
    await link(movie, target);
    return { output: target, seconds: hour, chapters };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Exercise a local live encoder. Never transmit bytes or read a stream key. */
export async function preflightHour(input: string) {
  const file = localMp4(input);
  await verifyHour(file);
  const { stdout } = await run("ffmpeg", [
    ...ffmpeg, ...fileOnly, "-i", file, "-map", "0:v:0", "-map", "0:a:0",
    "-t", "4", "-c:v", "libx264", "-preset", "veryfast", "-g", "48", "-sc_threshold", "0",
    "-b:v", "14M", "-minrate", "14M", "-maxrate", "14M", "-bufsize", "28M",
    "-x264-params", "nal-hrd=cbr", "-c:a", "aac", "-b:a", "128k",
    "-progress", "pipe:1", "-f", "null", "-",
  ], { timeout: 120_000 });
  if (!/^frame=96\s*$/m.test(stdout) || !stdout.includes("progress=end"))
    throw new Error("Incomplete local encoder sample.");
  return {
    seconds: hour, sampleSeconds: 4, keyframeSeconds: 2,
    result: "Local H.264/AAC encode passed. Network, sustained speed and live access remain untested.",
  };
}
