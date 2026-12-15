export interface VideoState {
  id: string;
  privacyStatus: string;
  publishAt?: string;
  uploadStatus: string;
  title: string;
  containsSyntheticMedia?: boolean;
  selfDeclaredMadeForKids?: boolean;
}

type Account = { channelId: string; accessToken: (forceRefresh?: boolean) => Promise<string> };
type Target = { privacyStatus: "public" | "unlisted" | "private"; publishAt?: string };

const api = "https://youtube.googleapis.com/youtube/v3";
const thumbnails = "https://youtube.googleapis.com/upload/youtube/v3/thumbnails/set";
const disclosures = ["selfDeclaredMadeForKids", "containsSyntheticMedia"] as const;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function items(value: unknown): unknown[] {
  if (!object(value) || !Array.isArray(value.items)) throw new Error("Invalid YouTube list response.");
  return value.items;
}

function apiError(status: number, data: unknown): Error {
  // Never copy Google's text, headers, OAuth exceptions or request parameters into logs.
  const error = object(data) && object(data.error) ? data.error : undefined;
  const reasons = Array.isArray(error?.errors) ? error.errors.filter(object).map((item) => item.reason) : [];
  if (status === 401) return new Error("YouTube authentication failed. Reconnect this account.");
  if (status === 429 || reasons.some((r) => typeof r === "string" && /quota|rateLimit|dailyLimit/i.test(r))) {
    return new Error("YouTube quota or rate limit reached. Try again later.");
  }
  if (reasons.includes("forbiddenPrivacySetting")) {
    return new Error("YouTube blocked the visibility change. Check channel restrictions in YouTube Studio.");
  }
  if (status === 403)
    return new Error("YouTube denied access. Check the connected channel and OAuth permissions.");
  if (status === 404) return new Error("YouTube could not find the requested resource.");
  if (status === 409 || status === 412)
    return new Error("The video changed. Review its current status in YouTube Studio.");
  return new Error(`YouTube request failed (HTTP ${status}). Check YouTube Studio before retrying.`);
}

// Date.parse alone normalizes nonexistent days and accepts local times without a zone.
function validTimestamp(value: unknown): value is string {
  const parts =
    typeof value === "string" &&
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(
      value,
    );
  const day = parts ? Date.parse(parts[1] + "T00:00:00Z") : NaN;
  return (
    !!parts &&
    Number.isFinite(day) &&
    new Date(day).toISOString().slice(0, 10) === parts[1] &&
    Number.isFinite(Date.parse(value))
  );
}

function checkSchedule(value: string): void {
  if (!validTimestamp(value)) {
    throw new Error("Use a valid RFC 3339 publishAt timestamp with seconds and a time zone.");
  }
  if (Date.parse(value) <= Date.now()) throw new Error("publishAt must be in the future.");
}

function effective(state: VideoState, target: Target): boolean {
  if (state.privacyStatus !== target.privacyStatus) return false;
  if (!state.publishAt || !target.publishAt) return state.publishAt === target.publishAt;
  // Date.parse truncates fractions beyond milliseconds. Don't mistake a rounded schedule for an exact replay.
  const fraction = (s: string) => /\.(\d+)/.exec(s)?.[1]?.replace(/0+$/, "") ?? "";
  return (
    Date.parse(state.publishAt) === Date.parse(target.publishAt) &&
    fraction(state.publishAt) === fraction(target.publishAt)
  );
}

export class YouTube {
  readonly #account: Account;
  readonly #fetcher: typeof fetch;

  constructor(account: Account, fetcher: typeof fetch = fetch) {
    this.#account = account;
    this.#fetcher = fetcher;
  }

  async #request(url: string, init: RequestInit = {}, publishAt?: string): Promise<unknown> {
    for (const refresh of [false, true]) {
      let token: string;
      try {
        token = await this.#account.accessToken(refresh);
      } catch {
        throw new Error("Could not authorize YouTube. Check the connection and reconnect if needed.");
      }
      if (typeof token !== "string" || !token || /\s/.test(token)) {
        throw new Error("Invalid YouTube access token. Reconnect this account.");
      }
      // YouTube publishes a past schedule immediately. Recheck after network I/O and token refresh.
      if (publishAt !== undefined) checkSchedule(publishAt);
      let response: Response;
      try {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${token}`);
        response = await this.#fetcher(url, {
          ...init,
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new Error("Could not reach YouTube. Check YouTube Studio before retrying.");
      }
      const data: unknown = await response.json().catch(() => undefined);
      if (response.status === 401 && !refresh) continue;
      if (!response.ok) throw apiError(response.status, data);
      return data;
    }
    throw new Error("YouTube authentication failed.");
  }

  async verifyChannel(): Promise<void> {
    const response = await this.#request(`${api}/channels?part=id&mine=true&maxResults=2`);
    const channels = items(response);
    if (
      !object(response) ||
      response.nextPageToken ||
      channels.length !== 1 ||
      !object(channels[0]) ||
      !this.#account.channelId ||
      channels[0].id !== this.#account.channelId
    ) {
      throw new Error("The connected YouTube channel does not match the configured channel.");
    }
  }

  async #read(id: string) {
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw new Error("Expected one YouTube video ID.");
    const list = items(await this.#request(`${api}/videos?part=snippet,status&id=${id}`));
    const video = list[0];
    if (list.length !== 1 || !object(video) || video.id !== id) {
      throw new Error("YouTube video not found or unavailable to this account.");
    }
    const { snippet, status, etag } = video;
    if (!object(snippet) || !this.#account.channelId || snippet.channelId !== this.#account.channelId) {
      throw new Error("This video does not belong to the configured YouTube channel.");
    }
    if (
      typeof snippet.title !== "string" ||
      !object(status) ||
      typeof status.privacyStatus !== "string" ||
      typeof status.uploadStatus !== "string"
    )
      throw new Error("Incomplete YouTube video response.");

    const state: VideoState = {
      id,
      title: snippet.title,
      privacyStatus: status.privacyStatus,
      uploadStatus: status.uploadStatus,
    };
    if (status.publishAt !== undefined) {
      if (!validTimestamp(status.publishAt)) {
        throw new Error("Invalid YouTube schedule. Review it in YouTube Studio.");
      }
      state.publishAt = status.publishAt;
    }
    for (const key of disclosures) {
      const value = status[key];
      if (value === undefined) continue;
      if (typeof value !== "boolean") throw new Error("Invalid YouTube disclosure status.");
      state[key] = value;
    }
    return { state, status, etag };
  }

  async video(id: string): Promise<VideoState> {
    return (await this.#read(id)).state;
  }

  async thumbnail(id: string, bytes: Uint8Array, mime: "image/jpeg" | "image/png"): Promise<void> {
    if (
      (mime !== "image/jpeg" && mime !== "image/png") ||
      bytes.length < 4 ||
      bytes.length > 50 * 1024 ** 2
    ) {
      throw new Error("Expected a JPEG or PNG thumbnail between 4 bytes and 50 MiB.");
    }
    const state = await this.video(id);
    if (state.uploadStatus !== "processed" || state.privacyStatus !== "private" || state.publishAt) {
      throw new Error("Set the thumbnail on a processed, private video before scheduling or publishing.");
    }
    const result = await this.#request(`${thumbnails}?uploadType=media&videoId=${id}`, {
      method: "POST",
      headers: { "Content-Type": mime },
      body: new Uint8Array(bytes),
    });
    if (!object(result) || !Array.isArray(result.items) || !object(result.items[0])) {
      throw new Error("YouTube did not confirm the thumbnail. Check YouTube Studio before retrying.");
    }
  }

  async publish(id: string, { privacyStatus, publishAt }: Target): Promise<VideoState> {
    if (publishAt !== undefined) {
      if (privacyStatus !== "private") throw new Error("Scheduled YouTube videos must be private.");
      checkSchedule(publishAt);
    } else if (privacyStatus !== "public" && privacyStatus !== "unlisted") {
      throw new Error("Immediate publication requires public or unlisted visibility.");
    }

    const target: Target = publishAt === undefined ? { privacyStatus } : { privacyStatus, publishAt };
    const { state, status, etag } = await this.#read(id);
    if (state.uploadStatus !== "processed")
      throw new Error("YouTube must finish processing the video first.");
    if (effective(state, target)) return state;
    if (state.privacyStatus !== "private") throw new Error("Refusing to change an already published video.");
    if (state.publishAt) throw new Error("The video is already scheduled. Review it in YouTube Studio.");

    // videos.update resets these three settings when omitted. Only send writable status fields.
    const { license, embeddable, publicStatsViewable } = status;
    if (
      (license !== "youtube" && license !== "creativeCommon") ||
      typeof embeddable !== "boolean" ||
      typeof publicStatsViewable !== "boolean"
    ) {
      throw new Error("YouTube did not return enough information to preserve existing video settings.");
    }
    const update = {
      ...target,
      license,
      embeddable,
      publicStatsViewable,
      selfDeclaredMadeForKids: state.selfDeclaredMadeForKids,
      containsSyntheticMedia: state.containsSyntheticMedia,
    };
    const headers = new Headers({ "Content-Type": "application/json" });
    if (etag !== undefined) {
      // YouTube returns the opaque ETag in JSON. HTTP requires a single quoted strong validator.
      if (typeof etag !== "string" || !/^(?:"[!#-~]+"|[!#-~]+)$/.test(etag)) {
        throw new Error("Invalid YouTube video version. Refresh its status before publishing.");
      }
      headers.set("If-Match", etag.startsWith('"') ? etag : `"${etag}"`);
    }
    await this.#request(
      `${api}/videos?part=status`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ id, status: update }),
      },
      publishAt,
    );

    const result = await this.video(id);
    if (result.uploadStatus !== "processed" || !effective(result, target)) {
      throw new Error(
        "YouTube did not confirm the requested visibility and schedule. Check YouTube Studio for restrictions.",
      );
    }
    return result;
  }
}
