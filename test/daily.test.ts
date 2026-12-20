import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { daily } from "../src/daily.ts";

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "afterglow-daily-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "Library"), { mode: 0o700 });
  const agents = join(home, "Library", "LaunchAgents");
  const file = join(agents, "com.afterglowstudios.insights.plist");
  const calls: string[][] = [];
  let loaded = false;
  const env = {
    home, uid: statSync(home).uid, node: "/local/a & b/node", main: "/project <x>/src/main.ts",
    ctl(...args: string[]) {
      calls.push(args);
      if (args[0] === "print") return loaded ? 0 : 113;
      assert.ok(args[0] === "bootstrap" || args[0] === "bootout");
      assert.deepEqual(args.slice(1), [`gui/${env.uid}`, file]);
      assert.ok(existsSync(file));
      loaded = args[0] === "bootstrap";
      return 0;
    },
  };
  return { env, agents, file, calls };
}

test("daily installs a local 08:00 agent, escapes paths, and is idempotent", async (t) => {
  const { env, agents, file, calls } = setup(t);
  assert.match(await daily("status", env), /not installed/);
  assert.ok(!existsSync(agents));
  await daily("install", env);
  const plist = readFileSync(file, "utf8");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(plist.includes("<string>/local/a &amp; b/node</string>"));
  assert.ok(plist.includes("<string>/project &lt;x&gt;/src/main.ts</string>"));
  assert.ok(plist.includes("<string>insights</string><string>--quiet</string>"));
  assert.ok(plist.includes("<key>Hour</key><integer>8</integer><key>Minute</key><integer>0</integer>"));
  assert.match(await daily("install", env), /08:00/);
  assert.match(await daily("status", env), /08:00/);
  env.node = "/new/node";
  await assert.rejects(daily("install", env), /reinstall/);
  await daily("remove", env);
  await daily("remove", env);
  assert.ok(!existsSync(file));
  assert.deepEqual(calls.filter(([op]) => op !== "print").map(([op]) => op), ["bootstrap", "bootout"]);
});

test("daily rejects symlinks and unrelated files without invoking launchctl", { skip: process.platform === "win32" }, async (t) => {
  const { env, agents, file, calls } = setup(t);
  symlinkSync(env.home, agents);
  await assert.rejects(daily("install", env), /directories/);
  rmSync(agents);
  mkdirSync(agents, { mode: 0o700 });
  symlinkSync("missing", file);
  await assert.rejects(daily("remove", env), /Unsafe/);
  rmSync(file);
  writeFileSync(file, "unrelated", { mode: 0o600 });
  await assert.rejects(daily("remove", env), /Unrecognized/);
  await assert.rejects(daily("install", env), /Unrecognized/);
  assert.equal(readFileSync(file, "utf8"), "unrelated");
  assert.deepEqual(calls, []);
});

test("daily detects label collisions and handles load/unload failures safely", async (t) => {
  const { env, file } = setup(t);
  await assert.rejects(daily("install", { ...env, ctl: () => 0 }), /already exists/);
  await assert.rejects(daily("install", { ...env, ctl: () => 1 }), /Cannot check/);
  await assert.rejects(daily("install", { ...env, ctl: (op) => op === "print" ? 113 : 1 }), /Could not load/);
  assert.ok(!existsSync(file));
  await daily("install", env);
  await assert.rejects(daily("remove", { ...env, ctl: (op) => op === "print" ? 0 : 1 }), /Cannot unload/);
  assert.ok(existsSync(file));
});
