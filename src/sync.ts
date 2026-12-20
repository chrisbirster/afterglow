import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { insightsAccount } from "./auth.ts";
import { collect, mappings, type Snapshot } from "./insights.ts";
import type { Creative } from "./catalog.ts";
import { report } from "./report.ts";

function overrides(dir: string, channel: string) {
  if (!/^[\w-]+$/.test(channel)) throw new Error("Invalid channel ID.");
  const file = join(dir, "map-" + channel + ".json");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return new Map<string, Creative>();
  if (!stat.isFile() || stat.size > 100_000) throw new Error("Invalid catalog mapping file.");
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("Check the JSON syntax in the local catalog mapping file.");
  }
  return mappings(value);
}

function atomic(path: string, content: string) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, content, { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function clearReports(dir: string) {
  for (const name of ["retention.html", "retention.json"]) rmSync(join(dir, name), { force: true });
}

export function latest(dir: string, channelId: string): Snapshot | undefined {
  const file = join(dir, "retention.json");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.mode & 0o077) return;
  try {
    if (insightsAccount(dir).channelId !== channelId) return;
    const data = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
    if (data.channelId === channelId && Array.isArray(data.rows)) return data;
  } catch {
    // A stale or unreadable snapshot must not expose credentials or parser messages.
  }
}

export async function sync(dir: string, quiet = false): Promise<Snapshot> {
  const account = insightsAccount(dir);
  const snapshot = await collect(account, overrides(dir, account.channelId));
  const html = report(snapshot);
  // A long-running sync must not undo a disconnect or a channel switch.
  if (insightsAccount(dir).channelId !== account.channelId) throw new Error("Account changed. Retry insights.");
  const path = join(dir, "retention.html");
  atomic(join(dir, "retention.json"), JSON.stringify(snapshot, null, 2) + "\n");
  atomic(path, html);
  if (!quiet) {
    const { rows, title, channelId, picks } = snapshot;
    const count = rows.filter((r) => r.eligible).length;
    console.log(`${title} (${channelId}) • ${rows.length} uploads • ${count} ready for comparison`);
    if (!rows.length) console.log("No uploads found. Check the channel in YouTube Studio before continuing.");
    else if (rows.some((r) => !r.creative))
      console.log("Unmatched uploads in the report. Optional mapping file", join(dir, "map-" + channelId + ".json"));
    if (rows.some((r) => r.curveFailed)) console.log("Some retention curves failed. Run insights again later.");
    console.log(picks.length ? "Hour mix candidates in order • " + picks.join(", ") : "No clear long-form leader yet.");
    console.log("Report", path);
  }
  return snapshot;
}
