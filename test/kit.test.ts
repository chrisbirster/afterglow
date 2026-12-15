import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { importKit } from "../src/kit.ts";

const session = "03-Snowfall-at-the-Bookshop";
const short = "11-Counting-Snowflakes";
const chapters = "The shop is closed.\n\n00:00 Snow Line\n03:00 Blue Pencil\n\n#CozyJazz #WinterLofi";

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "afterglow-kit-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "my media");
  const out = join(temp, "private drafts");
  const put = (path: string, contents = "") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  function sheet(stem: string) {
    const long = stem === session;
    const text = [
      "AFTERGLOW   /   " + stem.slice(0, 2) + (long ? "     15:00" : "     25 s"),
      stem + ".mp4",
      long ? "Thumbnail • " + stem + ".jpg" : "Related video • " + session + ".mp4",
      "",
      "TITLE",
      long ? "Snowfall | Cozy Jazz" : "Pip’s first shift",
      "",
      "DESCRIPTION",
      long ? chapters : "How many?\n\n#Shorts",
      "",
      "OPTIONAL PINNED COMMENT",
      "Which book would you take?",
      "",
    ].join("\n");
    const path = join(root, "unpacked", "Upload-copy", stem + ".txt");
    put(path, "\uFEFF" + text.replaceAll("\n", "\r\n"));
    return path;
  }
  const video = (stem: string) => join(root, "batch one", "movies", stem + ".mp4");
  const thumbnail = join(root, "unpacked", "Thumbnails", session + ".jpg");
  const draft = (id: string) => JSON.parse(readFileSync(join(out, id + ".json"), "utf8"));
  return { root, out, put, sheet, video, thumbnail, draft };
}

test("imports nested long and Short assets, keeping chapter breaks and excluding private notes", (t) => {
  const { root, out, put, sheet, video, thumbnail, draft } = fixture(t);
  sheet(short);
  sheet(session);
  put(video(short));
  put(video(session));
  put(thumbnail);
  put(join(root, "Thumbnails", short + ".jpg")); // Not requested for this Short.
  const before = readdirSync(root, { recursive: true });
  assert.deepEqual(importKit(root, out), { created: ["03.json", "11.json"], missing: [] });
  assert.deepEqual(readdirSync(root, { recursive: true }), before);
  const defaults = { categoryId: "10", containsSyntheticMedia: true, selfDeclaredMadeForKids: null };
  assert.deepEqual(draft("03"), {
    ...defaults,
    file: "batch one/movies/" + session + ".mp4",
    title: "Snowfall | Cozy Jazz",
    description: chapters,
    thumbnail: "unpacked/Thumbnails/" + session + ".jpg",
  });
  assert.deepEqual(draft("11"), {
    ...defaults,
    file: "batch one/movies/" + short + ".mp4",
    title: "Pip’s first shift",
    description: "How many?\n\n#Shorts",
  });
});

test("reports a missing exact name, never substituting a renamed video or related session", (t) => {
  const { root, out, put, sheet, video, draft } = fixture(t);
  sheet(session);
  sheet(short);
  put(video(session));
  put(video(short + " (1)"));
  put(video("11-Unrelated"));
  put(join(root, session + ".jpg")); // Not in Thumbnails.
  assert.deepEqual(importKit(root, out), { created: ["03.json"], missing: [short + ".mp4"] });
  assert.ok(!("thumbnail" in draft("03")));
});

test("skips symlinked media and directories, even when the target exists", (t) => {
  const { root, out, put, sheet, video } = fixture(t);
  sheet(short);
  put(video(session));
  symlinkSync(video(session), video(short));
  const other = join(dirname(root), "other");
  put(join(other, short + ".mp4"));
  symlinkSync(other, join(root, "linked"), "dir");
  assert.deepEqual(importKit(root, out), { created: [], missing: [short + ".mp4"] });
  assert.ok(!existsSync(out));
});

for (const duplicate of ["video", "thumbnail", "sheet"]) {
  test(`refuses a duplicate ${duplicate} without creating drafts`, (t) => {
    const { root, out, put, sheet, video, thumbnail } = fixture(t);
    const path = sheet(session);
    put(video(session));
    put(thumbnail);
    const second = join(root, "another");
    if (duplicate === "video") put(join(second, session + ".mp4"));
    if (duplicate === "thumbnail") put(join(second, "Thumbnails", session + ".jpg"));
    if (duplicate === "sheet") put(join(second, "Upload-copy", session + ".txt"), readFileSync(path, "utf8"));
    assert.throws(() => importKit(root, out), /ambiguous/i);
    assert.ok(!existsSync(out));
  });
}

test("a conflicting output blocks the entire batch without overwriting an owner decision", (t) => {
  const { root, out, put, sheet, video } = fixture(t);
  for (const stem of [short, session]) {
    sheet(stem);
    put(video(stem));
  }
  const target = join(out, "11.json");
  put(target, '{"selfDeclaredMadeForKids":false}');
  assert.throws(() => importKit(root, out), /overwrite/);
  assert.deepEqual(readdirSync(out), ["11.json"]);
  assert.equal(readFileSync(target, "utf8"), '{"selfDeclaredMadeForKids":false}');
});

test("rejects a mismatched copy header and empty metadata", (t) => {
  const { root, out, put, sheet, video } = fixture(t);
  const path = sheet(session);
  const original = readFileSync(path, "utf8");
  put(video(session));
  for (const wrong of [
    original.replace(session + ".mp4", short + ".mp4"),
    original.replace("Snowfall | Cozy Jazz", ""),
    original.replace("DESCRIPTION", ""),
  ]) {
    put(path, wrong);
    assert.throws(() => importKit(root, out), /Expected|Invalid/);
  }
  assert.ok(!existsSync(out));
});

test("allows a nested output directory but refuses a symlink to another destination", (t) => {
  const { root, out, put, sheet, video } = fixture(t);
  sheet(short);
  put(video(short));
  mkdirSync(out);
  symlinkSync(out, join(root, "linked"), "dir");
  assert.throws(() => importKit(root, join(root, "linked", "drafts")), /symlink/);
  assert.deepEqual(readdirSync(out), []);
  const alias = join(dirname(root), "alias");
  symlinkSync(root, alias, "dir");
  assert.throws(() => importKit(root, join(alias, "drafts")), /symlink/);
  assert.ok(!existsSync(join(root, "drafts")));
  assert.deepEqual(importKit(root, join(root, "drafts")), { created: ["11.json"], missing: [] });
});
