import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { connect, disconnect, insightsAccount, loadAccount } from "./auth.ts";
import { catalog } from "./catalog.ts";
import { daily } from "./daily.ts";
import { preflightHour, renderHour } from "./hour.ts";
import { clearReports, latest, sync } from "./sync.ts";
import { cover, draft, withMovie } from "./draft.ts";
import { importKit } from "./kit.ts";
import { Publisher } from "./publisher.ts";
import { api } from "./server.ts";

const dir = join(homedir(), ".config", "afterglow");
const host = "127.0.0.1";
const port = 4782;
const usage = `Afterglow   •   node src/main.ts <command>

  import [output-dir]                        Build drafts from an extracted upload kit
  validate <draft.json>                      Check metadata and media locally
  connect <desktop-client.json>              Connect your YouTube channel
  insights-setup <client.json> [--daily]     Connect publishing + analytics and sync
  insights [--quiet]                         Refresh the local channel report
  daily install|status|remove                Manage the macOS 08:00 sync
  hour <new.mp4> [session.mp4 ...]           Use the leaders, or explicit local files
  live-check <hour.mp4>                      Test local encoding without broadcasting
  disconnect                                 Revoke access and remove local credentials
  serve                                      Start the API at http://127.0.0.1:4782

With the API running
  channel                                    Verify the connected channel
  upload <draft.json>                        Queue a private upload
  list                                       Show local uploads
  show <job-id>                              Show local progress and Studio link
  video <job-id>                             Read current state from YouTube
  retry <job-id> [--skip-thumbnail]          Resume a failed or interrupted upload
  publish <job-id> <video-id> public|unlisted
  schedule <job-id> <video-id> <RFC3339 time>

Set AFTERGLOW_MEDIA to your media folder. The default is ./media.`;

function media() {
  const root = resolve(process.env.AFTERGLOW_MEDIA || "media");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory())
    throw new Error("Create ./media or set AFTERGLOW_MEDIA to a directory.");
  return realpathSync(root);
}

function privateDir() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.mode & 0o077)
    throw new Error("Keep ~/.config/afterglow private with permissions 0700.");
}

function key(create = false) {
  const file = join(dir, "api-token");
  if (create && !lstatSync(file, { throwIfNoEntry: false }))
    writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.mode & 0o077)
    throw new Error("Expected a local API token with permissions 0600. Start the API first.");
  const token = readFileSync(file, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid local API token.");
  return token;
}

function read(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("Cannot read the draft. Check the path and JSON syntax.");
  }
}

async function request(path: string, data?: unknown) {
  const response = await fetch("http://" + host + ":" + port + "/v1/" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + key(), "Content-Type": "application/json" },
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(150_000),
  }).catch(() => {
    throw new Error("Cannot reach Afterglow. Start npm start and check job status before retrying.");
  });
  const result = (await response.json()) as { error?: string };
  if (!response.ok) throw new Error(result.error || "Local API request failed.");
  return result;
}

async function run(args: string[]) {
  const [action, arg, videoId, value] = args;
  if (!action || action === "--help" || action === "help") return console.log(usage);
  if (action === "live-check" && arg && args.length === 2) return preflightHour(arg);
  if (action === "hour" && arg && args.length > 2) return renderHour(args.slice(2), arg);
  if (action === "import" && args.length <= 2) return importKit(media(), resolve(arg ?? "drafts"));
  if (action === "validate" && arg && args.length === 2) {
    const root = media();
    const input = draft(read(arg));
    const size = await withMovie(root, input.file, async (_, __, size) => size);
    if (input.thumbnail) await cover(root, input.thumbnail);
    return { ...input, size };
  }
  privateDir();
  if (action === "insights-setup" && arg && (args.length === 2 || (args.length === 3 && videoId === "--daily"))) {
    await connect(dir, arg, { insights: true, expectedChannelId: process.env.AFTERGLOW_CHANNEL_ID });
    clearReports(dir);
    console.log("Connected. Restart the publisher if it was already running.");
    const data = await sync(dir);
    if (videoId === "--daily") {
      if (!data.rows.length) throw new Error("Daily sync skipped. Confirm the selected channel.");
      return daily("install");
    }
    return;
  }
  if (action === "insights" && (args.length === 1 || (args.length === 2 && arg === "--quiet")))
    return sync(dir, arg === "--quiet").then(() => undefined);
  if (action === "daily" && args.length === 2 && (arg === "install" || arg === "remove" || arg === "status")) {
    if (arg === "install") insightsAccount(dir);
    return daily(arg);
  }
  if (action === "hour" && arg && args.length === 2) {
    const { picks } = await sync(dir);
    if (!picks.length) throw new Error("Wait for two eligible long sessions with a clear leader.");
    const root = media();
    const files = readdirSync(root, { recursive: true, withFileTypes: true });
    const inputs = picks.map((code) => {
      const name = catalog.find(c => c.code === code)!.file;
      const matches = files.filter(f => f.isFile() && f.name === name);
      if (matches.length !== 1) throw new Error("Expected exactly one copy under the media folder of " + name);
      return join(matches[0]!.parentPath, name);
    });
    return renderHour(inputs, arg);
  }
  if (action === "connect" && arg && args.length === 2) {
    await connect(dir, arg, { expectedChannelId: process.env.AFTERGLOW_CHANNEL_ID });
    clearReports(dir);
    return "Connected. Restart the API before uploading.";
  }
  if (action === "disconnect" && args.length === 1) {
    try {
      await disconnect(dir);
    } finally {
      clearReports(dir);
    }
    return "Disconnected.";
  }
  if (action === "serve" && args.length === 1) {
    const account = loadAccount(dir);
    const publisher = new Publisher({ dir, media: media(), account });
    const server = api(publisher, key(true), () => latest(dir, account.channelId));
    server.listen(port, host);
    await once(server, "listening");
    console.log(
      "Afterglow on http://" + host + ":" + port + " for " + account.title + " (" + account.channelId + ")",
    );
    return;
  }
  if (action === "channel" && args.length === 1) return request("channel");
  if (action === "list" && args.length === 1) return request("uploads");
  if (action === "upload" && arg && args.length === 2) return request("uploads", read(arg));
  if (arg && /^[a-f0-9]{32}$/.test(arg)) {
    const path = "uploads/" + arg;
    if (action === "show" && args.length === 2) return request(path);
    if (action === "video" && args.length === 2) return request(path + "/video");
    if (action === "retry" && (args.length === 2 || (args.length === 3 && videoId === "--skip-thumbnail")))
      return request(path + "/retry", { skipThumbnail: videoId === "--skip-thumbnail" });
    if (action === "publish" && args.length === 4 && (value === "public" || value === "unlisted"))
      return request(path + "/publish", { videoId, privacyStatus: value });
    if (action === "schedule" && args.length === 4)
      return request(path + "/publish", { videoId, privacyStatus: "private", publishAt: value });
  }
  throw new Error(usage);
}

run(process.argv.slice(2))
  .then((result) => {
    if (result !== undefined)
      console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : "Afterglow failed.");
    process.exitCode = 1;
  });
