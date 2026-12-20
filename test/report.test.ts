import assert from "node:assert/strict";
import { test } from "node:test";
import { catalog } from "../src/catalog.ts";
import type { Row, Snapshot } from "../src/insights.ts";
import { report } from "../src/report.ts";

const snapshot: Snapshot = {
  title: "Afterglow Studios", channelId: "UC_test", created: "2026-12-20T10:00:00Z",
  start: "2026-11-21", end: "2026-12-18", rows: [], groups: [], picks: [],
};
const base: Row = {
  id: "abcdefghijk", title: "Train", seconds: 1500, privacy: "public", live: false,
  publishedAt: "2026-11-25T23:00:00Z", weekStart: "2026-11-26", weekEnd: "2026-12-02",
  eligible: true, reason: "", creative: catalog[0],
};
const metrics = { views: 240, engagedViews: 100, minutes: 2400, averageSeconds: 600, averagePercentage: 40 };

test("the report keeps owner-supplied strings inert and makes no external requests", () => {
  const payload = '</title><script src="https://bad.invalid"></script>&';
  const html = report({ ...snapshot, title: payload, channelId: payload,
    rows: [{ ...base, title: payload, eligible: false, reason: payload, privacy: payload }],
    groups: [{ format: "Long", axis: "setting", label: payload, count: 1, medianSeconds: 1, medianPercentage: 1 }],
  });
  assert.doesNotMatch(html, /<script|<img|<iframe|<link|<a\s/i);
  assert.match(html, /&lt;script src=&quot;https:\/\/bad.invalid&quot;&gt;/);
  assert.match(html, /default-src 'none'/);
});

test("empty, missing, failed and zero results stay distinct", () => {
  const empty = report(snapshot);
  assert.match(empty, /No uploads returned/);
  assert.match(empty, /No mix selected/);
  const html = report({ ...snapshot, rows: [
    { ...base, eligible: false, reason: "Waiting for first week", curve: [] },
    { ...base, curveFailed: true, recent: { ...metrics, views: 0, engagedViews: undefined } },
  ] });
  assert.match(html, /Waiting for first week/);
  assert.match(html, /<td>0<\/td><td>—<\/td>/);
  assert.match(html, /Fetch failed/);
  assert.doesNotMatch(html, /NaN|undefined|Infinity/);
});

test("first week comparisons stay separate by format and from recent watch ratios", () => {
  const rows: Row[] = [
    { ...base, week: metrics, recent: { ...metrics, views: 1503 },
      curve: [{ ratio: 0.1, watched: 1.324 }, { ratio: 0.8, watched: 0.1 }] },
    { ...base, title: "Sky", creative: catalog[1], week: { ...metrics, averageSeconds: 656, averagePercentage: 32 } },
    { ...base, title: "Cat", creative: catalog[8], week: { ...metrics, averageSeconds: 28, averagePercentage: 112 } },
  ];
  const html = report({ ...snapshot, rows, picks: ["02", "01"], groups: [
    { format: "Long", axis: "character", label: "Pip", count: 2, medianSeconds: 628, medianPercentage: 36 },
  ] });
  assert.ok(html.includes("<b>Sky</b>") && html.indexOf("<b>Sky</b>") < html.indexOf("<b>Train</b>"));
  const ranking = html.split("<section>")[1]!;
  assert.ok(ranking.indexOf("Sky") < ranking.indexOf("Train"));
  assert.ok(ranking.indexOf("Shorts in their first week") < ranking.indexOf("Cat"));
  assert.match(ranking, /112%/);
  assert.doesNotMatch(ranking, /1,503/);
  assert.match(html, /1,503/);
  assert.match(html, /132.4% watched/);
  assert.match(html, /only one group/);
  assert.match(html, /<td>10:28<\/td>/);
  assert.equal(rows[0]!.title, "Train");
});
