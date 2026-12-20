import type { Account } from "./youtube.ts";

export type Metrics = {
  views: number;
  engagedViews?: number;
  minutes: number;
  averageSeconds: number;
  averagePercentage: number;
};
export type CurvePoint = { ratio: number; watched: number };

const activity = [
  "views",
  "engagedViews",
  "estimatedMinutesWatched",
  "averageViewDuration",
  "averageViewPercentage",
];
const invalid = () => new Error("Invalid YouTube Analytics report.");

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

function validate(account: Account, ids: string[], start: string, end: string) {
  if (!validDate(start) || !validDate(end) || start > end) throw new Error("Invalid Analytics date range.");
  if (![account.channelId, ...ids].every((id) => typeof id === "string" && /^[\w-]{1,64}$/.test(id)))
    throw new Error("Invalid YouTube channel or video ID.");
}

function value(input: unknown) {
  // The API can encode numeric dimensions as decimal strings. Never coerce a blank or null to zero.
  const n = typeof input === "string" && /^\d+(?:\.\d+)?$/.test(input) ? Number(input) : input;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw invalid();
  return n;
}

function count(input: unknown) {
  const n = value(input);
  if (!Number.isSafeInteger(n)) throw invalid();
  return n;
}

function table(data: unknown, columns: string[]): unknown[][] {
  if (!data || typeof data !== "object" || !("columnHeaders" in data) || !Array.isArray(data.columnHeaders))
    throw invalid();
  const names = data.columnHeaders.map((header) => header?.name);
  const order = columns.map((name) => names.indexOf(name));
  if (order.some((i, col) => i < 0 && columns[col] !== "engagedViews")) throw invalid();
  if (names.length !== order.filter((i) => i >= 0).length) throw invalid();
  // Google omits rows when no data is available for the requested window.
  if (!("rows" in data)) return [];
  if (!Array.isArray(data.rows)) throw invalid();
  return data.rows.map((row) => {
    if (!Array.isArray(row) || row.length !== names.length) throw invalid();
    return order.map((i) => (i < 0 ? null : row[i]));
  });
}

async function query(account: Account, fetcher: typeof fetch, params: Record<string, string> & { metrics: string }) {
  const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  url.search = new URLSearchParams({ ids: "channel==" + account.channelId, ...params }).toString();
  for (const refresh of [false, true]) {
    let response: Response;
    try {
      const token = await account.accessToken(refresh);
      if (!token || /\s/.test(token)) throw invalid();
      response = await fetcher(url, {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error("Could not authorize or reach YouTube Analytics. Check your connection and sign-in.");
    }
    if (!response.ok) await response.body?.cancel().catch(() => {});
    if (response.status === 401 && !refresh) continue;
    if (response.status === 401 || response.status === 403)
      throw new Error("Check YouTube Analytics API enablement, quota and channel read access.");
    if (!response.ok) throw new Error(`YouTube Analytics failed (HTTP ${response.status}).`);
    const columns = [...(params.dimensions ? [params.dimensions] : []), ...params.metrics.split(",")];
    return table(await response.json().catch(() => undefined), columns);
  }
  throw invalid();
}

/** Only return IDs with reported observations, even if every requested video exists. */
export async function fetchMetrics(
  account: Account,
  ids: string[],
  start: string,
  end: string,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, Metrics>> {
  validate(account, ids, start, end);
  const videos = [...new Set(ids)];
  const result = new Map<string, Metrics>();
  // Page by disjoint filters. Each video contributes at most one row, so even tied videos fit
  // without unstable rank offsets or truncation by the top-video limit of 200.
  for (let i = 0; i < videos.length; i += 100) {
    const page = videos.slice(i, i + 100);
    const grouped = page.length > 1;
    const rows = await query(account, fetcher, {
      startDate: start,
      endDate: end,
      metrics: activity.join(","),
      filters: "video==" + page.join(","),
      // A singleton filter is a basic activity report, without the multi-value grouping dimension.
      ...(grouped ? { dimensions: "video", sort: "-views", maxResults: String(page.length) } : {}),
    });
    const remaining = new Set(page);
    for (const row of rows) {
      const id = grouped ? row.shift() : page[0];
      if (typeof id !== "string" || !remaining.delete(id)) throw invalid();
      const [views, engaged, minutes, averageSeconds, averagePercentage] = row;
      if ([views, minutes, averageSeconds, averagePercentage].includes(null)) continue;
      result.set(id, {
        views: count(views),
        ...(engaged === null ? {} : { engagedViews: count(engaged) }),
        minutes: value(minutes),
        averageSeconds: value(averageSeconds),
        averagePercentage: value(averagePercentage),
      });
    }
  }
  return Object.fromEntries(result);
}

/** elapsedVideoTimeRatio is a fraction. Replays can drive audienceWatchRatio above 1. */
export async function fetchCurve(
  account: Account,
  id: string,
  start: string,
  end: string,
  fetcher: typeof fetch = fetch,
): Promise<CurvePoint[]> {
  validate(account, [id], start, end);
  const rows = await query(account, fetcher, {
    startDate: start,
    endDate: end,
    dimensions: "elapsedVideoTimeRatio",
    metrics: "audienceWatchRatio",
    filters: "video==" + id,
  });
  const seen = new Set<number>();
  const curve: CurvePoint[] = [];
  for (const [time, watched] of rows) {
    const ratio = value(time);
    if (ratio <= 0 || ratio > 1 || seen.has(ratio)) throw invalid();
    seen.add(ratio);
    if (watched !== null) curve.push({ ratio, watched: value(watched) });
  }
  return curve.sort((a, b) => a.ratio - b.ratio);
}
