import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { cover, draft, fields, Problem, withMovie, type Draft } from "./draft.ts";
import { upload } from "./upload.ts";
import { YouTube, type VideoState } from "./youtube.ts";

type Account = { channelId: string; title: string; accessToken: (refresh?: boolean) => Promise<string> };
type Stage = "queued" | "uploading" | "processing" | "ready" | "failed" | "interrupted" | "released";
type Job = {
  id: string;
  channelId: string;
  request: Draft;
  fingerprint: string;
  thumbnailHash?: string;
  size: number;
  offset: number;
  session?: string;
  videoId?: string;
  stage: Stage;
  skipThumbnail?: boolean;
  lastVerified?: VideoState;
  error?: string;
  createdAt: string;
};
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

function view(job: Job) {
  return {
    id: job.id,
    channelId: job.channelId,
    stage: job.stage,
    createdAt: job.createdAt,
    file: job.request.file,
    title: job.request.snippet.title,
    offset: job.offset,
    size: job.size,
    thumbnailSkipped: job.skipThumbnail ?? false,
    videoId: job.videoId,
    lastVerified: job.lastVerified,
    error: job.error,
    studio: job.videoId ? "https://studio.youtube.com/video/" + job.videoId + "/edit" : undefined,
  };
}

// Google adapters return fixed messages. Never forward native filesystem errors or upstream bodies.
export function safeError(err: unknown) {
  if (err instanceof Problem) return err.message;
  if (!(err instanceof Error) || "code" in err || /https?:|Bearer |[\r\n]/i.test(err.message))
    return "Operation failed. Check local files, permissions and YouTube Studio before retrying.";
  return err.message;
}

function target(raw: unknown, videoId: string) {
  const input = fields(raw, ["videoId", "privacyStatus", "publishAt"]);
  if (input.videoId !== videoId) throw new Problem(409, "Confirm the exact videoId before publishing.");
  const { privacyStatus, publishAt } = input;
  if ((privacyStatus === "public" || privacyStatus === "unlisted") && publishAt === undefined)
    return { privacyStatus } as const;
  if (
    privacyStatus === "private" &&
    typeof publishAt === "string" &&
    Number.isFinite(Date.parse(publishAt)) &&
    Date.parse(publishAt) > Date.now()
  ) {
    return { privacyStatus, publishAt } as const;
  }
  throw new Problem(400, "Use public or unlisted, or private with a future publishAt time.");
}

type Options = {
  account: Account;
  dir: string;
  media: string;
  fetcher?: typeof fetch;
  pollIntervalMs?: number;
};

export class Publisher {
  readonly #options: Options;
  readonly #youtube: YouTube;
  readonly #folder: string;
  readonly #jobs = new Map<string, Job>();
  readonly #publishing = new Set<string>();
  #tail = Promise.resolve();

  constructor(options: Options) {
    this.#options = options;
    this.#youtube = new YouTube(options.account, options.fetcher);
    this.#folder = join(options.dir, "jobs", digest(options.account.channelId));
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(this.#folder)) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
      const job: Job = JSON.parse(readFileSync(join(this.#folder, name), "utf8"));
      if (job.channelId !== options.account.channelId || name !== job.id + ".json")
        throw new Error("Invalid upload history.");
      if (["queued", "uploading", "processing"].includes(job.stage)) job.stage = "interrupted";
      this.#jobs.set(job.id, job);
    }
  }

  #save(job: Job) {
    const temp = join(this.#folder, randomBytes(12).toString("hex") + ".tmp");
    try {
      writeFileSync(temp, JSON.stringify(job), { flag: "wx", mode: 0o600, flush: true });
      renameSync(temp, join(this.#folder, job.id + ".json"));
      this.#jobs.set(job.id, job);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  #find(id: string) {
    const job = this.#jobs.get(id);
    if (!job) throw new Problem(404, "Unknown upload for this channel.");
    return job;
  }
  get(id: string) {
    return view(this.#find(id));
  }
  list() {
    return Array.from(this.#jobs.values(), view).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async channel() {
    await this.#youtube.verifyChannel();
    const { channelId, title } = this.#options.account;
    return { channelId, title };
  }

  async live(id: string) {
    const job = this.#find(id);
    if (!job.videoId) throw new Problem(409, "No YouTube video ID yet.");
    return this.#youtube.video(job.videoId);
  }

  async create(raw: unknown) {
    const request = draft(raw);
    const { media, account } = this.#options;
    const { channelId } = account;
    const id = digest(JSON.stringify([channelId, request.file])).slice(0, 32);
    const info = await withMovie(media, request.file, async (_, fingerprint, size) => ({
      fingerprint,
      size,
    }));
    const thumbnailHash = request.thumbnail
      ? digest((await cover(media, request.thumbnail)).bytes)
      : undefined;
    // No await between this check and the durable enqueue. Concurrent identical requests share a job.
    const existing = this.#jobs.get(id);
    if (existing) {
      if (
        existing.fingerprint !== info.fingerprint ||
        existing.thumbnailHash !== thumbnailHash ||
        JSON.stringify(existing.request) !== JSON.stringify(request)
      ) {
        throw new Problem(409, "This filename already has an upload with different media or metadata.");
      }
      return view(existing);
    }
    return this.#enqueue({
      id,
      channelId,
      request,
      ...info,
      thumbnailHash,
      offset: 0,
      stage: "queued",
      createdAt: new Date().toISOString(),
    });
  }

  retry(id: string, raw: unknown = {}) {
    const job = this.#find(id);
    if (job.stage !== "failed" && job.stage !== "interrupted")
      throw new Problem(409, "Only failed or interrupted jobs can be retried.");
    const { skipThumbnail } = fields(raw, ["skipThumbnail"]);
    if (skipThumbnail !== undefined && typeof skipThumbnail !== "boolean")
      throw new Problem(400, "Use a boolean for skipThumbnail.");
    if (skipThumbnail && (!job.videoId || !job.request.thumbnail))
      throw new Problem(409, "Only an uploaded video with a requested thumbnail can skip that step.");
    job.skipThumbnail = skipThumbnail === true;
    return this.#enqueue(job);
  }

  #enqueue(job: Job) {
    job.stage = "queued";
    delete job.error;
    this.#save(job);
    // Serialize media transfers. YouTube may process several finished uploads concurrently.
    this.#tail = this.#tail.then(async () => {
      try {
        await this.#transfer(job);
        void this.#finish(job).catch((err) => this.#failed(job, err));
      } catch (err) {
        this.#failed(job, err);
      }
    });
    return view(job);
  }

  #failed(job: Job, err: unknown) {
    job.stage = "failed";
    job.error = safeError(err);
    try {
      this.#save(job);
    } catch {
      console.error("Could not persist upload failure. Check state directory.");
    }
  }

  async #transfer(job: Job) {
    const { media, account, fetcher } = this.#options;
    const { file: name, snippet, status } = job.request;
    await this.#youtube.verifyChannel();
    if (!job.videoId) {
      job.stage = "uploading";
      this.#save(job);
      await withMovie(media, name, async (file, fingerprint, size) => {
        if (fingerprint !== job.fingerprint)
          throw new Error("Source file changed. Restore it before resuming.");
        job.videoId = await upload({
          file,
          size,
          metadata: { snippet, status },
          accessToken: account.accessToken,
          session: job.session,
          fetcher,
          checkpoint: (session, offset) => {
            job.session = session;
            job.offset = offset;
            this.#save(job);
          },
        });
      });
    }
    delete job.session;
    job.stage = "processing";
    this.#save(job);
  }

  async #finish(job: Job) {
    const id = job.videoId!;
    for (let i = 0; i < 61; i++) {
      if (i) await sleep(this.#options.pollIntervalMs ?? 30_000);
      const state = await this.#youtube.video(id);
      if (state.privacyStatus !== "private" || state.publishAt)
        throw new Error("The upload is no longer an unscheduled private video. Check YouTube Studio.");
      if (state.uploadStatus === "uploaded") continue;
      if (state.uploadStatus !== "processed")
        throw new Error("YouTube could not process this video. Check Studio.");
      if (job.request.thumbnail && !job.skipThumbnail) {
        const { bytes, mime } = await cover(this.#options.media, job.request.thumbnail);
        if (digest(bytes) !== job.thumbnailHash)
          throw new Error("Restore the original thumbnail before retrying.");
        await this.#youtube.thumbnail(id, bytes, mime);
      }
      job.lastVerified = state;
      job.stage = "ready";
      this.#save(job);
      return;
    }
    throw new Error("YouTube is still processing. Retry later to check again without re-uploading.");
  }

  async publish(id: string, raw: unknown) {
    const job = this.#find(id);
    if (!job.videoId || !["ready", "released"].includes(job.stage) || this.#publishing.has(id))
      throw new Problem(409, "Wait for the private upload to be ready and finish any previous release.");
    const requested = target(raw, job.videoId);
    if (
      job.stage === "released" &&
      (requested.privacyStatus !== job.lastVerified?.privacyStatus ||
        (requested.publishAt &&
          Date.parse(requested.publishAt) !== Date.parse(job.lastVerified?.publishAt ?? "")))
    ) {
      throw new Problem(409, "Release already confirmed. Manage further changes in Studio.");
    }
    this.#publishing.add(id);
    try {
      await this.#youtube.verifyChannel();
      const result = await this.#youtube.publish(job.videoId, requested);
      job.lastVerified = result;
      job.stage = "released";
      this.#save(job);
      return view(job);
    } finally {
      this.#publishing.delete(id);
    }
  }
}
