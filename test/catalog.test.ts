import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { catalog, classify } from "../src/catalog.ts";

test("all kit files and Bongo names map to unique codes and keep their formats", () => {
  const durations = [
    1500, 1200, 900, 1800, 900, 720, 1200, 600,
    25, 20, 20, 20, 23, 22, 19, 17, 18, 24, 20, 24, 30, 30, 30,
  ];
  assert.equal(catalog.length, durations.length);
  for (const [index, seconds] of durations.entries()) {
    const item = catalog[index]!;
    assert.equal(item.code, String(index + 1).padStart(2, "0"));
    assert.equal(item.format, index < 8 ? "Long" : "Short");
    assert.equal(item.character, index < 20 ? "Pip" : "Bongo");
    assert.equal(classify(item.file, seconds), item);
    assert.equal(classify(item.file.slice(0, -4).replaceAll("-", " "), seconds), item);
    if (index >= 8 && index < 16) {
      assert.equal(item.music, catalog[index - 8]!.music);
      assert.equal(item.setting, catalog[index - 8]!.setting);
    }
  }
});

test("matches the full title or stem across punctuation, accents, emoji and case", () => {
  assert.equal(classify("The cafe has a very particular breakfast inspector ☕ #Shorts", 22)?.code, "14");
  assert.equal(classify("Pip’s Day Off", 20)?.code, "19");
  assert.equal(classify("Snowfall at the Bookshop — 15 minutes of Cozy Jazz for Reading", 901)?.code, "03");
  assert.equal(classify("Bongo 🐈 O Christmas Tree", 20)?.code, "23");
});

test("does not infer tags from a topic, mismatched duration, different edition or ambiguous song", () => {
  assert.equal(classify("Last train", 1500), undefined);
  assert.equal(classify("Last Train to Lantern Vale", 25), undefined);
  assert.equal(classify("Last Train to Lantern Vale", 3600), undefined);
  assert.equal(classify("Counting Snowflakes remix", 20), undefined);
  assert.equal(classify("Counting Snowflakes", 900), undefined);
  assert.equal(classify("Jingle Bells", 25), undefined);
  for (const duration of [0, -1, NaN, Infinity, 181]) {
    assert.equal(classify("Bongo Silent Night", duration), undefined);
  }
});

const kit = process.env.AFTERGLOW_TEST_KIT;
test("identifies all 20 original upload sheets by title and runtime", { skip: !kit }, () => {
  const sheets = readdirSync(kit!, { recursive: true, encoding: "utf8" })
    .filter((path) => /(?:^|[/\\])Upload-copy[/\\]\d{2}-.*\.txt$/.test(path));
  assert.equal(sheets.length, 20);
  for (const sheet of sheets) {
    const [header, file, , , , title] = readFileSync(join(kit!, sheet), "utf8").split(/\r?\n/);
    const [, duration, unit] = /(\d+(?:\.\d+)?)(:00| s)$/.exec(header!)!;
    const seconds = Number(duration) * (unit === ":00" ? 60 : 1);
    assert.equal(classify(title!, seconds)?.file, file, sheet);
  }
});
