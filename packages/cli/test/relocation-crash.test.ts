import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const exec = promisify(execFile);
const cli = resolve("packages/cli/dist/main.js");

it("迁移中的进程被强制结束后，下次打开退回原位置；它还活着时别的进程不接手", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-relocation-crash-"));
  const home = join(root, "home");
  const ws = join(root, "synthetic-home");
  const cloud = join(root, "synthetic-cloud");
  mkdirSync(home);
  mkdirSync(cloud);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    TZ: "UTC",
    KAITU_LOCAL_STATE_DIR: join(root, "state"),
  };
  // Without KAITU_DIR the CLI opens the remembered workspace, which recovers an interrupted move.
  env.KAITU_DIR = undefined;
  const kaitu = (args: string[]) => exec(process.execPath, [cli, ...args], { env });
  // Stop the mover right after the workspace folder lands in the cloud folder.
  const hold = join(root, "hold.mjs");
  writeFileSync(
    hold,
    `
      import fs from "node:fs";
      import { basename } from "node:path";
      import { syncBuiltinESMExports } from "node:module";
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (basename(String(to)) !== "kaitu-ai-memory") return;
        fs.writeSync(2, "held\\n");
        for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
      };
      syncBuiltinESMExports();
    `,
  );
  try {
    await kaitu(["init", ws, "--json-out"]);
    const mover = spawn(
      process.execPath,
      ["--import", pathToFileURL(hold).href, cli, "sync", "enable", "drive", "--dir", cloud, "--json-out"],
      { env: { ...env, KAITU_DIR: ws } },
    );
    const closed = once(mover, "close");
    let stderr = "";
    try {
      await new Promise<void>((resolve, reject) => {
        mover.stderr.on("data", (chunk) => {
          stderr += chunk;
          if (stderr.includes("held")) resolve();
        });
        mover.on("close", () => reject(new Error(stderr || "The move finished before the hold")));
      });
      expect(existsSync(join(cloud, "kaitu-ai-memory", "me"))).toBe(true);
      await expect(kaitu(["status", "--json-out"])).rejects.toMatchObject({
        stderr: expect.stringContaining("资料迁移正在进行"),
      });
      expect(existsSync(join(cloud, "kaitu-ai-memory", "me"))).toBe(true);
    } finally {
      mover.kill("SIGKILL");
      await closed;
    }

    await kaitu(["status", "--json-out"]);
    expect(existsSync(join(ws, ".kaitu", "config.json"))).toBe(true);
    expect(existsSync(join(ws, "me", "profile.md"))).toBe(true);
    expect(existsSync(join(cloud, "kaitu-ai-memory", "me"))).toBe(false);
    expect(existsSync(join(root, "state", "relocation"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
