import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect, disconnect, insightsAccount, loadAccount } from "../src/auth.ts";

const redirect = "http://127.0.0.1:54567/oauth2callback";
const scope = "https://www.googleapis.com/auth/youtube.force-ssl";
const id = "UCabc12345_XYZ";
const client = { client_id: "desktop-id", client_secret: "desktop-secret" };
const tokens = {
  refresh_token: "test-refresh-token",
  access_token: "test-access-token",
  expires_in: 3600,
  scope,
};
const channel = { id, snippet: { title: "Afterglow" } };
type Options = NonNullable<Parameters<typeof connect>[2]>;

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "afterglow-auth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "private");
  const clientPath = join(root, "installed.json");
  const config = join(dir, "youtube.json");
  writeFileSync(
    clientPath,
    JSON.stringify({
      installed: { ...client, token_uri: "https://example.invalid/not-google" },
    }),
  );
  const requests: Request[] = [];
  const urls: URL[] = [];
  const prompts: string[] = [];
  const options: Options = {
    login: async (build) => {
      const url = build(redirect);
      urls.push(url);
      const result = new URL(redirect);
      result.searchParams.set("state", url.searchParams.get("state") ?? "");
      result.searchParams.set("code", "one-time-code");
      return result;
    },
    fetch: async (url, init) => {
      requests.push(new Request(url, init));
      return Response.json(requests.length % 2 ? tokens : { items: [channel] });
    },
    confirm: async (prompt) => {
      prompts.push(prompt);
      return id;
    },
  };
  const run = (override: Options = {}) => connect(dir, clientPath, { ...options, ...override });
  return { dir, config, clientPath, requests, urls, prompts, run };
}

test("Desktop consent binds PKCE, callback and Google channel before writing credentials", async (t) => {
  const { config, dir, requests, urls, run } = setup(t);
  await run({
    confirm: async (prompt) => {
      assert.match(prompt, /Afterglow/);
      assert.ok(prompt.includes(id));
      assert.ok(!prompt.includes(tokens.refresh_token) && !prompt.includes(tokens.access_token));
      assert.ok(!existsSync(config));
      return id;
    },
  });
  const url = urls[0]!;
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.ok(!url.href.includes(client.client_secret));
  assert.equal(url.searchParams.get("redirect_uri"), redirect);
  assert.equal(url.searchParams.get("scope"), scope);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.ok(url.searchParams.get("prompt")?.split(" ").includes("consent"));
  assert.ok(url.searchParams.get("state")!.length >= 32);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const exchange = requests[0]!;
  assert.equal(exchange.redirect, "error");
  assert.equal(exchange.url, "https://oauth2.googleapis.com/token");
  assert.equal(exchange.method, "POST");
  const form = new URLSearchParams(await exchange.text());
  assert.equal(form.get("code"), "one-time-code");
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("client_secret"), client.client_secret);
  assert.equal(form.get("redirect_uri"), redirect);
  const verifier = form.get("code_verifier")!;
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.ok(!url.href.includes(verifier));
  assert.equal(
    createHash("sha256").update(verifier).digest("base64url"),
    url.searchParams.get("code_challenge"),
  );
  const lookup = requests[1]!;
  assert.equal(new URL(lookup.url).searchParams.get("mine"), "true");
  assert.equal(new URL(lookup.url).pathname, "/youtube/v3/channels");
  assert.equal(lookup.headers.get("Authorization"), "Bearer test-access-token");
  assert.deepEqual(readdirSync(dir), ["youtube.json"]);
  if (process.platform !== "win32") assert.equal(statSync(config).mode & 0o777, 0o600);
  const text = readFileSync(config, "utf8");
  assert.ok(text.includes(tokens.refresh_token));
  for (const secret of [verifier, "one-time-code", tokens.access_token]) assert.ok(!text.includes(secret));
  const account = loadAccount(dir);
  assert.equal(account.title, "Afterglow");
  assert.equal(account.channelId, id);
  assert.deepEqual(JSON.parse(JSON.stringify(account)), { channelId: id, title: "Afterglow" });
});

test("a mismatched channel confirmation leaves prior credentials intact and each login has fresh PKCE and state", async (t) => {
  const { config, run, urls } = setup(t);
  await run();
  const previous = readFileSync(config);
  await assert.rejects(run({ confirm: async () => id.toLowerCase() }), /not confirmed/);
  assert.deepEqual(readFileSync(config), previous);
  for (const key of ["state", "code_challenge"]) {
    assert.notEqual(urls[0]!.searchParams.get(key), urls[1]!.searchParams.get(key));
  }
});

test("analytics requires both read scopes, preserves old grants on failure and binds the intended channel", async (t) => {
  const { run, dir, config, urls } = setup(t);
  await run();
  assert.throws(() => insightsAccount(dir), /insights:setup/);
  const previous = readFileSync(config);
  const scopes = [scope, "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/yt-analytics.readonly"];
  const grant = (value?: string): typeof fetch => async (url) => Response.json(
    String(url).endsWith("/token") ? { ...tokens, scope: value } : { items: [channel] },
  );
  for (const missing of [undefined, scope, scopes.slice(0, 2).join(" "), scopes.slice(1).join(" ")]) {
    await assert.rejects(run({ insights: true, fetch: grant(missing) }), /not granted/);
    assert.deepEqual(readFileSync(config), previous);
  }
  const options = { insights: true, fetch: grant(scopes.join(" ")) };
  await assert.rejects(run({ ...options, expectedChannelId: "UCother" }), /does not match/);
  assert.deepEqual(readFileSync(config), previous);
  await run({ ...options, expectedChannelId: id });
  assert.deepEqual(urls.at(-1)!.searchParams.get("scope")?.split(" "), scopes);
  assert.equal(insightsAccount(dir).channelId, id);
  await assert.rejects(loadAccount(dir, grant(scope)).accessToken(), /not granted/);
  assert.equal(await loadAccount(dir, grant()).accessToken(), tokens.access_token);
});

test("wrong state, duplicate code, altered redirect and denied consent never reach the token endpoint", async (t) => {
  const { config, run, requests } = setup(t);
  for (const problem of ["state", "duplicate", "redirect", "denied"]) {
    await assert.rejects(
      run({
        login: async (build) => {
          const callback = new URL(redirect);
          callback.searchParams.set("state", build(redirect).searchParams.get("state")!);
          callback.searchParams.set("code", "code");
          if (problem === "state") callback.searchParams.set("state", "wrong");
          if (problem === "duplicate") callback.searchParams.append("code", "twice");
          if (problem === "redirect") callback.port = "55555";
          if (problem === "denied") callback.searchParams.set("error", "access_denied");
          return callback;
        },
      }),
      /sign-in/,
    );
  }
  assert.equal(requests.length, 0);
  assert.ok(!existsSync(config));
});

test("malformed desktop client and Google errors do not disclose credentials", async (t) => {
  const { run, urls, clientPath } = setup(t);
  await assert.rejects(
    run({
      fetch: async () => {
        throw new Error(client.client_secret);
      },
    }),
    /Check your connection/,
  );
  await assert.rejects(run({ fetch: async () => new Response(client.client_secret, { status: 400 }) }), {
    message: "Google token exchange failed (HTTP 400). Run connect again.",
  });
  writeFileSync(clientPath, JSON.stringify({ web: client }));
  await assert.rejects(run(), /Desktop app/);
  writeFileSync(clientPath, client.client_secret);
  await assert.rejects(run(), { message: "Provide Google's downloaded Desktop app OAuth client JSON file." });
  assert.equal(urls.length, 2);
});

test("an incomplete grant or ambiguous upload destination cannot be saved", async (t) => {
  const { run, prompts, config } = setup(t);
  await assert.rejects(
    run({ fetch: async () => Response.json({ access_token: "token" }) }),
    /Offline access/,
  );
  await assert.rejects(
    run({ fetch: async () => Response.json({ ...tokens, scope: "openid" }) }),
    /not granted/,
  );
  for (const items of [[], [channel, channel], [{ id }]]) {
    await assert.rejects(
      run({
        fetch: async (url) => Response.json(String(url).endsWith("/token") ? tokens : { items }),
      }),
      /channel/,
    );
  }
  assert.equal(prompts.length, 0);
  assert.ok(!existsSync(config));
});

test("refreshes are shared, cached until near expiration, forced on demand, and retried after failure", async (t) => {
  const { dir, run } = setup(t);
  await run();
  const requests: Request[] = [];
  const account = loadAccount(dir, async (url, init) => {
    requests.push(new Request(url, init));
    const n = requests.length;
    if (n === 3) return new Response(tokens.refresh_token, { status: 401 });
    return Response.json({ access_token: `access-${n}`, expires_in: n === 2 ? 5 : 3600 });
  });
  const { accessToken } = account;
  assert.deepEqual(await Promise.all([accessToken(), accessToken(), accessToken(true)]), [
    "access-1",
    "access-1",
    "access-1",
  ]);
  assert.equal(await accessToken(), "access-1");
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await requests[0]!.text())), {
    ...client,
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
  });
  assert.deepEqual(await Promise.all([accessToken(true), accessToken()]), ["access-2", "access-2"]);
  await assert.rejects(accessToken(), /HTTP 401/);
  assert.equal(await accessToken(), "access-4");
});

test("disconnect revokes using a POST body, clears the account, and is idempotent", async (t) => {
  const { dir, config, run } = setup(t);
  await run();
  const requests: Request[] = [];
  const revoke: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return new Response("");
  };
  await disconnect(dir, revoke);
  await disconnect(dir, revoke);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.method, "POST");
  assert.equal(requests[0]!.url, "https://oauth2.googleapis.com/revoke");
  assert.equal(new URLSearchParams(await requests[0]!.text()).get("token"), tokens.refresh_token);
  assert.ok(!existsSync(config));
  assert.throws(() => loadAccount(dir), /connect/);
});

test("failed revocation still removes local access and warns about Google", async (t) => {
  const { dir, config, run } = setup(t);
  await run();
  await assert.rejects(
    disconnect(dir, async () => new Response("", { status: 503 })),
    /myaccount.google.com/,
  );
  assert.ok(!existsSync(config));
});

test(
  "a world-readable credential file is refused on POSIX",
  { skip: process.platform === "win32" },
  async (t) => {
    const { dir, config, run } = setup(t);
    await run();
    chmodSync(config, 0o644);
    assert.throws(() => loadAccount(dir), /0600/);
  },
);
