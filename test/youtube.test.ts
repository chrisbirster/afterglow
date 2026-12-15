import assert from "node:assert/strict";
import test from "node:test";
import { YouTube } from "../src/youtube.ts";

const id = "B_-12345678";
const channelId = "UC-Afterglow";
const base = { channelId, title: "Lantern Vale" };
const flags = { license: "creativeCommon", embeddable: true, publicStatsViewable: false };
const now = { privacyStatus: "public" } as const;
const later = { privacyStatus: "private", publishAt: "2096-02-29T20:15:00-04:00" } as const;
const utc = "2096-03-01T00:15:00.000Z";
const pixels = Uint8Array.of(255, 216, 255, 217);

function video(status: Record<string, unknown> = {}) {
  return {
    items: [
      {
        id,
        etag: "version-one",
        snippet: base,
        status: { privacyStatus: "private", uploadStatus: "processed", ...flags, ...status },
      },
    ],
  };
}

function mock(...queue: unknown[]) {
  const requests: Request[] = [];
  const refreshes: boolean[] = [];
  const yt = new YouTube(
    {
      channelId,
      async accessToken(force = false) {
        refreshes.push(force);
        return force ? "new-token" : "old-token";
      },
    },
    async (url, init) => {
      requests.push(new Request(url, init));
      const answer = queue.shift();
      if (answer instanceof Error) throw answer;
      return answer instanceof Response ? answer : Response.json(answer);
    },
  );
  return { yt, requests, refreshes };
}

test("channel verification requires exactly one matching channel on the OAuth grant", async () => {
  const item = { id: channelId };
  const { yt, requests } = mock({ items: [item] });
  await yt.verifyChannel();
  const url = new URL(requests[0]!.url);
  assert.equal(url.origin + url.pathname, "https://youtube.googleapis.com/youtube/v3/channels");
  assert.equal(url.searchParams.get("mine"), "true");
  for (const body of [
    { items: [] },
    { items: [{ id: "other" }] },
    { items: [item, { id: "other" }] },
    { items: [item], nextPageToken: "more" },
  ])
    await assert.rejects(mock(body).yt.verifyChannel(), /channel/);
});

test("video returns only public state and preserves explicit false vs missing disclosure", async () => {
  const { yt, requests } = mock(video({ selfDeclaredMadeForKids: false, madeForKids: true }));
  assert.deepEqual(await yt.video(id), {
    id,
    title: base.title,
    uploadStatus: "processed",
    privacyStatus: "private",
    selfDeclaredMadeForKids: false,
  });
  const url = new URL(requests[0]!.url);
  assert.equal(url.pathname, "/youtube/v3/videos");
  assert.equal(url.searchParams.get("id"), id);
  assert.equal(url.searchParams.get("part"), "snippet,status");
  const invalid = mock();
  await assert.rejects(invalid.yt.video("abc,def"), /video ID/);
  assert.equal(invalid.requests.length, 0);
});

test("unavailable, ambiguous, mismatched and malformed videos never reach a write", async () => {
  const row = video().items[0]!;
  for (const body of [
    { items: [] },
    { items: [row, row] },
    { items: [{ ...row, id: "other" }] },
    { items: [{ ...row, snippet: { ...base, channelId: "other" } }] },
    video({ publicStatsViewable: undefined }),
    video({ selfDeclaredMadeForKids: "false" }),
    video({ publishAt: "bad" }),
    video({ uploadStatus: "uploaded" }),
    video({ uploadStatus: "failed" }),
    new Response("malformed payload"),
  ]) {
    const { yt, requests } = mock(body);
    await assert.rejects(yt.publish(id, now));
    assert.deepEqual(
      requests.map((r) => r.method),
      ["GET"],
    );
  }
});

test("only writable status fields are sent; a fresh read confirms visibility", async () => {
  const disclosures = { containsSyntheticMedia: true, selfDeclaredMadeForKids: false };
  const { yt, requests } = mock(
    video({ ...disclosures, madeForKids: true, rejectedReason: "bad", other: "ignore" }),
    { id, status: now },
    video({ ...now, selfDeclaredMadeForKids: false }),
  );
  const state = await yt.publish(id, now);
  assert.equal(state.privacyStatus, "public");
  assert.equal(state.containsSyntheticMedia, undefined);
  assert.deepEqual(
    requests.map((r) => r.method),
    ["GET", "PUT", "GET"],
  );
  const put = requests[1]!;
  assert.equal(put.url, "https://youtube.googleapis.com/youtube/v3/videos?part=status");
  assert.equal(put.headers.get("If-Match"), '"version-one"');
  assert.deepEqual(await put.json(), { id, status: { ...now, ...flags, ...disclosures } });
  for (const request of requests) {
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("Authorization"), "Bearer old-token");
    assert(!request.url.includes("token"));
  }
});

test("scheduled private status is confirmed by instant, without inventing missing flags", async () => {
  const { yt, requests } = mock(video(), {}, video({ publishAt: utc }));
  assert.equal((await yt.publish(id, later)).publishAt, utc);
  assert.deepEqual(await requests[1]!.json(), { id, status: { ...later, ...flags } });
});

test("replays read once and never send a second update", async () => {
  for (const target of [now, later, { privacyStatus: "unlisted" } as const]) {
    const { yt, requests } = mock(video(target === later ? { publishAt: utc } : target));
    assert.equal((await yt.publish(id, target)).privacyStatus, target.privacyStatus);
    assert.deepEqual(
      requests.map((r) => r.method),
      ["GET"],
    );
  }
});

test("never replace an existing schedule or change an already visible video", async () => {
  for (const state of [{ publishAt: utc }, { privacyStatus: "unlisted" }, { ...now, publishAt: utc }]) {
    const { yt, requests } = mock(video(state));
    await assert.rejects(yt.publish(id, now), /already/);
    assert.deepEqual(
      requests.map((r) => r.method),
      ["GET"],
    );
  }
  const { yt, requests } = mock(video({ publishAt: "2096-03-01T00:15:00.0001Z" }));
  await assert.rejects(yt.publish(id, later), /scheduled/);
  assert.equal(requests.length, 1);
});

test("reject unsafe schedules before fetching or updating", async () => {
  const { yt, requests } = mock();
  await assert.rejects(yt.publish(id, { privacyStatus: "private" }), /Immediate/);
  await assert.rejects(yt.publish(id, { ...now, publishAt: utc }), /private/);
  for (const publishAt of [
    "",
    "1999-01-01T12:00:00Z",
    "2095-02-29T12:00:00Z",
    "2096-04-31T12:00:00Z",
    "2096-01-01T12:30:00",
    "2096-01-01T12:00Z",
    "2096-01-01T24:00:00Z",
    "2096-01-01T00:00:00+24:00",
  ])
    await assert.rejects(yt.publish(id, { ...later, publishAt }), /publishAt/);
  assert.equal(requests.length, 0);
});

test("an expired schedule cannot silently become immediate publication during token refresh", async (t) => {
  const clock = t.mock.method(Date, "now", () => Date.parse(utc) - 10_000);
  const answer = Response.json(video());
  const yt = new YouTube(
    {
      channelId,
      async accessToken(force = false) {
        if (force) clock.mock.mockImplementation(() => Date.parse(utc));
        return "token";
      },
    },
    async (_, init) => (init?.method === "PUT" ? new Response("", { status: 401 }) : answer),
  );
  await assert.rejects(yt.publish(id, later), /future/);
});

test("a successful update alone is not proof of publication or scheduling", async () => {
  for (const target of [now, later]) {
    const { yt, requests } = mock(video(), { id, status: target }, video());
    await assert.rejects(yt.publish(id, target), /did not confirm/);
    assert.deepEqual(
      requests.map((r) => r.method),
      ["GET", "PUT", "GET"],
    );
  }
});

test("upload only the supplied image bytes after checking video ownership and processing", async () => {
  const { yt, requests } = mock(video(), { items: [{}] });
  await yt.thumbnail(id, pixels, "image/jpeg");
  const upload = requests[1]!;
  const url = new URL(upload.url);
  assert.equal(url.pathname, "/upload/youtube/v3/thumbnails/set");
  assert.equal(url.searchParams.get("uploadType"), "media");
  assert.equal(url.searchParams.get("videoId"), id);
  assert.equal(upload.method, "POST");
  assert.equal(upload.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(new Uint8Array(await upload.arrayBuffer()), pixels);
  for (const body of [video({ uploadStatus: "uploaded" }), video(now), video(later), { items: [] }]) {
    const m = mock(body);
    await assert.rejects(m.yt.thumbnail(id, pixels, "image/jpeg"));
    assert.equal(m.requests.length, 1);
  }
  await assert.rejects(mock().yt.thumbnail(id, new Uint8Array(1), "image/png"), /thumbnail/);
  await assert.rejects(mock(video(), { items: [] }).yt.thumbnail(id, pixels, "image/jpeg"), /confirm/);
});

test("refresh once on 401 and never on quota, access, precondition, redirect or transport errors", async () => {
  const denied = (status: number, reason: string) =>
    Response.json({ error: { errors: [{ reason }], message: "sensitive" } }, { status });
  const retry = mock(denied(401, "expired"), video());
  await retry.yt.video(id);
  assert.deepEqual(retry.refreshes, [false, true]);
  assert.equal(retry.requests[1]!.headers.get("Authorization"), "Bearer new-token");
  const failed = mock(denied(401, "expired"), denied(401, "expired"));
  await assert.rejects(failed.yt.video(id), /authentication/);
  assert.equal(failed.requests.length, 2);
  for (const [error, expected] of [
    [denied(403, "quotaExceeded"), /quota/],
    [denied(403, "forbidden"), /access/],
    [denied(429, "rateLimitExceeded"), /limit/],
    [denied(412, "conditionNotMet"), /changed/],
    [Response.redirect("https://example.org/"), /302/],
    [new Error("sensitive"), /reach/],
  ] as const) {
    const m = mock(error);
    await assert.rejects(
      m.yt.video(id),
      (err: Error) => expected.test(err.message) && !err.message.includes("sensitive"),
    );
    assert.deepEqual(m.refreshes, [false]);
  }
  const broken = new YouTube(
    {
      channelId,
      async accessToken() {
        throw new Error("sensitive");
      },
    },
    async () => {
      throw new Error("unexpected fetch");
    },
  );
  await assert.rejects(
    broken.video(id),
    (err: Error) => /authorize/.test(err.message) && !err.message.includes("sensitive"),
  );
});

test("an access-token retry keeps the original conditional write and still checks the owner on readback", async () => {
  const changed = video(now);
  changed.items[0]!.snippet = { ...base, channelId: "unexpected" };
  const { yt, requests } = mock(video(), new Response("", { status: 401 }), { id, status: now }, changed);
  await assert.rejects(yt.publish(id, now), /channel/);
  assert.deepEqual(
    requests.map((r) => r.method),
    ["GET", "PUT", "PUT", "GET"],
  );
  assert.equal(requests[2]!.headers.get("Authorization"), "Bearer new-token");
  assert.equal(requests[2]!.headers.get("If-Match"), '"version-one"');
  assert.equal(await requests[1]!.text(), await requests[2]!.text());
});

test("never retry a write with uncertain outcome; next call checks whether it already succeeded", async () => {
  const { yt, requests } = mock(video(), new Error("sensitive"), video(now));
  await assert.rejects(yt.publish(id, now), /Check YouTube Studio/);
  assert.equal((await yt.publish(id, now)).privacyStatus, "public");
  assert.deepEqual(
    requests.map((r) => r.method),
    ["GET", "PUT", "GET"],
  );
});
