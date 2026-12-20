import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { Problem } from "./draft.ts";
import { type Publisher, safeError } from "./publisher.ts";

async function body(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new Problem(415, "Send application/json. Keep MP4s in the media directory.");
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32 * 1024) throw new Problem(413, "JSON exceeds 32 KiB.");
    buffers.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(buffers).toString("utf8")) as unknown;
  } catch {
    throw new Problem(400, "Invalid JSON.");
  }
}

export function api(service: Publisher, key: string, insights?: () => unknown) {
  if (key.length < 32) throw new Error("Invalid local API token.");
  const token = Buffer.from("Bearer " + key);
  const server = createServer(async (req, res) => {
    function send(status: number, value: unknown) {
      res
        .writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          Connection: "close",
        })
        .end(JSON.stringify(value));
    }
    try {
      const host = "127.0.0.1:" + req.socket.localPort;
      if (req.headers.host !== host || req.headers.origin !== undefined)
        throw new Problem(403, "Local API clients only.");
      const supplied = Buffer.from(req.headers.authorization ?? "");
      if (supplied.length !== token.length || !timingSafeEqual(supplied, token))
        throw new Problem(401, "A local bearer token is required.");
      const path = req.url ?? "";
      if (req.method === "GET" && path === "/v1/channel") return send(200, await service.channel());
      if (insights && req.method === "GET" && path === "/v1/insights") {
        const data = insights();
        if (!data) throw new Problem(404, "No report for this channel. Run npm run insights.");
        return send(200, data);
      }
      if (path === "/v1/uploads") {
        if (req.method === "GET") return send(200, service.list());
        if (req.method === "POST") return send(202, await service.create(await body(req)));
      }
      const match = /^\/v1\/uploads\/([a-f0-9]{32})(?:\/(retry|publish|video))?$/.exec(path);
      const id = match?.[1];
      if (id) {
        const action = match[2];
        if (req.method === "GET" && !action) return send(200, service.get(id));
        if (req.method === "GET" && action === "video") return send(200, await service.live(id));
        if (req.method === "POST" && action === "retry") return send(202, service.retry(id, await body(req)));
        if (req.method === "POST" && action === "publish")
          return send(200, await service.publish(id, await body(req)));
      }
      throw new Problem(404, "Unknown endpoint.");
    } catch (err) {
      send(err instanceof Problem ? err.status : 502, { error: safeError(err) });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}
