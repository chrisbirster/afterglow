import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { importKit } from "../src/kit.ts";
import { Publisher } from "../src/publisher.ts";
import { api } from "../src/server.ts";

const token = "z".repeat(64);
const account = {
  channelId: "UC-test",
  title: "Afterglow",
  async accessToken() {
    return "offline";
  },
};
const input = {
  title: "First song",
  file: "song.mp4",
  thumbnail: "art.jpg",
  description: "Test",
  selfDeclaredMadeForKids: false,
  containsSyntheticMedia: true,
};
const videoId = "abc123-_xyz";
const session = "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=top-secret";

function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "afterglow-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, input.file), "0000ftypisom0000000000");
  writeFileSync(join(dir, "art.jpg"), Buffer.from("ffd8ffd9", "hex"));
  const calls = { sessions: 0, probes: 0, bytes: 0, thumbs: 0, writes: 0, requests: 0 };
  const faults = { thumb: false, transfer: false, channel: false, processing: false };
  let status = {
    privacyStatus: "private",
    uploadStatus: "processed",
    license: "youtube",
    embeddable: true,
    publicStatsViewable: true,
  };
  let offset = 0;
  const fetcher: typeof fetch = async (url, init) => {
    calls.requests++;
    const u = new URL(String(url));
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer offline");
    if (u.pathname.endsWith("/channels")) {
      return Response.json({ items: [{ id: faults.channel ? "unrelated" : account.channelId }] });
    }
    if (String(url) === session) {
      if (faults.transfer) return new Response("", { status: 403 });
      if (init?.body === null) {
        calls.probes++;
        return new Response(null, { status: 308 });
      }
      assert.ok(init?.body instanceof Uint8Array);
      const end = offset + init.body.length;
      assert.ok(init.body.length <= 8 * 1024 * 1024);
      const range = headers.get("content-range")!;
      assert.equal(range.split("/")[0], "bytes " + offset + "-" + (end - 1));
      offset = end;
      calls.bytes += init.body.length;
      if (end < Number(range.split("/")[1]))
        return new Response(null, { status: 308, headers: { Range: "bytes=0-" + (end - 1) } });
      return Response.json({ id: videoId }, { status: 201 });
    }
    if (u.pathname.endsWith("/thumbnails/set")) {
      calls.thumbs++;
      if (faults.thumb) return new Response("", { status: 403 });
      return Response.json({ items: [{}] });
    }
    assert.ok(u.pathname.endsWith("/videos"));
    if (init?.method === "POST") {
      calls.sessions++;
      offset = 0;
      const body = JSON.parse(String(init.body));
      assert.equal(body.status.privacyStatus, "private");
      assert.equal(body.status.containsSyntheticMedia, true);
      assert.equal(body.status.selfDeclaredMadeForKids, false);
      assert.ok(!("publishAt" in body.status));
      assert.equal(u.searchParams.get("notifySubscribers"), "false");
      return new Response(null, { headers: { Location: session } });
    }
    if (init?.method === "PUT") {
      calls.writes++;
      status = { ...status, ...JSON.parse(String(init.body)).status };
      return Response.json({ id: videoId, status });
    }
    const videoStatus = faults.processing ? { ...status, uploadStatus: "uploaded" } : status;
    return Response.json({ items: [{ id: videoId, snippet: account, status: videoStatus }] });
  };
  const options = { dir, account, fetcher, media: dir, pollIntervalMs: 2 };
  return { calls, options, faults, dir, service: new Publisher(options) };
}

async function settled(service: Publisher, id: string) {
  for (let i = 0; i < 2000; i++) {
    const result = service.get(id);
    if (["failed", "ready", "released"].includes(result.stage)) return result;
    await sleep(5);
  }
  throw new Error("Upload never settled.");
}

async function start(t: TestContext, publisher: Publisher, insights?: () => unknown) {
  const server = api(publisher, token, insights);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port + "/v1";
  return (path: string, data?: unknown, headers?: Record<string, string>) =>
    fetch(base + path, {
      method: data === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
}

test("latest channel insights require the local bearer and never issue a YouTube write", async (t) => {
  const { service, calls } = setup(t);
  let saved: unknown;
  const call = await start(t, service, () => saved);
  assert.equal((await call("/insights")).status, 404);
  saved = { channelId: account.channelId, rows: [] };
  assert.equal((await call("/insights", undefined, { Authorization: "" })).status, 401);
  assert.equal((await call("/insights", undefined, { Origin: "https://example.com" })).status, 403);
  assert.deepEqual(await (await call("/insights")).json(), saved);
  assert.equal((await call("/insights", {})).status, 404);
  assert.equal(calls.requests, 0);
});

test("local HTTP rejects unauthenticated, cross-origin, malformed and invalid drafts before any YouTube request", async (t) => {
  const { service, calls, dir } = setup(t);
  const call = await start(t, service);
  assert.equal((await call("/channel", undefined, { Authorization: "" })).status, 401);
  assert.equal((await call("/channel", undefined, { Origin: "https://example.com" })).status, 403);
  assert.equal((await call("/uploads", {}, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await call("/uploads", "a".repeat(40000))).status, 413);
  symlinkSync(join(dir, input.file), join(dir, "linked.mp4"));
  writeFileSync(join(dir, "empty.mp4"), "wrong header");
  for (const value of [
    { title: "" },
    { title: "a".repeat(101) },
    { description: "x".repeat(5001) },
    { selfDeclaredMadeForKids: null },
    { containsSyntheticMedia: undefined },
    { file: "../song.mp4" },
    { file: "linked.mp4" },
    { file: "empty.mp4" },
    { thumbnail: "file.svg" },
    { privacyStatus: "public" },
  ])
    assert.equal((await call("/uploads", { ...input, ...value })).status, 400);
  assert.equal(calls.requests, 0);
});

test("private upload, thumbnail, review, explicit publishing and replay via local HTTP", async (t) => {
  const { service, calls } = setup(t);
  const call = await start(t, service);
  assert.deepEqual(await (await call("/channel")).json(), {
    title: account.title,
    channelId: account.channelId,
  });
  const requests = await Promise.all([call("/uploads", input), call("/uploads", input)]);
  for (const r of requests) assert.equal(r.status, 202);
  const [a, b] = (await Promise.all(requests.map((r) => r.json()))) as { id: string }[];
  const id = a!.id;
  assert.equal(id, b!.id);
  const path = "/uploads/" + id;
  const result = await settled(service, id);
  assert.equal(result.stage, "ready", result.error);
  assert.equal(calls.sessions, 1);
  assert.equal(calls.thumbs, 1);
  assert.equal(calls.writes, 0);
  assert.equal((await call("/uploads", { ...input, title: "different" })).status, 409);
  assert.equal((await call(path + "/publish", { videoId: "other", privacyStatus: "public" })).status, 409);
  assert.equal(
    (await call(path + "/publish", { videoId, privacyStatus: "private", publishAt: "2004-06-01T00:00:00Z" }))
      .status,
    400,
  );
  assert.equal(calls.writes, 0);
  assert.doesNotMatch(await (await call("/uploads")).text(), /upload_id|top-secret|offline|session/);
  for (let i = 0; i < 2; i++) {
    const res = await call(path + "/publish", { videoId, privacyStatus: "public" });
    assert.equal(res.status, 200);
  }
  assert.equal(calls.writes, 1);
  assert.match(await (await call(path + "/video")).text(), /"privacyStatus":"public"/);
});

test("restart probes the saved session. A thumbnail retry never re-uploads a video", async (t) => {
  const { options, service, faults, calls } = setup(t);
  faults.transfer = true;
  const { id } = await service.create(input);
  assert.equal((await settled(service, id)).stage, "failed");
  assert.doesNotMatch(JSON.stringify(service.list()), /top-secret/);
  faults.transfer = false;
  faults.thumb = true;
  const resumed = new Publisher(options);
  resumed.retry(id);
  assert.equal((await settled(resumed, id)).stage, "failed");
  assert.equal(calls.probes, 1);
  assert.equal(resumed.get(id).videoId, videoId);
  faults.thumb = false;
  const reloaded = new Publisher(options);
  reloaded.retry(id);
  assert.equal((await settled(reloaded, id)).stage, "ready");
  assert.equal(calls.sessions, 1);
  assert.equal(calls.thumbs, 2);
  const scheduled = await reloaded.publish(id, {
    videoId,
    privacyStatus: "private",
    publishAt: "2099-01-01T10:00:00-05:00",
  });
  assert.equal(scheduled.lastVerified?.publishAt, "2099-01-01T10:00:00-05:00");
  assert.equal(calls.writes, 1);
});

test("a different channel, replaced source or incomplete processing cannot be released", async (t) => {
  const { service, options, calls, faults, dir } = setup(t);
  faults.channel = true;
  const { id } = await service.create(input);
  assert.equal((await settled(service, id)).stage, "failed");
  assert.equal(calls.sessions, 0);
  faults.channel = false;
  writeFileSync(join(dir, input.file), "0000ftypisomchanged");
  service.retry(id);
  assert.match((await settled(service, id)).error!, /changed/);
  assert.equal(calls.sessions, 0);
  const other = new Publisher({ ...options, account: { ...account, channelId: "other" } });
  assert.deepEqual(other.list(), []);
  await assert.rejects(service.publish(id, { videoId, privacyStatus: "public" }));
  assert.equal(calls.writes, 0);
});

test("an interrupted job resumes after restart only when requested", async (t) => {
  const { options, service, faults, calls } = setup(t);
  faults.processing = true;
  const { id } = await service.create(input);
  for (let i = 0; i < 100 && service.get(id).stage !== "processing"; i++) await sleep(1);
  assert.equal(service.get(id).stage, "processing");
  const restored = new Publisher(options);
  assert.equal(restored.get(id).stage, "interrupted");
  await assert.rejects(restored.publish(id, { videoId, privacyStatus: "public" }));
  faults.processing = false;
  await settled(service, id);
  assert.equal(calls.writes, 0);
});

if (process.env.AFTERGLOW_TEST_KIT)
  test("offline rehearsal of all 20 extracted Afterglow videos", async (t) => {
    const { options, calls, dir } = setup(t);
    const media = realpathSync(process.env.AFTERGLOW_TEST_KIT!);
    const drafts = join(dir, "drafts");
    const imported = importKit(media, drafts);
    assert.equal(imported.created.length, 20);
    assert.deepEqual(imported.missing, []);
    const service = new Publisher({ ...options, media });
    for (const name of imported.created) {
      const raw = JSON.parse(readFileSync(join(drafts, name), "utf8"));
      assert.equal(raw.selfDeclaredMadeForKids, null);
      // Test-only value inside an offline mock. Never modify real drafts.
      const { id } = await service.create({ ...raw, selfDeclaredMadeForKids: false });
      const result = await settled(service, id);
      assert.equal(result.stage, "ready", result.error);
    }
    assert.equal(calls.sessions, 20);
    assert.equal(calls.thumbs, 8);
    assert.equal(calls.writes, 0);
    assert.equal(
      calls.bytes,
      service.list().reduce((s, job) => s + job.size, 0),
    );
    t.diagnostic("Simulated " + calls.bytes + " bytes without YouTube access.");
  });

test("a channel without thumbnail access can explicitly keep the uploaded video private and ready", async (t) => {
  const { service, calls, faults } = setup(t);
  const call = await start(t, service);
  faults.thumb = true;
  const { id } = await service.create(input);
  const path = "/uploads/" + id;
  assert.equal((await settled(service, id)).stage, "failed");
  assert.equal((await call(path + "/retry", { skipThumbnail: "yes" })).status, 400);
  assert.equal((await call(path + "/retry", { skipThumbnail: true })).status, 202);
  const result = await settled(service, id);
  assert.equal(result.stage, "ready");
  assert.equal(result.thumbnailSkipped, true);
  assert.equal(result.lastVerified?.privacyStatus, "private");
  assert.equal(calls.sessions, 1);
  assert.equal(calls.thumbs, 1);
  assert.equal(calls.writes, 0);
});
