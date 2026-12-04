import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { history, initWorkspace } from "@kaitu/core";
import { expect, it } from "vitest";

const exec = promisify(execFile);

function recordArgs(root: string, month: string) {
  return [
    "packages/cli/dist/main.js",
    "record",
    "add",
    "workout",
    "--dir",
    root,
    "--json-out",
    "--json",
    JSON.stringify({
      exercise: "合成训练",
      sets: 3,
      reps: 12,
      weight_kg: 60,
      session_id: month,
      ts: `${month}-10T12:00:00Z`,
    }),
  ];
}

async function record(root: string, month: string): Promise<{ file: string; version: string }> {
  const { stdout } = await exec(process.execPath, recordArgs(root, month));
  return JSON.parse(stdout);
}

async function changedFiles(root: string, version: string): Promise<string[]> {
  const { stdout } = await exec("git", [
    "--git-dir",
    join(root, ".kaitu", "history.git"),
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "-r",
    version,
  ]);
  return stdout
    .trim()
    .split(/\r?\n/)
    .filter((name) => name !== "OVERVIEW.md");
}

it("并发命令行回执都能从 HEAD 到达，版本只包含该命令的训练文件", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-concurrent-"));
  try {
    const ws = await initWorkspace(root, { timeZone: "UTC" });
    const receipts = await Promise.all([
      record(root, "2024-01"),
      record(root, "2024-02"),
      record(root, "2024-03"),
      record(root, "2024-04"),
    ]);
    const versions = (await history(ws)).map(({ oid }) => oid);
    for (const { version, file } of receipts) {
      expect(versions).toContain(version);
      expect(await changedFiles(root, version)).toEqual([file]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("暂存写到一半的 CLI 被强制结束后，下一次正常保存能接管", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-owner-exit-"));
  try {
    const ws = await initWorkspace(root, { timeZone: "UTC" });
    const preload = `
      import fs from "node:fs";
      import { basename } from "node:path";
      const rename = fs.promises.rename;
      fs.promises.rename = async (from, to) => {
        if (basename(to) !== "index") return rename(from, to);
        console.log("index-ready");
        await new Promise(() => setInterval(() => {}, 1000));
      };
    `;
    const child = spawn(process.execPath, [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      ...recordArgs(root, "2024-01"),
    ]);
    const lines = createInterface({ input: child.stdout });
    const closed = once(child, "close");
    const timer = new AbortController();
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    try {
      const stage = await Promise.race([
        once(lines, "line").then(([line]) => line),
        closed.then(() => {
          throw new Error(stderr || "CLI exited before staging");
        }),
        wait(7_000, undefined, { signal: timer.signal }).then(() => {
          throw new Error(stderr || "CLI did not reach the index write");
        }),
      ]);
      expect(stage).toBe("index-ready");
    } finally {
      timer.abort();
      lines.close();
      child.kill("SIGKILL");
      await closed;
    }
    const receipts = await Promise.all([record(root, "2024-02"), record(root, "2024-03")]);
    const versions = (await history(ws)).map(({ oid }) => oid);
    expect(new Set(receipts.map(({ version }) => version)).size).toBe(2);
    for (const { version } of receipts) expect(versions).toContain(version);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("另一个进程反复盘点状态时，并发保存的路径都留在版本和索引里", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-scan-"));
  try {
    const ws = await initWorkspace(root, { timeZone: "UTC" });
    const core = pathToFileURL(resolve("packages/core/dist/index.js")).href;
    // Same content with a new mtime: a scan that refreshed Git's stat cache would rewrite the index.
    const scanner = `
      import { utimesSync } from "node:fs";
      const { Workspace, pendingWorkspaceFiles } = await import(${JSON.stringify(core)});
      const ws = new Workspace(${JSON.stringify(root)}, { skipInitialOverview: true });
      let done = false;
      process.stdin.on("end", () => { done = true; }).resume();
      let scans = 0;
      while (!done) {
        const now = new Date();
        utimesSync(ws.resolve("me/rules.md"), now, now);
        await pendingWorkspaceFiles(ws);
        if (!scans++) console.log("scanning");
      }
      console.log(scans);
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", scanner]);
    const lines = createInterface({ input: child.stdout });
    const closed = once(child, "close");
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const output: string[] = [];
    lines.on("line", (line) => output.push(line));
    try {
      await Promise.race([
        once(lines, "line"),
        closed.then(() => {
          throw new Error(stderr || "Scanner exited before scanning");
        }),
      ]);
      const receipts = await Promise.all(
        ["2024-01", "2024-02", "2024-03", "2024-04"].map((month) => record(root, month)),
      );
      child.stdin.end();
      const [code] = await closed;
      expect(code, stderr).toBe(0);
      expect(Number(output.at(-1))).toBeGreaterThan(1);
      const versions = (await history(ws)).map(({ oid }) => oid);
      const { stdout: index } = await exec("git", [
        "--git-dir",
        join(root, ".kaitu", "history.git"),
        "ls-files",
      ]);
      for (const { version, file } of receipts) {
        expect(versions).toContain(version);
        expect(await changedFiles(root, version)).toEqual([file]);
        expect(index.split(/\r?\n/)).toContain(file);
      }
    } finally {
      lines.close();
      child.kill("SIGKILL");
      await closed;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
