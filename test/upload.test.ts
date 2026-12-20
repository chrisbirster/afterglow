import assert from "node:assert/strict";
import type { FileHandle } from "node:fs/promises";
import { test } from "node:test";
import { upload } from "../src/upload.ts";

const session = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=secret";
const metadata = {
  snippet: { title: "Lantern Vale ☔", tags: ["rain"] },
  status: { privacyStatus: "private" },
};
const initiated = (location = session) => new Response(null, { headers: { location } });
const complete = (status = 201) => Response.json({ id: "Lantern_123" }, { status });
const partial = (range?: string) => new Response(null, { status: 308, headers: range ? { range } : {} });

// A position-addressed virtual file also covers very large offsets without allocating the whole video.
function fixture(...responses: (Response | Error)[]) {
  const requests: { url: string; init: RequestInit; headers: Headers }[] = [];
  const saved: [string, number][] = [];
  const reads: [number, number][] = [];
  const refreshes: boolean[] = [];
  const opts = {
    metadata,
    size: 6,
    file: {
      async read(bytes: Uint8Array, start: number, length: number, position: number) {
        reads.push([position, length]);
        const bytesRead = Math.min(length, 1024 * 1024);
        bytes.fill(0, start, start + bytesRead);
        bytes[start] = position % 256;
        return { bytesRead, buffer: bytes };
      },
    } as unknown as FileHandle,
    checkpoint(url: string, next: number) {
      saved.push([url, next]);
    },
    async accessToken(refresh = false) {
      refreshes.push(refresh);
      return refresh ? "replacement" : "secret";
    },
    fetcher: (async (input, init = {}) => {
      requests.push({ url: String(input), init, headers: new Headers(init.headers) });
      const response = responses.shift() ?? new Response(null, { status: 418 });
      if (response instanceof Error) throw response;
      return response;
    }) as typeof fetch,
  };
  const ranges = () => requests.map((r) => r.headers.get("content-range"));
  return { opts, requests, reads, saved, refreshes, ranges };
}

test("initiates one session with unmodified UTF-8 metadata, then sends fixed-size MP4 chunks", async () => {
  const chunk = 8 * 1024 * 1024;
  const size = chunk + 2;
  const f = fixture(initiated(), partial(`bytes=0-${chunk - 1}`), complete());
  assert.equal(await upload({ ...f.opts, size }), "Lantern_123");
  assert.deepEqual(f.saved, [
    [session, 0],
    [session, chunk],
    [session, size],
  ]);
  const [post, first, last] = f.requests;
  assert.ok(post && first && last);
  assert.equal(post.init.method, "POST");
  const url = new URL(post.url);
  assert.equal(url.origin + url.pathname, "https://www.googleapis.com/upload/youtube/v3/videos");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    uploadType: "resumable",
    part: "snippet,status",
    notifySubscribers: "false",
  });
  assert.equal(post.init.body, JSON.stringify(metadata));
  assert.equal(post.init.redirect, "error");
  assert.equal(post.headers.get("content-length"), String(Buffer.byteLength(JSON.stringify(metadata))));
  assert.equal(post.headers.get("x-upload-content-length"), String(size));
  assert.equal(post.headers.get("x-upload-content-type"), "video/mp4");
  assert.deepEqual(f.ranges(), [null, `bytes 0-${chunk - 1}/${size}`, `bytes ${chunk}-${size - 1}/${size}`]);
  for (const r of f.requests) {
    assert.equal(r.headers.get("authorization"), "Bearer secret");
    assert.ok(r.init.signal instanceof AbortSignal);
  }
  for (const r of [first, last]) {
    assert.equal(r.url, session);
    assert.equal(r.init.method, "PUT");
    assert.equal(r.init.redirect, "manual");
    assert.equal(r.headers.get("content-type"), "video/mp4");
    assert.ok(r.init.body instanceof Uint8Array);
    assert.equal(r.headers.get("content-length"), String(r.init.body.byteLength));
  }
  assert.equal(f.reads.length, 9); // Eight short reads to fill one chunk, then the two-byte tail.
  assert.deepEqual(f.reads.at(-1), [chunk, 2]);
});

test("a restart probes first and reads only the missing tail of a huge video", async () => {
  const size = 150 * 1024 ** 3;
  const f = fixture(partial(`bytes=0-${size - 4}`), complete());
  const url = session.replace("www.", "youtube.");
  await upload({ ...f.opts, size, session: url });
  assert.deepEqual(f.ranges(), [`bytes */${size}`, `bytes ${size - 3}-${size - 1}/${size}`]);
  assert.equal(f.requests[0]?.headers.get("content-length"), "0");
  assert.equal(f.requests[0]?.init.body, null);
  assert.deepEqual(f.reads, [[size - 3, 3]]);
  assert.deepEqual(f.saved, [
    [url, size - 3],
    [url, size],
  ]);
});

test("an already completed session returns the ID without opening a new session or reading media", async () => {
  const f = fixture(complete(200));
  assert.equal(await upload({ ...f.opts, session }), "Lantern_123");
  assert.deepEqual(f.ranges(), ["bytes */6"]);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.saved, [[session, 6]]);
});

test("an empty probe and a partial acknowledgment use the exact authoritative byte count", async () => {
  const f = fixture(partial(), partial("bytes=0-2"), complete());
  await upload({ ...f.opts, session });
  assert.deepEqual(f.ranges(), ["bytes */6", "bytes 0-5/6", "bytes 3-5/6"]);
  assert.deepEqual(f.reads, [
    [0, 6],
    [3, 3],
  ]);
  assert.deepEqual(f.requests[2]?.init.body, Uint8Array.of(3, 0, 0));
});

test("a lost final response is recovered with one empty probe, never a second insert", async () => {
  const f = fixture(initiated(), new Error(session), complete());
  assert.equal(await upload(f.opts), "Lantern_123");
  assert.deepEqual(f.ranges(), [null, "bytes 0-5/6", "bytes */6"]);
  assert.deepEqual(f.reads, [[0, 6]]);
});

test("a transient server failure probes for progress before attempting another chunk", async () => {
  const f = fixture(initiated(), new Response(null, { status: 503 }), partial("bytes=0-1"), complete());
  await upload(f.opts);
  assert.deepEqual(f.ranges(), [null, "bytes 0-5/6", "bytes */6", "bytes 2-5/6"]);
  assert.deepEqual(f.saved, [
    [session, 0],
    [session, 2],
    [session, 6],
  ]);
});

test("a truncated final resource or 308 acknowledging the whole file triggers only a status probe", async () => {
  for (const incomplete of [new Response('{"id":', { status: 201 }), partial("bytes=0-5")]) {
    const f = fixture(initiated(), incomplete, complete());
    assert.equal(await upload(f.opts), "Lantern_123");
    assert.deepEqual(f.ranges(), [null, "bytes 0-5/6", "bytes */6"]);
  }
  const uncertain = fixture(initiated(), Response.json({}), Response.json({ id: session }));
  await assert.rejects(upload(uncertain.opts), /video ID.*Check YouTube Studio/);
  assert.deepEqual(uncertain.reads, [[0, 6]]);
});

test("an expired session halts for manual reconciliation without replacing it", async () => {
  for (const status of [404, 410]) {
    const f = fixture(new Response(session, { status }));
    await assert.rejects(upload({ ...f.opts, session }), /expired.*Check YouTube Studio/);
    assert.deepEqual(f.ranges(), ["bytes */6"]);
    assert.deepEqual(f.reads, []);
  }
});

test("rejects unsafe saved and returned session URLs and never follows redirects", async () => {
  for (const bad of [
    "",
    session.replace("https:", "http:"),
    session.replace(".com", ".com.attacker.example"),
    session.replace("www.", "username@www."),
    session.replace(".com", ".com:8888"),
    session.replace("www.", "unrelated."),
    session.replace("/videos?", "/other?"),
    session.replace("upload_id=", "invalid="),
    session + "#fragment",
  ]) {
    const f = fixture(initiated(bad));
    await assert.rejects(upload({ ...f.opts, session: bad }), /untrusted/);
    assert.deepEqual(f.refreshes, []);
    await assert.rejects(upload(f.opts), /untrusted/);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.saved, []);
  }
  for (const status of [302, 307, 308]) {
    const f = fixture(new Response(null, { status, headers: { location: session } }));
    await assert.rejects(upload({ ...f.opts, session }), /redirect/);
    assert.deepEqual(f.ranges(), ["bytes */6"]);
  }
});

test("rejects inconsistent ranges and excessive Retry-After without speculative reads", async () => {
  for (const range of ["garbage", "bytes=1-3", "bytes=0-6", "bytes=0-1,3-5", "bytes=0-9007199254740992"]) {
    const f = fixture(partial(range));
    await assert.rejects(upload({ ...f.opts, session }), /range/);
    assert.deepEqual(f.reads, []);
  }
  const pause = fixture(new Response(null, { status: 308, headers: { "Retry-After": "3600" } }));
  await assert.rejects(upload({ ...pause.opts, session }), /longer pause/);
  assert.deepEqual(pause.reads, []);
});

test("refreshes a rejected access token once and redacts authentication errors", async () => {
  const unauthorized = () => new Response(session, { status: 401 });
  const f = fixture(unauthorized(), complete());
  await upload({ ...f.opts, session });
  assert.deepEqual(f.refreshes, [false, true]);
  assert.equal(f.requests[1]?.headers.get("authorization"), "Bearer replacement");
  const invalid = fixture(unauthorized(), unauthorized());
  await assert.rejects(upload(invalid.opts), /authorization failed/);
  assert.equal(invalid.requests.length, 2);
  await assert.rejects(
    upload({
      ...invalid.opts,
      accessToken: async () => {
        throw new Error(session);
      },
    }),
    { message: "Cannot authorize the YouTube upload. Check the connection and reconnect if needed." },
  );
});

test("distinguishes project quota, channel limits and access restrictions without exposing error bodies", async () => {
  for (const [status, reason, message] of [
    [403, "quotaExceeded", /quota/],
    [400, "uploadLimitExceeded", /daily video upload limit/],
    [403, "forbidden", /permissions.*audit/],
    [400, "invalidTitle", /metadata/],
  ] as const) {
    const f = fixture(Response.json({ error: { message: session, errors: [{ reason }] } }, { status }));
    await assert.rejects(upload(f.opts), (error: Error) => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /secret|https|upload_id/);
      return true;
    });
  }
});

test("checkpoint failures prevent media transfer and a short file is never zero padded", async () => {
  const f = fixture(initiated());
  await assert.rejects(
    upload({
      ...f.opts,
      checkpoint() {
        throw new Error(session);
      },
    }),
    /Cannot save/,
  );
  assert.deepEqual(f.reads, []);
  const g = fixture(initiated());
  const file = {
    async read() {
      return { bytesRead: 0 };
    },
  } as unknown as FileHandle;
  await assert.rejects(upload({ ...g.opts, file }), /Cannot read/);
  assert.deepEqual(g.ranges(), [null]);
  assert.deepEqual(g.saved, [[session, 0]]);
});

test("never starts an insert for an invalid video size", async () => {
  const f = fixture();
  for (const size of [0, -1, 1.1, Number.NaN, 256 * 1024 ** 3 + 1]) {
    await assert.rejects(upload({ ...f.opts, size }), /256 GiB/);
  }
  assert.deepEqual(f.requests, []);
});

test("an oversized success payload and a later expired session cannot trigger another insert", async () => {
  const f = fixture(
    initiated(),
    Response.json({ id: "bad", huge: "x".repeat(300_000) }),
    new Response(null, { status: 410 }),
  );
  await assert.rejects(upload(f.opts), /Check YouTube Studio/);
  assert.deepEqual(f.ranges(), [null, "bytes 0-5/6", "bytes */6"]);
  assert.deepEqual(f.saved, [
    [session, 0],
    [session, 6],
  ]);
});
