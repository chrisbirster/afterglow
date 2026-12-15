import type { FileHandle } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

type UploadOptions = {
  file: FileHandle;
  size: number;
  metadata: Record<string, unknown>;
  session?: string;
  accessToken: (forceRefresh?: boolean) => Promise<string>;
  checkpoint: (session: string, offset: number) => void;
  fetcher?: typeof fetch;
};

const path = "/upload/youtube/v3/videos";
const startUrl = `https://www.googleapis.com${path}?uploadType=resumable&part=snippet%2Cstatus&notifySubscribers=false`;
const chunkSize = 8 * 1024 * 1024; // Fixed multiple of 256 KiB except the final chunk.
const mime = "video/mp4";
const uncertain = "YouTube may have received the video. Check YouTube Studio before starting another upload.";

function validateSession(value: string | null): string {
  const url = value && URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    !["www.googleapis.com", "youtube.googleapis.com"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.pathname !== path ||
    url.searchParams.getAll("upload_id").length !== 1 ||
    !url.searchParams.get("upload_id")?.trim() ||
    url.searchParams.getAll("uploadType").some((type) => type !== "resumable")
  ) {
    throw new Error("Missing or untrusted YouTube upload session. No video bytes were sent.");
  }
  return url.href;
}

async function readChunk(file: FileHandle, offset: number, length: number) {
  const bytes = new Uint8Array(length);
  let filled = 0;
  try {
    while (filled < length) {
      const { bytesRead } = await file.read(bytes, filled, length - filled, offset + filled);
      if (!bytesRead) throw new Error();
      filled += bytesRead;
    }
  } catch {
    throw new Error(
      "Cannot read the full video chunk. Check that the original file is still available and unchanged.",
    );
  }
  return bytes;
}

// Never include a session URL, token, raw fetch exception or server message in an error.
async function request(
  options: UploadOptions,
  url: string,
  init: RequestInit,
): Promise<Response | undefined> {
  const post = init.method === "POST";
  for (const refresh of [false, true]) {
    let token: string;
    try {
      token = await options.accessToken(refresh);
      if (!token || /\s/.test(token)) throw new Error();
    } catch {
      throw new Error("Cannot authorize the YouTube upload. Check the connection and reconnect if needed.");
    }
    let response: Response;
    try {
      response = await (options.fetcher ?? fetch)(url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(post || !init.body ? 30_000 : 180_000),
        // Node rejects even a location-less 308 under redirect: 'error'. Inspect
        // PUT responses manually so only Resume Incomplete can get through.
        redirect: post ? "error" : "manual",
      });
    } catch {
      return undefined;
    }
    const { status } = response;
    if (status >= 300 && status < 400 && (status !== 308 || post || response.headers.has("location"))) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Unexpected redirect from YouTube. Upload stopped.");
    }
    if (status !== 401) return response;
    await response.body?.cancel().catch(() => {});
  }
  throw new Error("YouTube authorization failed. Reconnect the channel.");
}

// Only a small JSON resource or error is expected, even for a huge MP4.
async function payload(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      length += value.length;
      if (length > 256 * 1024) return null;
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function failure(response: Response): Promise<Error | undefined> {
  const status = response.status;
  const body = (await payload(response)) as { error?: { errors?: { reason?: string }[] } } | null;
  const reason = body?.error?.errors?.[0]?.reason;
  if (reason === "uploadLimitExceeded") {
    return new Error("The channel has reached its daily video upload limit. Try again later.");
  }
  if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
    return new Error(
      "YouTube API quota exhausted. Check project limits and any quota extension audit requirements.",
    );
  }
  if (
    [408, 429, 500, 502, 503, 504].includes(status) ||
    reason === "rateLimitExceeded" ||
    reason === "userRateLimitExceeded"
  )
    return undefined;
  if (status === 404 || status === 410)
    return new Error(`Upload session expired or unavailable. ${uncertain}`);
  if (status === 403)
    return new Error("YouTube denied the upload. Check channel permissions and any project audit notices.");
  if (status === 400)
    return new Error("YouTube rejected the request. Check the video metadata and upload settings.");
  return new Error(`YouTube rejected the upload (HTTP ${status}).`);
}

async function start(options: UploadOptions): Promise<string> {
  let body: string;
  try {
    body = JSON.stringify(options.metadata);
  } catch {
    throw new Error("Cannot encode the video metadata.");
  }
  const response = await request(options, startUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "X-Upload-Content-Type": mime,
      "X-Upload-Content-Length": String(options.size),
    },
    body,
  });
  if (response?.status !== 200) {
    const error = response && (await failure(response));
    if (!error && (response?.status === 429 || response?.status === 403)) {
      throw new Error("YouTube upload rate limit reached. Try again later.");
    }
    throw (
      error ??
      new Error("Unable to open a YouTube upload session. No video bytes were sent. Try again later.")
    );
  }
  await response.body?.cancel().catch(() => {});
  return validateSession(response.headers.get("location"));
}

function nextByte(response: Response, offset: number, upperBound: number): number {
  const range = response.headers.get("range");
  const match = range?.match(/^bytes=0-(\d+)$/i);
  const next = range === null ? 0 : Number(match?.[1]) + 1;
  if (!Number.isSafeInteger(next) || next < offset || next > upperBound) {
    throw new Error(
      "YouTube reported an inconsistent upload range. Resume the saved session to check its status.",
    );
  }
  return next;
}

async function waitToResume(failures: number, response?: Response) {
  if (failures > 5) throw new Error(`Upload stalled. Resume the saved session later. ${uncertain}`);
  const after = response?.headers.get("retry-after");
  const requested =
    after && /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after ?? "") - Date.now();
  const backoff = failures ? 500 * 2 ** (failures - 1) + Math.random() * 250 : 0;
  const delay = Math.max(backoff, requested || 0);
  if (delay > 60_000) throw new Error("YouTube requested a longer pause. Resume the saved upload later.");
  if (delay > 0) await sleep(delay);
}

/** YouTube's saved session is authoritative, including after a lost final response. */
export async function upload(options: UploadOptions): Promise<string> {
  const { file, size } = options;
  if (!Number.isSafeInteger(size) || size < 1 || size > 256 * 1024 ** 3) {
    throw new Error("A YouTube video must be nonempty and at most 256 GiB.");
  }
  let probe = options.session !== undefined;
  const session = options.session === undefined ? await start(options) : validateSession(options.session);
  function save(offset: number) {
    try {
      options.checkpoint(session, offset);
    } catch {
      throw new Error(`Cannot save upload progress. Upload stopped. ${uncertain}`);
    }
  }
  // Persist the session before sending any bytes. Never create another session
  // inside the retry loop, even if the server no longer recognizes this one.
  if (!probe) save(0);
  let offset = 0;
  let sent = probe ? size : 0;
  let failures = 0;
  while (true) {
    if (!probe) sent = Math.min(offset + chunkSize, size);
    const response = await request(options, session, {
      method: "PUT",
      headers: {
        "Content-Type": mime,
        "Content-Length": String(probe ? 0 : sent - offset),
        "Content-Range": probe ? `bytes */${size}` : `bytes ${offset}-${sent - 1}/${size}`,
      },
      body: probe ? null : await readChunk(file, offset, sent - offset),
    });
    if (response?.status === 200 || response?.status === 201) {
      const resource = (await payload(response)) as { id?: unknown } | null;
      if (sent !== size) throw new Error(`Unexpected early upload completion. ${uncertain}`);
      if (typeof resource?.id === "string" && /^[\w-]{1,128}$/.test(resource.id)) {
        save(size);
        return resource.id;
      }
      // Headers arrived but the final resource was lost. Only probe for the ID.
      if (probe) throw new Error(`YouTube did not return a video ID. ${uncertain}`);
      save(size);
      offset = size;
      probe = true;
      continue;
    }
    if (response?.status === 308) {
      await response.body?.cancel().catch(() => {});
      const next = nextByte(response, offset, sent);
      const stalled = next === offset && (!probe || next === size);
      if (next > offset) failures = 0;
      if (stalled) failures++;
      save(next);
      offset = next;
      probe = offset === size;
      await waitToResume(stalled ? failures : 0, response);
      continue;
    }
    const error = response && (await failure(response));
    if (error) throw error;
    // Interrupted transfer or transient HTTP error. Do not guess which bytes landed.
    probe = true;
    await waitToResume(++failures, response);
  }
}
