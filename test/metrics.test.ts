import assert from "node:assert/strict";
import test from "node:test";
import { fetchCurve, fetchMetrics } from "../src/metrics.ts";

const start = "2026-12-01";
const end = "2026-12-07";
const a = "a-123456789";
const b = "b_123456789";
const fields = ["views", "engagedViews", "estimatedMinutesWatched", "averageViewDuration", "averageViewPercentage"];
const curve = ["elapsedVideoTimeRatio", "audienceWatchRatio"];

function table(names: string[], rows?: unknown[][]) {
  return { columnHeaders: names.map((name) => ({ name })), rows };
}

function mock(...queue: unknown[]) {
  const requests: Request[] = [];
  const refreshes: boolean[] = [];
  const account = {
    channelId: "UC-Afterglow",
    async accessToken(refresh = false) {
      refreshes.push(refresh);
      return refresh ? "fresh" : "secret";
    },
  };
  const fetcher: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    const item = queue.shift();
    if (item instanceof Error) throw item;
    return item instanceof Response ? item : Response.json(item);
  };
  return { requests, refreshes, fetcher, account };
}

test("filter pages cover large catalogs without splitting tied rows or dropping a single remainder", async () => {
  const videos = Array.from({ length: 101 }, (_, i) => "v" + i.toString().padStart(10, "0"));
  const rows = videos.slice(0, 100).map((id) => [id, 51, 49, 12.5, 15, 120.7]);
  const { requests, account, fetcher } = mock(table(["video", ...fields], rows), table(fields, [[4, 3, 1, 9, 70]]));
  const data = await fetchMetrics(account, [videos[0]!, ...videos], start, end, fetcher);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    const url = new URL(request.url);
    assert.equal(url.origin + url.pathname, "https://youtubeanalytics.googleapis.com/v2/reports");
    assert.equal(request.method, "GET");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("Authorization"), "Bearer secret");
    assert(!request.url.includes("secret"));
    assert.equal(url.searchParams.get("ids"), "channel==" + account.channelId);
    assert.equal(url.searchParams.get("metrics"), fields.join(","));
    assert.equal(url.searchParams.get("startDate"), start);
    assert.equal(url.searchParams.get("endDate"), end);
  }
  const first = new URL(requests[0]!.url).searchParams;
  const last = new URL(requests[1]!.url).searchParams;
  assert.equal(first.get("dimensions"), "video");
  assert.equal(first.get("sort"), "-views");
  assert.equal(first.get("maxResults"), "100");
  assert.equal(first.get("filters"), "video==" + videos.slice(0, 100).join(","));
  assert.equal(last.has("dimensions"), false);
  assert.equal(last.get("filters"), "video==" + videos[100]);
  assert.equal(Object.keys(data).length, 101);
  assert.deepEqual(data[videos[0]!], {
    views: 51, engagedViews: 49, minutes: 12.5, averageSeconds: 15, averagePercentage: 120.7,
  });
  assert.equal(data[videos[100]!]!.views, 4);
});

test("absent observations stay absent and zero measurements remain zero", async () => {
  const cols = ["video", ...fields];
  const { account, fetcher, requests } = mock(
    table(cols),
    table(cols, [[a, 0, null, 0, 0, 0], [b, 1, 1, null, 0, 0]]),
    table(["video", ...fields.filter((key) => key !== "engagedViews")], [[b, 5, 6.7, 8, 9.2]]),
    table(curve),
  );
  assert.deepEqual(await fetchMetrics(account, [], start, end, fetcher), {});
  assert.equal(requests.length, 0);
  assert.deepEqual(await fetchMetrics(account, [a, b], start, end, fetcher), {});
  assert.deepEqual(await fetchMetrics(account, [a, b], start, end, fetcher), {
    [a]: { views: 0, minutes: 0, averageSeconds: 0, averagePercentage: 0 },
  });
  assert.deepEqual(await fetchMetrics(account, [a, b], start, end, fetcher), {
    [b]: { views: 5, minutes: 6.7, averageSeconds: 8, averagePercentage: 9.2 },
  });
  assert.deepEqual(await fetchCurve(account, a, start, end, fetcher), []);
});

test("single-video retention orders points by time and preserves repeat watches and data gaps", async () => {
  const { account, fetcher, requests } = mock(table([...curve].reverse(), [[0, 1], [1.25, "0.01"], [null, 0.5]]));
  assert.deepEqual(await fetchCurve(account, b, start, end, fetcher), [
    { ratio: 0.01, watched: 1.25 },
    { ratio: 1, watched: 0 },
  ]);
  const params = new URL(requests[0]!.url).searchParams;
  assert.equal(params.get("filters"), "video==" + b);
  assert.equal(params.get("dimensions"), "elapsedVideoTimeRatio");
  assert.equal(params.get("metrics"), "audienceWatchRatio");
});

test("reject unexpected IDs, duplicate rows, bad report shape and impossible measurements", async () => {
  const cols = ["video", ...fields];
  const row = [a, 25, 22, 10, 15, 100];
  for (const reply of [
    new Response("not JSON"),
    {},
    { columnHeaders: [], rows: [] },
    table(cols, [[a]]),
    table(cols, [["other", ...row.slice(1)]]),
    table(cols, [row, row]),
    table(cols, [[a, 1.2, 1, 4, 5, 6]]),
    table(cols, [[a, 5, -1, 4, 5, 6]]),
    table(cols, [[a, 5, 2, "", 5, 6]]),
  ]) {
    const { account, fetcher } = mock(reply);
    await assert.rejects(fetchMetrics(account, [a, b], start, end, fetcher), /Invalid/);
  }
  for (const rows of [[[0, 2]], [[1.1, 2]], [[0.2, -1]], [[0.5, 1], [0.5, 1]]]) {
    const { account, fetcher } = mock(table(curve, rows));
    await assert.rejects(fetchCurve(account, a, start, end, fetcher), /Invalid/);
  }
});

test("bad dates or injected filters fail before any request", async () => {
  const { account, fetcher, requests } = mock();
  await assert.rejects(fetchMetrics(account, [a, "b;country==US"], start, end, fetcher), /ID/);
  await assert.rejects(fetchCurve(account, a + "," + b, start, end, fetcher), /ID/);
  await assert.rejects(fetchMetrics(account, [a], "2026-02-29", end, fetcher), /date/);
  await assert.rejects(fetchCurve(account, a, end, start, fetcher), /date/);
  assert.equal(requests.length, 0);
});

test("refresh only once on 401 and keep upstream bodies and errors out of logs", async () => {
  const denied = (status: number) => new Response("secret", { status });
  const success = mock(denied(401), table(curve, []));
  await fetchCurve(success.account, a, start, end, success.fetcher);
  assert.deepEqual(success.refreshes, [false, true]);
  assert.equal(success.requests[1]!.headers.get("Authorization"), "Bearer fresh");
  for (const problem of [denied(401), denied(403), denied(429), denied(500), new Error("secret")]) {
    const { account, fetcher, refreshes } = mock(problem, denied(401));
    await assert.rejects(
      fetchMetrics(account, [a], start, end, fetcher),
      (err: Error) => /Analytics/.test(err.message) && !err.message.includes("secret"),
    );
    assert.deepEqual(refreshes, problem instanceof Response && problem.status === 401 ? [false, true] : [false]);
  }
});
