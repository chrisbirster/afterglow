import { catalog, classify, type Creative } from "./catalog.ts";
import { fetchMetrics, fetchCurve, type CurvePoint, type Metrics } from "./metrics.ts";
import { YouTube, type Account, type Upload } from "./youtube.ts";

export type Row = Omit<Upload, "file"> & {
  creative?: Creative;
  recent?: Metrics;
  weekStart: string;
  weekEnd: string;
  week?: Metrics;
  eligible: boolean;
  reason: string;
  curve?: CurvePoint[];
  curveFailed?: boolean;
};

export type Group = {
  format: Creative["format"];
  axis: "music" | "setting" | "character";
  label: string;
  count: number;
  medianSeconds: number;
  medianPercentage: number;
};

export type Snapshot = {
  channelId: string;
  title: string;
  created: string;
  start: string;
  end: string;
  rows: Row[];
  groups: Group[];
  picks: string[];
};

const pacific = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});

// Shift calendar dates, never 24h durations from a local timestamp across DST.
function shift(date: string, days: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function mappings(data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Expected a JSON object mapping video IDs to kit codes.");
  const result = new Map<string, Creative>();
  for (const [id, code] of Object.entries(data)) {
    const item = catalog.find((c) => c.code === code);
    if (!/^[\w-]{11}$/.test(id) || !item) throw new Error("Invalid video ID or catalog code in mappings.");
    result.set(id, item);
  }
  return result;
}

function identify(upload: Upload, mapped: Map<string, Creative>) {
  const explicit = mapped.get(upload.id);
  if (explicit) {
    if (!upload.seconds || (explicit.format === "Short") !== (upload.seconds <= 180))
      throw new Error("Check the mapped format for " + upload.id);
    return explicit;
  }
  const byTitle = classify(upload.title, upload.seconds);
  const byFile = upload.file && classify(upload.file, upload.seconds);
  if (byFile && byTitle && byFile.code !== byTitle.code) return;
  return byFile || byTitle;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const i = Math.floor(values.length / 2);
  return values.length % 2 ? values[i]! : (values[i - 1]! + values[i]!) / 2;
}

function compare(rows: Row[]) {
  const groups: Group[] = [];
  const picks: string[] = [];
  for (const format of ["Long", "Short"] as const) {
    const ready = rows.filter((r) => r.eligible && r.creative?.format === format);
    for (const axis of ["music", "setting", "character"] as const) {
      for (const [label, matches] of Map.groupBy(ready, (r) => r.creative![axis])) {
        groups.push({
          format, axis, label, count: matches.length,
          medianSeconds: median(matches.map((r) => r.week!.averageSeconds)),
          medianPercentage: median(matches.map((r) => r.week!.averagePercentage)),
        });
      }
    }
    if (format === "Long") {
      const ranked = ready.sort((a, b) =>
        b.week!.averageSeconds - a.week!.averageSeconds ||
        b.week!.averagePercentage - a.week!.averagePercentage ||
        a.creative!.code.localeCompare(b.creative!.code));
      if (ranked.length >= 2 && ranked[0]!.week!.averageSeconds > ranked[1]!.week!.averageSeconds)
        picks.push(...ranked.slice(0, 3).map((r) => r.creative!.code));
    }
  }
  return { groups, picks };
}

export async function collect(
  account: Account & { title: string },
  mapped = new Map<string, Creative>(),
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<Snapshot> {
  const uploads = await new YouTube(account, fetcher).inventory();
  const end = shift(pacific.format(now), -1);
  const start = shift(end, -27);
  const rows: Row[] = uploads.map((upload) => {
    const { file, ...row } = upload;
    const published = pacific.format(new Date(upload.publishedAt));
    return {
      ...row, creative: identify(upload, mapped),
      weekStart: shift(published, 1), weekEnd: shift(published, 7),
      eligible: false, reason: "",
    };
  });
  const publicVideos = rows.filter((r) => {
    if (r.privacy !== "public") r.reason = "Non-public";
    else if (r.live || !r.seconds) r.reason = "Live or processing";
    return !r.reason;
  });
  const recent = await fetchMetrics(account, publicVideos.map(r => r.id), start, end, fetcher);
  const copies = Map.groupBy(publicVideos, (r) => r.creative?.code);
  const mature = publicVideos.filter((r) => {
    r.recent = recent[r.id];
    if (!r.creative) r.reason = "Needs a catalog match";
    else if (copies.get(r.creative.code)!.length > 1) r.reason = "Duplicate catalog match";
    else if (shift(r.weekEnd, 2) > end) r.reason = "Waiting for first week and reporting delay";
    return !r.reason;
  });
  for (const [from, batch] of Map.groupBy(mature, (r) => r.weekStart)) {
    const week = await fetchMetrics(account, batch.map(r => r.id), from, batch[0]!.weekEnd, fetcher);
    for (const row of batch) {
      row.week = week[row.id];
      const short = row.creative!.format === "Short";
      const sample = short ? row.week?.engagedViews : row.week?.views;
      if (sample === undefined || !row.week?.averageSeconds || !row.week.averagePercentage)
        row.reason = "First-week data unavailable";
      else if (sample < 50) row.reason = short ? "Under 50 engaged views" : "Under 50 views";
      else row.eligible = true;
    }
  }
  // A missing curve is common for new videos. It must never replace a real measurement with a zero.
  for (const row of publicVideos) {
    if (!row.recent?.views) continue;
    try {
      row.curve = await fetchCurve(account, row.id, start, end, fetcher);
    } catch {
      row.curveFailed = true;
    }
  }
  return {
    channelId: account.channelId, title: account.title, created: now.toISOString(), start, end,
    rows, ...compare(rows),
  };
}
