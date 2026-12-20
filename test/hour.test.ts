import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { preflightHour, renderHour } from "../src/hour.ts";

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-hour-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("requires local MP4s for the playlist, destination and live sample", async () => {
  await assert.rejects(renderHour([], "output.mp4"), /at least one/);
  for (const name of ["https://example.org/a.mp4", "pipe:1.mp4", "a.mp4\n", "source.m3u8"]) {
    await assert.rejects(renderHour([name], "output.mp4"), /local MP4/);
    await assert.rejects(renderHour(["source.mp4"], name), /local MP4/);
    await assert.rejects(preflightHour(name), /local MP4/);
  }
});

test("leaves an existing master untouched even if it is the input", async (t) => {
  const root = scratch(t);
  const output = join(root, "mix.mp4");
  writeFileSync(output, "original");
  await assert.rejects(renderHour([output], output), /overwrite/);
  assert.equal(readFileSync(output, "utf8"), "original");
  assert.deepEqual(readdirSync(root), ["mix.mp4"]);
});

test("refuses linked media and cleans up the work directory", async (t) => {
  const root = scratch(t);
  const input = join(root, "linked.mp4");
  symlinkSync(join(root, "absent"), input);
  await assert.rejects(renderHour([input], join(root, "test.mp4")), /regular MP4/);
  await assert.rejects(preflightHour(input), /regular MP4/);
  assert.deepEqual(readdirSync(root), ["linked.mp4"]);
});

// The optional end-to-end test writes a temporary 60-minute master (about 400 MiB).
const original = process.env.AFTERGLOW_TEST_HOUR;
test("repeat a 25-minute session, trim, verify both streams and exercise the offline encoder", {
  skip: !original,
}, async (t) => {
  const dir = scratch(t);
  const output = join(dir, "Pip's hour.mp4");
  const { chapters, seconds } = await renderHour([original!], output);
  assert.deepEqual(chapters.map(c => c.startSeconds), [0, 1500, 3000]);
  assert.equal(seconds, 3600);
  assert.equal(statSync(output).mode & 0o777, 0o600);
  assert.equal((await preflightHour(output)).sampleSeconds, 4);
  assert.deepEqual(readdirSync(dir), ["Pip's hour.mp4"]);
});
