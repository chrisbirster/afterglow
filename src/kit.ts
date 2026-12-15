import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

function readSheet(path: string) {
  const stem = basename(path, ".txt");
  const video = stem + ".mp4";
  const lines = readFileSync(path, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  const heading = (s: string) => lines.findIndex((line) => line.trim() === s);
  const t = heading("TITLE");
  const d = heading("DESCRIPTION");
  const end = heading("OPTIONAL PINNED COMMENT");
  const title = lines
    .slice(t + 1, d)
    .join("\n")
    .trim();
  const description = lines
    .slice(d + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();
  if (t < 1 || d <= t || (end !== -1 && end <= d) || !title || title.includes("\n") || !description) {
    throw new Error(`Invalid title or description in ${basename(path)}`);
  }
  const header = lines.slice(0, t).map((line) => line.trim());
  if (!header.includes(video)) throw new Error(`Expected ${video} in ${basename(path)}`);
  const image = stem + ".jpg";
  const thumbnail = header.includes(`Thumbnail • ${image}`) ? image : undefined;
  return { video, title, description, thumbnail };
}

/** Read the extracted kit only. Return draft basenames and any exact MP4 basenames still needed. */
export function importKit(mediaRoot: string, outDir: string): { created: string[]; missing: string[] } {
  const root = resolve(mediaRoot);
  const out = resolve(outDir);
  if (!lstatSync(root).isDirectory()) throw new Error("The media root must be a real directory.");
  const sheets = new Map<string, string>();
  // A null entry records a collision. Unrelated duplicate filenames can be ignored.
  const assets = new Map<string, string | null>();
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (name.startsWith(".")) continue; // Drafts only accept visible relative paths.
      const path = join(dir, name);
      if (entry.isDirectory()) walk(path);
      if (!entry.isFile()) continue; // Ignore symlinks and other special entries.
      const id = /^(\d{2})(?:[-_ ][^/\\]+)?\.txt$/.exec(name)?.[1];
      if (id && basename(dir) === "Upload-copy") {
        if (sheets.has(id)) throw new Error(`Ambiguous upload copy for ${id}`);
        sheets.set(id, path);
      } else if (name.endsWith(".mp4") || (basename(dir) === "Thumbnails" && name.endsWith(".jpg"))) {
        assets.set(name, assets.has(name) ? null : relative(root, path).split(sep).join("/"));
      }
    }
  }
  walk(root);
  function match(name: string) {
    const path = assets.get(name);
    if (path === null) throw new Error(`Ambiguous duplicate file: ${name}`);
    return path;
  }

  // Check output components up to the common parent, so a link cannot redirect a write into the kit.
  for (let dir = out; dir === out || !root.startsWith(dir + sep); dir = dirname(dir)) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing symlink in output path: ${dir}`);
    }
    if (dir === dirname(dir)) break;
  }
  const drafts = new Map<string, string>();
  const missing: string[] = [];
  for (const [id, path] of [...sheets].sort(([a], [b]) => a.localeCompare(b))) {
    const sheet = readSheet(path);
    const file = match(sheet.video);
    if (!file) {
      missing.push(sheet.video);
      continue;
    }
    const name = id + ".json";
    if (lstatSync(join(out, name), { throwIfNoEntry: false })) {
      throw new Error(`Refusing to overwrite existing draft: ${name}`);
    }
    drafts.set(
      name,
      JSON.stringify(
        {
          file,
          title: sheet.title,
          description: sheet.description,
          thumbnail: sheet.thumbnail ? match(sheet.thumbnail) : undefined,
          categoryId: "10",
          containsSyntheticMedia: true,
          selfDeclaredMadeForKids: null,
        },
        null,
        2,
      ) + "\n",
    );
  }
  // Complete preflight before writing even the first draft. Exclusive creation also protects reruns.
  if (drafts.size) mkdirSync(out, { recursive: true, mode: 0o700 });
  for (const [name, json] of drafts) {
    writeFileSync(join(out, name), json, { flag: "wx", mode: 0o600 });
  }
  return { created: [...drafts.keys()], missing };
}
