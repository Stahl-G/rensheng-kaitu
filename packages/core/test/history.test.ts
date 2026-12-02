import fs, { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import git from "isomorphic-git";
import { describe, expect, it, vi } from "vitest";
import { pendingWorkspaceFiles, withSnapshotWrites } from "../src/history.js";
import {
  Workspace,
  addRecord,
  deferSnapshots,
  doctor,
  history,
  historyDirectory,
  inboxNoteDone,
  invalidateHistoryFile,
  isTracked,
  readRecords,
  restore,
  snapshot,
  snapshotNow,
} from "../src/index.js";
import { clonedWorkspace, freshWorkspace, tmp, workout } from "./helpers.js";

it("另一台电脑打开同步资料时，没有本机版本库也能读取并建立首个版本", async () => {
  const original = await clonedWorkspace();
  original.writeText("me/profile.md", "# 合成跨设备档案\n");
  const root = join(tmp(), "GoogleDrive-test", "我的云端硬盘", "kaitu");
  cpSync(original.root, root, {
    recursive: true,
    filter: (path) => {
      const file = relative(original.root, path).replaceAll("\\", "/");
      return !file.startsWith(".kaitu/") || file === ".kaitu/config.json";
    },
  });
  const opened = new Workspace(root);
  expect(await history(opened)).toEqual([]);
  expect(await pendingWorkspaceFiles(opened)).toContain("me/profile.md");
  await snapshot(opened, "这台电脑的首个版本");
  expect(await history(opened)).toHaveLength(1);
  expect(opened.readText("me/profile.md")).toBe("# 合成跨设备档案\n");
  expect((await history(original))[0]?.message).toBe("初始化开图工作区");
});

it("盘点时被改名走的临时文件不会中断存版本", async () => {
  const ws = await clonedWorkspace();
  const temp = join(ws.root, ".kaitu", "organizer.json.4b018d32.tmp");
  writeFileSync(temp, "{}");
  writeFileSync(join(ws.root, "notes-from-elsewhere.md"), "synthetic note\n");
  const readdir = fs.promises.readdir;
  // 原子写入在列目录之后、lstat 之前把临时文件改名走。
  const spy = vi.spyOn(fs.promises, "readdir").mockImplementation((async (
    ...args: Parameters<typeof readdir>
  ) => {
    const names = await readdir(...args);
    if ((names as string[]).includes("organizer.json.4b018d32.tmp")) fs.rmSync(temp, { force: true });
    return names;
  }) as typeof readdir);
  try {
    expect(await snapshot(ws, "synthetic version")).toEqual(expect.any(String));
    expect(await isTracked(ws, "notes-from-elsewhere.md")).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

it("后台版本保留同长度改写、追加记录、删除与收件箱归档，恢复可读回", async () => {
  const ws = await freshWorkspace();
  const file = "me/synthetic.md";
  const note = "inbox/notes/2026-10-24/synthetic.note.md";
  ws.writeText(file, "before\n");
  ws.writeText("me/synthetic-delete.txt", "合成删除前\n");
  ws.writeText(note, "合成待归档原文\n");
  const before = await snapshotNow(ws, "改动前");
  deferSnapshots(ws, () => {});
  ws.writeText(file, "after!\n");
  addRecord(ws, "workout", workout);
  const moved = await inboxNoteDone(ws, note);
  ws.writeText(file, "final!\n");
  fs.rmSync(ws.resolve("me/synthetic-delete.txt"));
  invalidateHistoryFile(ws, "me/synthetic-delete.txt");
  await snapshotNow(ws, "后台保存", undefined, { changedOnly: true });
  const head = (await history(ws))[0]?.oid as string;
  const { blob } = await git.readBlob({
    fs,
    dir: ws.root,
    gitdir: historyDirectory(ws),
    oid: head,
    filepath: file,
  });
  expect(Buffer.from(blob).toString()).toBe("final!\n");
  expect(await isTracked(ws, note)).toBe(false);
  expect(await isTracked(ws, moved.path)).toBe(true);
  expect(await isTracked(ws, "me/synthetic-delete.txt")).toBe(false);
  expect(readRecords(ws, "workout")).toHaveLength(1);
  await restore(ws, before as string);
  expect(ws.readText(note)).toContain("合成待归档原文");
  expect(ws.readText(file)).toBe("before\n");
  expect(readRecords(ws, "workout")).toEqual([]);
});

it("无文件名的事件仍将同秒等长的外部改写存入版本", async () => {
  const ws = await clonedWorkspace();
  const file = "me/same-stat.txt";
  const path = ws.resolve(file);
  writeFileSync(path, "open\n");
  await snapshotNow(ws, "初始版本");

  const lstat = fs.promises.lstat;
  for (const [event, text] of [
    ["工作区", "done\n"],
    [".", "next\n"],
  ]) {
    // 让盘点看到刚存入索引的时间，确定性地模拟低精度文件系统时钟。
    const { mtimeMs, ctimeMs } = fs.lstatSync(path);
    writeFileSync(path, text);
    const stat = vi.spyOn(fs.promises, "lstat").mockImplementation(async (...args) => {
      const value = await lstat(...args);
      if (resolve(String(args[0])) === path) Object.assign(value, { mtimeMs, ctimeMs });
      return value;
    });
    try {
      invalidateHistoryFile(ws, event);
      const oid = await snapshotNow(ws, (files) => (files.includes(file) ? "外部改写" : null), undefined, {
        changedOnly: true,
      });
      expect(oid).not.toBeNull();
      const { blob } = await git.readBlob({
        fs,
        dir: ws.root,
        gitdir: historyDirectory(ws),
        oid: oid as string,
        filepath: file,
      });
      expect(Buffer.from(blob).toString()).toBe(text);
    } finally {
      stat.mockRestore();
    }
  }
});

it("后台保存的未知事件和 ignore 变化仍盘点未报告的文件，敏感索引项仍移出", async () => {
  const ws = await freshWorkspace();
  const ignored = "me/synthetic-ignore.txt";
  ws.writeText(".gitignore", `${ws.readText(".gitignore")}\n${ignored}\n`);
  ws.writeText(ignored, "合成内容\n");
  await snapshotNow(ws, "忽略文件");
  expect(await isTracked(ws, ignored)).toBe(false);
  ws.writeText(".gitignore", ws.readText(".gitignore").replace(`${ignored}\n`, ""));
  await snapshotNow(ws, "更新忽略规则", undefined, { changedOnly: true });
  expect(await isTracked(ws, ignored)).toBe(true);
  writeFileSync(ws.resolve("me/unreported.txt"), "合成外部改动\n");
  invalidateHistoryFile(ws, "工作区");
  await snapshotNow(ws, "未知事件", undefined, { changedOnly: true });
  expect(await isTracked(ws, "me/unreported.txt")).toBe(true);
  await git.add({
    fs,
    dir: ws.root,
    gitdir: historyDirectory(ws),
    filepath: ".kaitu/secrets.json",
    force: true,
  });
  writeFileSync(ws.resolve("me/staged.txt"), "合成已暂存内容\n");
  await git.add({ fs, dir: ws.root, gitdir: historyDirectory(ws), filepath: "me/staged.txt" });
  ws.writeText("me/synthetic.md", "普通改动\n");
  const commit = vi.spyOn(git, "commit").mockRejectedValueOnce(new Error("synthetic commit failure"));
  try {
    await expect(snapshotNow(ws, "失败的后台保存", undefined, { changedOnly: true })).rejects.toThrow(
      "synthetic commit failure",
    );
  } finally {
    commit.mockRestore();
  }
  await snapshotNow(ws, "清理敏感索引", undefined, { changedOnly: true });
  expect(await isTracked(ws, ".kaitu/secrets.json")).toBe(false);
  expect(await isTracked(ws, "me/staged.txt")).toBe(true);
});

it("暂不提交的外部原文在下一次显式后台保存时一并进入版本", async () => {
  const ws = await freshWorkspace();
  const external = "inbox/notes/2026-10-24/external.note.md";
  const own = "inbox/notes/2026-10-24/own.note.md";
  ws.writeText(external, "合成外部原文\n");
  expect(await snapshotNow(ws, () => null, undefined, { changedOnly: true })).toBeNull();
  expect(await isTracked(ws, external)).toBe(false);
  ws.writeText(own, "合成用户原文\n");
  ws.writeText("inbox/notes/2026-10-24/ignored.tmp", "合成临时文件\n");
  invalidateHistoryFile(ws, "inbox/notes/2026-10-24");
  await snapshotNow(ws, "保存原文", undefined, { changedOnly: true });
  expect(await isTracked(ws, external)).toBe(true);
  expect(await isTracked(ws, own)).toBe(true);
  expect(await isTracked(ws, "inbox/notes/2026-10-24/ignored.tmp")).toBe(false);
});

describe("版本历史", () => {
  it("每次写入可回看，按路径过滤", async () => {
    const ws = await clonedWorkspace();
    addRecord(ws, "workout", workout);
    await snapshot(ws, "记录训练");
    ws.writeText("me/profile.md", "# 档案\n\n新内容\n");
    await snapshot(ws, "改档案");
    expect(await snapshot(ws, "无改动")).toBeNull();

    expect((await history(ws)).map((v) => v.message)).toEqual(["改档案", "记录训练", "初始化开图工作区"]);
    expect((await history(ws, { path: "me/profile.md" })).map((v) => v.message)).toEqual([
      "改档案",
      "初始化开图工作区",
    ]);
  });

  it("恢复整个工作区，并且恢复本身可以撤销", async () => {
    const ws = await clonedWorkspace();
    const [init] = await history(ws);
    addRecord(ws, "workout", workout);
    await snapshot(ws, "记录训练");

    await restore(ws, init?.short as string);
    expect(readRecords(ws, "workout")).toEqual([]);
    expect(ws.exists("health/data/workouts/2026-10.jsonl")).toBe(false);

    const versions = await history(ws);
    expect(versions[0]?.message).toMatch(/^恢复到版本/);
    const beforeRestore = versions.find((v) => v.message === "记录训练");
    await restore(ws, beforeRestore?.oid as string);
    expect(readRecords(ws, "workout")).toHaveLength(1);
  });

  it("只恢复一个路径时其他文件不变", async () => {
    const ws = await clonedWorkspace();
    const [init] = await history(ws);
    ws.writeText("me/profile.md", "改过的档案\n");
    addRecord(ws, "workout", workout);
    await snapshot(ws, "两处改动");

    await restore(ws, init?.oid as string, { path: "me" });
    expect(ws.readText("me/profile.md")).toMatch(/^# 档案/);
    expect(readRecords(ws, "workout")).toHaveLength(1);
  });

  it("路径恢复期间同目录之外发生的外部改写也进入恢复版本", async () => {
    const ws = await clonedWorkspace();
    const target = "me/restore-target.md";
    const other = "handoffs/external-change.md";
    ws.writeText(target, "old bytes");
    ws.writeText(other, "original bytes");
    const before = await snapshot(ws, "initial");
    ws.writeText(target, "new bytes");
    await snapshot(ws, "changed");
    const write = ws.writeText.bind(ws);
    const external = vi.spyOn(ws, "writeText").mockImplementation((path, data, options) => {
      write(path, data, options);
      if (path === target) writeFileSync(ws.resolve(other), "changed outside the app");
    });
    try {
      const result = await restore(ws, before as string, { path: target });
      expect(result.changed).toBe(1);
      expect(ws.readText(target)).toBe("old bytes");
      const { blob } = await git.readBlob({
        fs,
        dir: ws.root,
        gitdir: historyDirectory(ws),
        oid: result.oid as string,
        filepath: other,
      });
      expect(Buffer.from(blob).toString()).toBe("changed outside the app");
    } finally {
      external.mockRestore();
    }
  });

  it("恢复二进制文件不损坏", async () => {
    const ws = await clonedWorkspace();
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0xfe, 0x80]);
    ws.writeText("health/files/report.pdf", bytes);
    await snapshot(ws, "体检原件");
    const [v] = await history(ws);
    ws.writeText("health/files/report.pdf", "坏了");
    await snapshot(ws, "覆盖");
    await restore(ws, v?.oid as string, { path: "health/files/report.pdf" });
    expect(Buffer.compare(readFileSync(join(ws.root, "health/files/report.pdf")), bytes)).toBe(0);
  });

  it("密钥、索引、缓存不进版本历史，即使 .gitignore 被删", async () => {
    const ws = await clonedWorkspace();
    ws.writeJson(".kaitu/secrets.json", { oura: "secret-token" }, { internal: true, mode: 0o600 });
    ws.writeText(".kaitu/index.sqlite", "db", { internal: true });
    ws.writeText(".kaitu/cache/feed.json", "{}", { internal: true });
    writeFileSync(join(ws.root, ".gitignore"), "");
    await snapshot(ws, "尝试");
    for (const p of [".kaitu/secrets.json", ".kaitu/index.sqlite", ".kaitu/cache/feed.json"]) {
      expect(await isTracked(ws, p), p).toBe(false);
    }
    expect(await isTracked(ws, ".kaitu/config.json")).toBe(true);
  });

  it("恢复不会动密钥文件", async () => {
    const ws = await clonedWorkspace();
    const [init] = await history(ws);
    ws.writeJson(".kaitu/secrets.json", { oura: "t" }, { internal: true, mode: 0o600 });
    await restore(ws, init?.oid as string);
    expect(ws.readJson(".kaitu/secrets.json")).toEqual({ oura: "t" });
  });
});

it("旧版本库打开即迁移，历史不丢且可恢复，版本库不跟踪自身", async () => {
  const ws = await clonedWorkspace();
  const [initial] = await history(ws);
  ws.writeText("me/profile.md", "迁移前修改\n");
  await snapshot(ws, "迁移前");
  const before = await history(ws);
  writeFileSync(join(ws.root, ".gitignore"), ".kaitu/secrets.json\n.kaitu/index.sqlite\n.kaitu/cache/\n");
  renameSync(join(ws.root, ".kaitu/history.git"), join(ws.root, ".git"));
  const opened = new Workspace(ws.root);
  expect(existsSync(join(ws.root, ".git"))).toBe(false);
  expect(await history(opened)).toEqual(before);
  expect((await doctor(opened)).every((check) => check.ok)).toBe(true);
  await restore(opened, initial?.oid as string);
  expect(opened.readText("me/profile.md")).toMatch(/^# 档案/);
  expect(await isTracked(opened, ".kaitu/history.git/HEAD")).toBe(false);
});

it("新进程只提交这次写入的文件，别处的工作树和暂存区改动可另存", async () => {
  const original = await clonedWorkspace();
  const ws = new Workspace(original.root);
  const external = "me/external-synthetic.md";
  const staged = "me/staged-synthetic.md";
  const owned = "me/owned-synthetic.md";
  const initial = (await history(ws))[0]?.oid as string;
  writeFileSync(ws.resolve(external), "别处编辑\n");
  writeFileSync(ws.resolve(staged), "别处暂存\n");
  const repo = { fs, dir: ws.root, gitdir: historyDirectory(ws) };
  await git.add({ ...repo, filepath: staged });
  const oid = await withSnapshotWrites(ws, async () => {
    ws.writeText(owned, "本次写入\n");
    return snapshot(ws, "本次写入");
  });
  const files = await git.listFiles({ ...repo, ref: oid as string });
  expect(files).toContain(owned);
  expect(files).not.toContain(staged);
  expect(files).not.toContain(external);
  expect(ws.readText(external)).toBe("别处编辑\n");
  expect(await git.listFiles(repo)).toContain(staged);
  const next = await snapshot(new Workspace(ws.root), "另存外部编辑");
  expect(await git.listFiles({ ...repo, ref: next as string })).toEqual(
    expect.arrayContaining([staged, external]),
  );
  await restore(ws, initial, { path: owned });
  expect(ws.exists(owned)).toBe(false);
  expect(ws.readText(external)).toBe("别处编辑\n");
});

it("从上一页末尾继续读取历史，新版本不会挤入旧页", async () => {
  const ws = await clonedWorkspace();
  for (const value of ["a", "b", "c"]) {
    ws.writeText("me/cursor.md", value);
    await snapshot(ws, value);
  }
  const page = await history(ws, { path: "me/cursor.md", limit: 2 });
  expect(page.map((item) => item.message)).toEqual(["c", "b"]);
  ws.writeText("me/cursor.md", "d");
  await snapshot(ws, "d");
  const older = await history(ws, { path: "me/cursor.md", before: page[1]?.oid, limit: 2 });
  expect(older.map((item) => item.message)).toEqual(["a"]);
  expect(await history(ws, { path: "me/cursor.md", before: older[0]?.oid, limit: 2 })).toEqual([]);
});
