import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const label = "com.afterglowstudios.insights";
const prefix = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Managed by Afterglow daily v1 -->
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
`;
const suffix = `    <string>insights</string><string>--quiet</string>
  </array>
  <key>StartCalendarInterval</key><dict>
    <key>Hour</key><integer>8</integer><key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
</dict></plist>
`;

function argument(path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\ufffe\uffff]/u.test(path)) throw new Error("Invalid launch agent path.");
  const xml = path.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `    <string>${xml}</string>\n`;
}

function mac() {
  if (process.platform !== "darwin" || !process.getuid) throw new Error("Daily scheduling requires macOS.");
  return {
    home: homedir(), uid: process.getuid(), node: process.execPath, main: join(import.meta.dirname, "main.ts"),
    ctl(...args: string[]) {
      const result = spawnSync("/bin/launchctl", args, { stdio: "ignore", timeout: 15_000 });
      if (result.status === null) throw new Error("Could not run launchctl. Check daily status.");
      return result.status;
    },
  };
}

export async function daily(action: "install" | "remove" | "status", env = mac()): Promise<string> {
  const { home, uid, node, main, ctl } = env;
  const library = join(home, "Library");
  const agents = join(library, "LaunchAgents");
  const file = join(agents, label + ".plist");
  const domain = `gui/${uid}`;
  const plist = prefix + argument(node) + argument(main) + suffix;
  const absent = "Daily insights are not installed.";
  const active = "Daily insights scheduled for 08:00 local time while signed in.";
  for (const dir of [home, library, agents]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat && dir === agents) {
      if (action !== "install") return absent;
      mkdirSync(dir, { mode: 0o700 });
    } else if (!stat?.isDirectory() || stat.uid !== uid || stat.mode & 0o022) {
      throw new Error("Expected real, user-owned directories for the launch agent.");
    }
  }

  const stat = lstatSync(file, { throwIfNoEntry: false });
  let current: string | undefined;
  if (stat) {
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== uid || stat.mode & 0o022 || stat.size > 65536)
      throw new Error("Unsafe launch agent file.");
    current = readFileSync(file, "utf8");
    // Allow removal after a Node upgrade or repository move, but only for our own generated agent.
    const paths = current.slice(prefix.length, -suffix.length);
    if (!current.startsWith(prefix) || !current.endsWith(suffix) || !/^(    <string>\/[^<>\n]+<\/string>\n){2}$/.test(paths))
      throw new Error("Unrecognized launch agent. Leaving it untouched.");
  }
  const state = ctl("print", domain + "/" + label);
  if (state !== 0 && state !== 113) throw new Error("Cannot check launch agent. Sign in to the Mac and retry.");
  const loaded = state === 0;
  if (!current && loaded) throw new Error("A service with this label already exists. Leaving it untouched.");
  if (action === "remove") {
    if (!current) return absent;
    if (loaded && ctl("bootout", domain, file) !== 0) throw new Error("Cannot unload daily insights. Try again.");
    unlinkSync(file);
    return "Daily insights removed.";
  }
  if (action === "status" && !current) return absent;
  if (current && current !== plist) throw new Error("Node or Afterglow moved. Remove and reinstall daily insights.");
  if (loaded) return active;
  if (action === "status") return "Daily insights installed but not loaded. Run daily install again.";
  if (!current) writeFileSync(file, plist, { flag: "wx", mode: 0o600 });
  if (ctl("bootstrap", domain, file) !== 0) {
    if (!current) unlinkSync(file);
    throw new Error("Could not load daily insights. Check macOS Login Items and retry.");
  }
  return active;
}
