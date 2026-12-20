import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

const scope = "https://www.googleapis.com/auth/youtube.force-ssl";
const insightsScopes = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];
const tokenUrl = "https://oauth2.googleapis.com/token";
const channelUrl = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=2";
const file = (dir: string) => join(dir, "youtube.json");
const random = () => randomBytes(32).toString("base64url");

type Client = { client_id: string; client_secret: string };
type Credentials = Client & { refreshToken: string; channelId: string; title: string; insights?: boolean };
type Login = (buildUrl: (redirect: string) => URL) => Promise<URL>;
type ConnectOptions = {
  insights?: boolean;
  expectedChannelId?: string;
  fetch?: typeof fetch;
  login?: Login;
  confirm?: (prompt: string) => Promise<string>;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function readJson(path: string, error: string): Record<string, unknown> {
  try {
    return object(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    // The JSON parser's error may include part of a token or client secret.
    throw new Error(error);
  }
}

function valid(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

function client(data: Record<string, unknown>, error: string): Client {
  const { client_id, client_secret } = data;
  if (!valid(client_id) || !valid(client_secret)) throw new Error(error);
  return { client_id, client_secret };
}

function credentials(dir: string): Credentials {
  const error = "No usable YouTube account. Run connect again.";
  const stat = lstatSync(file(dir), { throwIfNoEntry: false });
  if (!stat) throw new Error(error);
  if (!stat.isFile() || (process.platform !== "win32" && stat.mode & 0o077)) {
    throw new Error("YouTube credentials must be a private file with permissions 0600.");
  }
  const data = readJson(file(dir), error);
  const { refreshToken, channelId, title } = data;
  if (!valid(refreshToken) || !valid(channelId) || typeof title !== "string") throw new Error(error);
  return { ...client(data, error), refreshToken, channelId, title, insights: data.insights === true };
}

function save(dir: string, data: Credentials): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.youtube-${random()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, file(dir));
  } finally {
    rmSync(temp, { force: true });
  }
}

const loopbackLogin: Login = async (buildUrl) => {
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Unable to start the local sign-in page.");
    const host = `127.0.0.1:${address.port}`;
    const redirect = `http://${host}/oauth2callback`;
    const url = buildUrl(redirect);
    return await new Promise<URL>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Google sign-in timed out. Run connect again.")),
        300_000,
      );
      server.once("close", () => clearTimeout(timer));
      server.once("error", () => reject(new Error("Local sign-in failed.")));
      server.on("request", (req, res) => {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Connection", "close");
        if (req.method !== "GET" || req.headers.host !== host || !req.url?.startsWith("/oauth2callback?")) {
          res.writeHead(404).end("Not found.");
          return;
        }
        const callback = new URL(req.url, redirect);
        if (callback.searchParams.get("state") !== url.searchParams.get("state")) {
          res.writeHead(400).end("Sign-in request did not match. Use the link in your terminal.");
          return;
        }
        res.end("Return to your terminal to finish connecting. You can close this tab.");
        resolve(callback);
      });
      process.stdout.write(
        `Open this link in a browser on this computer and choose your YouTube channel.\n${url.href}\n`,
      );
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
};

async function ask(prompt: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(prompt);
    for await (const line of terminal) return line;
    return "";
  } finally {
    terminal.close();
  }
}

async function request(fetcher: typeof fetch, url: string, init: RequestInit, operation: string) {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error(`${operation} failed. Check your connection and retry.`);
  }
  if (!response.ok) {
    const help = response.status === 400 || response.status === 401 ? " Run connect again." : "";
    throw new Error(`${operation} failed (HTTP ${response.status}).${help}`);
  }
  return response;
}

async function json(response: Response) {
  try {
    return object(await response.json());
  } catch {
    throw new Error("Google returned an unreadable response.");
  }
}

async function exchange(fetcher: typeof fetch, form: Record<string, string>, insights = false) {
  const response = await request(
    fetcher,
    tokenUrl,
    {
      method: "POST",
      body: new URLSearchParams(form),
    },
    "Google token exchange",
  );
  const { access_token, refresh_token, expires_in, scope: granted } = await json(response);
  if (granted !== undefined && (typeof granted !== "string" || !granted.split(" ").includes(scope))) {
    throw new Error("YouTube access was not granted. Run connect again.");
  }
  // The initial grant must explicitly include both read permissions. Google can omit
  // the scope field when refreshing an unchanged grant.
  if (insights && (granted !== undefined || form.grant_type === "authorization_code") &&
      (typeof granted !== "string" || !insightsScopes.every(s => granted.split(" ").includes(s)))) {
    throw new Error("Analytics access was not granted. Run npm run insights:setup again and allow both read permissions.");
  }
  if (!valid(access_token)) throw new Error("Google did not return an access token.");
  return {
    accessToken: access_token,
    refreshToken: refresh_token,
    expiresIn: typeof expires_in === "number" ? expires_in : 0,
  };
}

export async function connect(dir: string, clientPath: string, options: ConnectOptions = {}): Promise<void> {
  const error = "Provide Google's downloaded Desktop app OAuth client JSON file.";
  const installed = client(object(readJson(clientPath, error).installed), error);
  const fetcher = options.fetch ?? fetch;
  const verifier = random();
  const state = random();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: installed.client_id,
    scope: options.insights ? [scope, ...insightsScopes].join(" ") : scope,
    state,
    response_type: "code",
    access_type: "offline",
    prompt: "select_account consent",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  const callback = await (options.login ?? loopbackLogin)((redirect) => {
    url.searchParams.set("redirect_uri", redirect);
    return url;
  });
  const params = callback.searchParams;
  const redirect = url.searchParams.get("redirect_uri");
  if (
    redirect !== callback.origin + callback.pathname ||
    params.getAll("state").length !== 1 ||
    params.get("state") !== state
  ) {
    throw new Error("Google sign-in did not match the original request.");
  }
  const code = params.get("code");
  if (params.has("error") || params.getAll("code").length !== 1 || !valid(code)) {
    throw new Error("Google sign-in was denied or incomplete.");
  }
  const { accessToken, refreshToken } = await exchange(fetcher, {
    ...installed,
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: redirect,
  }, options.insights);
  if (!valid(refreshToken)) throw new Error("Offline access was not granted. Run connect again.");
  const channels = await json(
    await request(
      fetcher,
      channelUrl,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      "YouTube channel lookup",
    ),
  );
  // A normal videos.insert uses the channel Google bound to this grant.
  // Picking an arbitrary channel from a list cannot change the upload destination.
  if (!Array.isArray(channels.items) || channels.items.length !== 1 || channels.nextPageToken) {
    throw new Error(
      "Expected exactly one YouTube channel. Run connect and select the desired channel in Google.",
    );
  }
  const channel = object(channels.items[0]);
  const channelId = channel.id;
  const title = object(channel.snippet).title;
  if (!valid(channelId) || !/^[\w-]+$/.test(channelId) || typeof title !== "string" || !title.trim()) {
    throw new Error("YouTube did not identify the selected channel.");
  }
  const safeTitle = title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
  if (options.expectedChannelId && channelId !== options.expectedChannelId)
    throw new Error("The selected channel does not match the requested channel ID. No credentials were saved.");
  const answer = await (options.confirm ?? ask)(
    `YouTube channel  ${safeTitle}\nChannel ID       ${channelId}\nType that channel ID to connect, or press Enter to cancel. `,
  );
  if (answer.trim() !== channelId) throw new Error("Channel ID not confirmed. No credentials were saved.");
  save(dir, { ...installed, refreshToken, channelId, title: safeTitle, insights: options.insights });
}

export function insightsAccount(dir: string) {
  if (!credentials(dir).insights)
    throw new Error("Connect with npm run insights:setup to enable YouTube Analytics.");
  return loadAccount(dir);
}

export function loadAccount(dir: string, fetcher: typeof fetch = fetch) {
  const { channelId, title, client_id, client_secret, refreshToken, insights } = credentials(dir);
  let cached: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;
  function accessToken(forceRefresh = false): Promise<string> {
    if (pending) return pending;
    if (!forceRefresh && cached && Date.now() < cached.until) return Promise.resolve(cached.token);
    cached = undefined;
    const start = Date.now();
    pending = exchange(fetcher, {
      client_id,
      client_secret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }, insights)
      .then(({ accessToken, expiresIn }) => {
        cached = { token: accessToken, until: start + (expiresIn - 60) * 1000 };
        return accessToken;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }
  return { channelId, title, accessToken };
}

export async function disconnect(dir: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (!lstatSync(file(dir), { throwIfNoEntry: false })) return;
  try {
    const { refreshToken } = credentials(dir);
    await request(
      fetcher,
      "https://oauth2.googleapis.com/revoke",
      {
        method: "POST",
        body: new URLSearchParams({ token: refreshToken }),
      },
      "Google revocation",
    );
  } catch {
    throw new Error(
      "Local credentials removed. Revocation could not be verified. Remove access at https://myaccount.google.com/connections",
    );
  } finally {
    rmSync(file(dir), { force: true });
  }
}
