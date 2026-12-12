import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  DeferredSnapshot,
  addRecord,
  history,
  initWorkspace,
  localStateRoot,
  queueRecordVersion,
  snapshot,
} from "@kaitu/core";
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

type Receipt = { file: string; record: { id: string }; version: null; message: string };

async function record(root: string, month: string, env = process.env): Promise<Receipt> {
  const { stdout } = await exec(process.execPath, recordArgs(root, month), { env });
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

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

function pending(root: string): string[] {
  const directory = join(root, ".kaitu/pending-versions");
  return existsSync(directory)
    ? readdirSync(directory).filter((file) => /^\d{16}-[a-f0-9-]+\.json$/.test(file))
    : [];
}

async function savedVersions(ws: Awaited<ReturnType<typeof initWorkspace>>, receipts: Receipt[]) {
  await expect.poll(() => pending(ws.root), { timeout: 7_000 }).toEqual([]);
  const versions = (await history(ws)).filter(({ message }) => message.includes("记录了 1 条训练"));
  expect(versions).toHaveLength(receipts.length);
  for (const { file, record, version, message } of receipts) {
    expect(version).toBeNull();
    expect(message).toBe("已保存，正在存版本。");
    const tracked = await Promise.all(
      versions.map(async ({ oid }) => {
        if (!(await changedFiles(ws.root, oid)).includes(file)) return false;
        const { stdout } = await exec("git", [
          "--git-dir",
          join(ws.root, ".kaitu/history.git"),
          "show",
          `${oid}:${file}`,
        ]);
        return stdout.includes(record.id);
      }),
    );
    expect(tracked).toContain(true);
  }
  return versions;
}

it("并发回执先返回，各版本只收当前训练文件", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-concurrent-"));
  try {
    const ws = await initWorkspace(root, { timeZone: "UTC" });
    const receipts = await Promise.all([
      record(root, "2024-01"),
      record(root, "2024-02"),
      record(root, "2024-03"),
      record(root, "2024-04"),
    ]);
    const versions = await savedVersions(ws, receipts);
    const files = await Promise.all(versions.map(({ oid }) => changedFiles(root, oid)));
    expect(files.flat().sort()).toEqual(receipts.map(({ file }) => file).sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("后台存版本在替换索引前被结束，下一条待办命令补存已回执的记录", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "kaitu-history-owner-exit-"));
  const root = join(fixture, "workspace");
  const marker = join(fixture, "worker-pid");
  let pid: number | undefined;
  try {
    const ws = await initWorkspace(root, { timeZone: "UTC" });
    const preload = join(fixture, "hold-index.mjs");
    writeFileSync(
      preload,
      `
      import fs from "node:fs";
      import { basename } from "node:path";
      if (process.argv[2] === "internal-record-versions") {
        const rename = fs.promises.rename;
        fs.promises.rename = async (from, to) => {
          if (basename(to) !== "index") return rename(from, to);
          fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));
          await new Promise(() => setInterval(() => {}, 1000));
        };
      }
    `,
    );
    const receipt = await record(root, "2024-01", {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`]
        .filter(Boolean)
        .join(" "),
    });
    expect(receipt.version).toBeNull();
    await expect.poll(() => existsSync(marker), { timeout: 7_000 }).toBe(true);
    pid = Number(readFileSync(marker, "utf8"));
    expect(pending(root)).toHaveLength(1);
    process.kill(pid, "SIGKILL");
    await expect.poll(() => processExists(pid as number), { timeout: 7_000 }).toBe(false);
    pid = undefined;
    await exec(process.execPath, [
      "packages/cli/dist/main.js",
      "task",
      "add",
      "--title",
      "合成待办",
      "--dir",
      root,
    ]);
    await savedVersions(ws, [receipt]);
  } finally {
    if (pid && processExists(pid)) process.kill(pid, "SIGKILL");
    rmSync(fixture, { recursive: true, force: true });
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
      await savedVersions(ws, receipts);
      const { stdout: index } = await exec("git", [
        "--git-dir",
        join(root, ".kaitu", "history.git"),
        "ls-files",
      ]);
      for (const { file } of receipts) expect(index.split(/\r?\n/)).toContain(file);
    } finally {
      lines.close();
      child.kill("SIGKILL");
      await closed;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function queuedWorkouts(root: string) {
  const ws = await initWorkspace(root, { timeZone: "UTC" });
  const entries = [];
  for (const month of ["2024-01", "2024-02"]) {
    const { entry, queued } = await queueRecordVersion(ws, `合成训练 ${month}`, () =>
      addRecord(ws, "workout", {
        exercise: "慢跑",
        modality: "cardio",
        duration_min: 20,
        ts: `${month}-10T12:00:00Z`,
      }),
    );
    expect(queued).toBe(true);
    entries.push(entry);
  }
  const directory = join(root, ".kaitu/pending-versions");
  const first = pending(root).sort()[0];
  if (!first) throw new Error("未登记待存训练");
  return { ws, first: join(directory, first), entries };
}

it("首项没有可版本化的文件时移除该项并继续补存", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-no-files-"));
  try {
    const { ws, first, entries } = await queuedWorkouts(root);
    const discarded = JSON.parse(readFileSync(first, "utf8"));
    writeFileSync(first, JSON.stringify({ ...discarded, file: "USER.md" }));
    await DeferredSnapshot.drainRecordVersions(ws);
    expect(pending(root)).toEqual([]);
    const versions = (await history(ws)).filter((value) => value.message.startsWith("合成训练"));
    expect(versions).toHaveLength(1);
    expect(await changedFiles(root, versions[0]?.oid as string)).toEqual([entries[1]?.file]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("无版本的忽略项不会留在待存目录或挡住下一项", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-no-version-"));
  try {
    const { ws, entries } = await queuedWorkouts(root);
    ws.writeText(".gitignore", `${ws.readText(".gitignore")}\n${entries[0]?.file}\n`);
    await DeferredSnapshot.drainRecordVersions(ws);
    expect(pending(root)).toEqual([]);
    const versions = (await history(ws)).filter((value) => value.message.startsWith("合成训练"));
    expect(versions.map(({ message }) => message.trim())).toEqual(["合成训练 2024-02"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("坏待存文件原样隔离到本机状态，正常记录和后续保存继续", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-history-invalid-job-"));
  const folder = join(localStateRoot(), "pending-versions-quarantine");
  try {
    const { ws, first } = await queuedWorkouts(root);
    const corrupt = Buffer.from("invalid pending version\n");
    writeFileSync(first, corrupt);
    ws.writeText("notes.md", "合成原文\n");
    const version = await snapshot(ws, "保存合成原文");
    expect(version).toBeTruthy();
    expect(pending(root)).toEqual([]);
    expect((await history(ws)).some(({ message }) => message.trim() === "合成训练 2024-02")).toBe(true);
    const archived = readdirSync(folder).find((name) => name.endsWith(basename(first)));
    expect(archived).toBeDefined();
    expect(readFileSync(join(folder, archived as string))).toEqual(corrupt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
