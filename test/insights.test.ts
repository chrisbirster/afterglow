import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collect, mappings } from "../src/insights.ts";
import { clearReports, latest, sync } from "../src/sync.ts";

const account = { channelId: "UCafterglow", title: "Afterglow Studios", accessToken: async () => "private-token" };
const now = new Date("2026-03-17T12:00:00Z");
const first = "2026-03-08T06:15:00Z"; // March 7 Pacific, just before daylight saving time.
const a = "a1234567890", b = "b1234567890", c = "c1234567890";
const d = "d1234567890", e = "e1234567890", f = "f1234567890";
function video(id: string, title: string, duration: string, privacyStatus = "public", publishedAt = first) {
  return {
    id, snippet: { title, publishedAt, channelId: account.channelId, liveBroadcastContent: "none" },
    contentDetails: { duration }, status: { privacyStatus },
    fileDetails: { fileName: id === a ? "01-Last-Train-to-Lantern-Vale.mp4" : "unknown.mp4" },
  };
}
const uploads = [
  video(a, "Edited title", "PT25M"),
  video(b, "Snowfall at the Bookshop", "PT15M"),
  video(c, "Pip promised to stay awake for one study session", "PT25S"),
  video(d, "Bongo Silent Night", "PT20S"),
  video(e, "A Page by the Fire", "PT20M", "private"),
  video(f, "Blue Hour Miami", "PT20M", "public", "2026-03-16T22:00:00Z"),
];

function fake(options: { owner?: string; repeat?: boolean; uploads?: typeof uploads; tie?: boolean; fail?: boolean } = {}) {
  const source = options.uploads ?? uploads;
  const calls: URL[] = [];
  const request: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    calls.push(url);
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "private-token", expires_in: 3600 });
    assert.equal(req.method, "GET");
    assert.equal(req.headers.get("Authorization"), "Bearer private-token");
    const param = (key: string) => url.searchParams.get(key);
    if (url.pathname.endsWith("/channels"))
      return Response.json({ items: [{ id: options.owner ?? account.channelId, contentDetails: { relatedPlaylists: { uploads: "UUtest" } } }] });
    if (url.pathname.endsWith("/playlistItems")) {
      assert.equal(param("playlistId"), "UUtest");
      const page2 = !!param("pageToken");
      const page = page2 ? source.slice(1) : source.slice(0, 2);
      return Response.json({
        items: page.map(v => ({ contentDetails: { videoId: v.id } })),
        nextPageToken: !page2 || options.repeat ? "next" : undefined,
      });
    }
    if (url.pathname.endsWith("/videos")) {
      assert.match(param("part")!, /fileDetails/);
      return Response.json({ items: source.filter(v => param("id")!.split(",").includes(v.id)) });
    }
    assert.equal(url.hostname, "youtubeanalytics.googleapis.com");
    if (options.fail) return new Response("private-token", { status: 403 });
    const ids = param("filters")!.slice("video==".length).split(",");
    const report = (columns: string[], rows: unknown[][]) =>
      Response.json({ columnHeaders: columns.map(name => ({ name })), rows });
    if (param("dimensions") === "elapsedVideoTimeRatio") {
      if (ids[0] === b) return new Response(null, { status: 503 });
      return report(["elapsedVideoTimeRatio", "audienceWatchRatio"], [[0.01, 1.11], [0.5, 0.6]]);
    }
    const group = param("dimensions") === "video";
    const values = ids.filter(id => id !== f).map(id => [
      ...(group ? [id] : []), 150, id === d ? 49 : 50, 350,
      id === a && !options.tie ? 320 : id === c || id === d ? 25 : 240, id === c ? 112 : 26,
    ]);
    return report([...(group ? ["video"] : []), ...param("metrics")!.split(",")], values);
  };
  return { request, calls };
}

test("Studio uploads, filename fallback, deduplication, Pacific windows, format cohorts and optional curves", async () => {
  const { request, calls } = fake();
  const s = await collect(account, undefined, now, request);
  assert.deepEqual(s.rows.map(r => r.id), [a,b,c,d,e,f]);
  assert.equal(s.start, "2026-02-17");
  assert.equal(s.end, "2026-03-16");
  assert.equal(s.rows[0]!.weekStart, "2026-03-08");
  assert.equal(s.rows[0]!.weekEnd, "2026-03-14");
  assert.deepEqual(s.picks, ["01","03"]);
  assert.equal(s.rows[0]!.curve?.[0]?.watched, 1.11);
  assert.equal(s.rows[1]!.curveFailed, true);
  assert.equal(s.rows[2]!.week?.averagePercentage, 112);
  assert.equal(s.rows[3]!.reason, "Under 50 engaged views");
  assert.equal(s.rows[4]!.recent, undefined);
  assert.equal(s.rows[5]!.recent, undefined);
  assert.match(s.rows[5]!.reason, /Waiting/);
  assert.deepEqual(s.groups.filter(g => g.axis === "character").map(g => [g.format, g.label, g.count, g.medianSeconds]),
    [["Long", "Pip", 2, 280], ["Short", "Pip", 1, 25]]);
  const analytics = calls.filter(url => url.hostname === "youtubeanalytics.googleapis.com");
  assert.ok(analytics.every(url => !url.searchParams.get("filters")!.includes(e)));
  assert.ok(analytics.some(url => url.searchParams.get("startDate") === "2026-03-08" &&
    url.searchParams.get("endDate") === "2026-03-14"));
  assert.doesNotMatch(JSON.stringify(s), /private-token|unknown.mp4/);
});

test("no winner when evidence is tied, duplicated, insufficient, immature or missing", async () => {
  for (const options of [
    { tie: true }, { uploads: [] }, { uploads: uploads.slice(0,1) },
    { uploads: [...uploads, video("g1234567890", "Snowfall at the Bookshop", "PT15M")] },
  ]) {
    assert.deepEqual((await collect(account, undefined, now, fake(options).request)).picks, []);
  }
  const early = new Date("2026-03-17T06:59:00Z");
  assert.deepEqual((await collect(account, undefined, early, fake().request)).picks, []);
});

test("detects wrong channel, wrong video owner and cyclic pagination before analytics", async () => {
  const other = video(a, "Other channel", "PT25M");
  other.snippet.channelId = "other";
  for (const option of [{ owner: "wrong" }, { uploads: [other] }, { repeat: true }]) {
    const { request, calls } = fake(option);
    await assert.rejects(collect(account, undefined, now, request), /channel|owner|pagination/);
    assert.ok(calls.every(url => url.hostname === "youtube.googleapis.com"));
  }
});

test("explicit ID mappings handle custom names, reject unknown codes and wrong format", async () => {
  for (const data of [{ [b]: "00" }, { bad: "01" }, [], 12]) assert.throws(() => mappings(data));
  const { request } = fake({ uploads: [video(b, "Custom title", "PT15M")] });
  const s = await collect(account, mappings({ [b]: "03" }), now, request);
  assert.equal(s.rows[0]?.creative?.code, "03");
  await assert.rejects(collect(account, mappings({ [b]: "11" }), now, request), /format/);
});

test("offline sync uses private files, keeps previous results after failed reads and blocks stale accounts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-insights-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, "retention.html");
  writeFileSync(join(dir, "youtube.json"), JSON.stringify({
    client_id: "test-id", client_secret: "test-secret", refreshToken: "refresh", insights: true,
    channelId: account.channelId, title: account.title,
  }), { mode: 0o600 });
  const mock = t.mock.method(globalThis, "fetch", fake().request);
  const s = await sync(dir, true);
  assert.equal(latest(dir, account.channelId)?.created, s.created);
  assert.equal(latest(dir, "other"), undefined);
  const html = readFileSync(file, "utf8");
  assert.match(html, /Afterglow Studios/);
  assert.doesNotMatch(html, /private-token|test-secret/);
  for (const name of ["retention.html", "retention.json"])
    assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
  mock.mock.mockImplementation(fake({ fail: true }).request);
  await assert.rejects(sync(dir, true), /YouTube Analytics/);
  assert.equal(readFileSync(file, "utf8"), html);
  assert.equal(latest(dir, account.channelId)?.created, s.created);
  clearReports(dir);
  assert.equal(latest(dir, account.channelId), undefined);
  assert.ok(!existsSync(file));
});
