import childProcess from "node:child_process";
import fs from "node:fs";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import git from "isomorphic-git";
import { expect, it, vi } from "vitest";
import {
  Workspace,
  addRecord,
  addTask,
  createProject,
  defaultRoot,
  deferSnapshots,
  disableSync,
  doctor,
  enableDrive,
  enableSync,
  history,
  historyDirectory,
  initWorkspace,
  invalidateHistoryFile,
  linkProject,
  mcpToken,
  moveWorkspace,
  pendingWorkspaceFiles,
  processInbox,
  readProject,
  readRecords,
  readStatus,
  refreshOverview,
  restore,
  snapshot,
  stateDirectory,
  syncStatus,
  validateWorkspace,
} from "../src/index.js";
import { setStateBinding, stateBinding } from "../src/state-binding.js";
import { readWorkspaceConfig, requestICloudDownload, syncInventory } from "../src/sync-files.js";
import * as validation from "../src/validate.js";
import { tmp, workout } from "./helpers.js";

it("iCloud 往返保持数据、历史、密钥与项目，自定义目录仍可识别且拒绝跨云迁移", async () => {
  const home = tmp();
  const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.stubEnv("HOME", home);
  vi.stubEnv("KAITU_DIR", "");
  const download = vi.spyOn(childProcess, "spawn").mockImplementation(() => {
    const child = new childProcess.ChildProcess();
    queueMicrotask(() => child.emit("error", new Error("模拟下载服务不可用")));
    return child;
  });
  try {
    const cloud = join(home, "Library/Mobile Documents/com~apple~CloudDocs");
    const ws = await initWorkspace(join(home, "kaitu"));
    const token = mcpToken(ws);
    const added = addRecord(ws, "workout", workout);
    const project = await createProject(ws, { title: "项目", kind: "personal" });
    const taskMarker = "synthetic-icloud-task";
    const task = await addTask(ws, { title: taskMarker, project: project.slug });
    await snapshot(ws, "迁移前");
    const before = await history(ws);
    await expect(enableSync(ws, "icloud")).rejects.toThrow();
    expect(readRecords(ws, "workout")[0]).toEqual(added.record);
    mkdirSync(cloud, { recursive: true });
    const result = await enableSync(ws, "icloud");
    expect(result.mode).toBe("icloud");
    expect(readRecords(ws, "task").find((row) => row.id === task.record.id)?.title).toBe(taskMarker);
    const crafted = join(cloud, `--option space'";\n$(touch injected)`);
    requestICloudDownload(crafted);
    expect(download).toHaveBeenLastCalledWith(
      "/usr/bin/brctl",
      ["download", crafted],
      expect.objectContaining({ shell: false }),
    );
    expect(ws.root).toBe(join(cloud, "kaitu-ai-memory"));
    expect(defaultRoot()).toBe(ws.root);
    expect(readdirSync(join(ws.root, ".kaitu"))).toEqual(["config.json"]);
    expect(historyDirectory(ws).startsWith(ws.root)).toBe(false);
    expect(existsSync(historyDirectory(ws))).toBe(true);
    expect(mcpToken(ws)).toBe(token);
    expect(ws.exists("AGENT-README.md")).toBe(false);
    expect(ws.exists("ORGANIZER.md")).toBe(true);
    expect(ws.exists("OVERVIEW.md")).toBe(true);
    expect((await history(ws)).slice(1)).toEqual(before);
    expect((await doctor(ws)).every((check) => check.ok)).toBe(true);
    expect(validateWorkspace(ws)).toEqual([]);
    await expect(enableDrive(ws, { driveDir: home })).rejects.toThrow();
    await restore(ws, before[0]?.oid as string);
    expect(syncStatus(ws).mode).toBe("icloud");
    const state = stateDirectory(ws.root);
    await disableSync(ws);
    expect(stateDirectory(ws.root)).toBe(join(home, "kaitu/.kaitu"));
    expect(existsSync(state)).toBe(false);
    expect(mcpToken(ws)).toBe(token);
    expect(readProject(ws, project.slug).dir).toBe(`projects/${project.slug}`);
    expect(readRecords(ws, "workout")[0]).toEqual(added.record);
    expect(validateWorkspace(ws)).toEqual([]);
    const custom = join(home, "custom");
    mkdirSync(custom);
    await enableSync(ws, "icloud", { dir: custom, name: "life" });
    expect(syncStatus(new Workspace(ws.root)).mode).toBe("icloud");
    // 设置里选「本机」走同一条关闭同步的路。
    await moveWorkspace(ws, join(home, "local-life"), false, "local");
    expect(syncStatus(ws).mode).toBe("local");
    expect(readRecords(ws, "task").find((row) => row.id === task.record.id)?.title).toBe(taskMarker);
    expect(readRecords(ws, "workout")[0]).toEqual(added.record);
  } finally {
    download.mockRestore();
    Object.defineProperty(process, "platform", platform);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("relocation commits both roots before its receipt even when ordinary UI saves are deferred", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const old = join(home, "old");
    const dest = join(home, "new");
    const ws = await initWorkspace(old);
    const task = await createProject(ws, { title: "Synthetic project", kind: "personal" });
    const queued: string[] = [];
    const stop = deferSnapshots(ws, (message) => queued.push(message));
    try {
      await linkProject(ws, task.slug, { role: "folder", path: join(old, "learning") });
      expect(queued.length).toBeGreaterThan(0);
      const file = `${readProject(ws, task.slug).dir}/STATUS.md`;
      await moveWorkspace(ws, dest, false, "local", queued.join("；"));
      // Read actual immutable objects at HEAD and its parent without draining the UI timer.
      const io = { fs, dir: dest, gitdir: historyDirectory(ws) };
      const oid = await git.resolveRef({ ...io, ref: "HEAD" });
      const after = await git.readCommit({ ...io, oid });
      const parent = after.commit.parent[0];
      expect(parent).toBeTruthy();
      const before = await git.readCommit({ ...io, oid: parent });
      expect(before.commit.message).toContain("迁移资料前保存");
      expect(after.commit.message).toContain("你更换了资料存放位置");
      expect(
        Buffer.from((await git.readBlob({ ...io, oid: parent, filepath: file })).blob).toString(),
      ).toContain(join(old, "learning"));
      expect(Buffer.from((await git.readBlob({ ...io, oid, filepath: file })).blob).toString()).toContain(
        join(dest, "learning"),
      );
      expect(readdirSync(old)).toEqual(["WORKSPACE-MOVED.md"]);
    } finally {
      stop();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("a clean local rename still commits both checkpoints, reusing the original Git tree", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const old = join(home, "old");
    const dest = join(home, "new");
    const ws = await initWorkspace(old);
    const [initial] = await history(ws);
    if (!initial) throw new Error("missing initial checkpoint");
    const prior = initial.oid;
    const result = await moveWorkspace(ws, dest, false, "local");
    const io = { fs, dir: result.path, gitdir: historyDirectory(ws) };
    const oid = await git.resolveRef({ ...io, ref: "HEAD" });
    const { commit: after } = await git.readCommit({ ...io, oid });
    const { commit: before } = await git.readCommit({ ...io, oid: after.parent[0] });
    expect(after.message).toContain("你更换了资料存放位置");
    expect(before.message).toContain("迁移资料前保存");
    expect(before.parent).toEqual([prior]);
    expect(after.tree).toBe(before.tree);
    expect(await snapshot(ws, "ordinary autosave")).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("a same-size outside edit during rename reaches the destination tree while watchers are stopped", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const old = join(home, "old");
    const dest = join(home, "new");
    const ws = await initWorkspace(old);
    ws.writeText("learning/probe.md", "source");
    // The preceding UI save may end with a watcher event without a filename.
    invalidateHistoryFile(ws, "工作区");
    const status = vi.spyOn(git, "statusMatrix");
    // Another process holding the open file can edit it during the hand-off.
    const real = git.commit;
    const writing = vi.spyOn(git, "commit").mockImplementation(async (options) => {
      const result = await real(options);
      if (options.dir === old && options.message.includes("迁移资料前保存"))
        writeFileSync(join(old, "learning/probe.md"), "target");
      return result;
    });
    try {
      await moveWorkspace(ws, dest, false, "local");
      const destination = status.mock.calls.find(([args]) => args.dir === dest)?.[0];
      expect(destination?.filepaths).toContain("learning/probe.md");
      expect(destination?.filepaths).not.toContain("NOW.md");
    } finally {
      status.mockRestore();
      writing.mockRestore();
    }
    expect(readFileSync(join(dest, "learning/probe.md"), "utf8")).toBe("target");
    const io = { fs, dir: dest, gitdir: historyDirectory(ws) };
    const oid = await git.resolveRef({ ...io, ref: "HEAD" });
    const { commit } = await git.readCommit({ ...io, oid });
    for (const [rev, expected] of [
      [oid, "target"],
      [commit.parent[0], "source"],
    ] as const) {
      const { blob } = await git.readBlob({ ...io, oid: rev, filepath: "learning/probe.md" });
      expect(Buffer.from(blob).toString()).toBe(expected);
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("a file created during rename falls back to a full destination walk and reaches the new HEAD", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const old = join(home, "old");
    const dest = join(home, "new");
    const ws = await initWorkspace(old);
    const real = git.commit;
    const writing = vi.spyOn(git, "commit").mockImplementation(async (options) => {
      const result = await real(options);
      if (options.dir === old && options.message.includes("迁移资料前保存"))
        writeFileSync(join(old, "learning/added.md"), "added");
      return result;
    });
    try {
      await moveWorkspace(ws, dest, false, "local");
    } finally {
      writing.mockRestore();
    }
    const io = { fs, dir: dest, gitdir: historyDirectory(ws) };
    const oid = await git.resolveRef({ ...io, ref: "HEAD" });
    const { blob } = await git.readBlob({ ...io, oid, filepath: "learning/added.md" });
    expect(Buffer.from(blob).toString()).toBe("added");
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("a failed source checkpoint does not rename the folder or report success", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const old = join(home, "old");
    const dest = join(home, "new");
    const ws = await initWorkspace(old);
    const fail = vi
      .spyOn(git, "statusMatrix")
      .mockRejectedValueOnce(Object.assign(new Error("synthetic write failure"), { code: "EROFS" }));
    try {
      await expect(moveWorkspace(ws, dest, false)).rejects.toMatchObject({ code: "MIGRATION_CHECK" });
      expect(ws.root).toBe(old);
      expect(existsSync(join(old, "NOW.md"))).toBe(true);
      expect(existsSync(dest)).toBe(false);
    } finally {
      fail.mockRestore();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("a destination checkpoint failure retains the moved folder and pointer, but never reports success", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const old = join(home, "old");
    const dest = join(home, "new");
    const ws = await initWorkspace(old);
    const matrix = git.statusMatrix;
    const fail = vi.spyOn(git, "statusMatrix").mockImplementation((options) => {
      if (options.dir === dest)
        return Promise.reject(Object.assign(new Error("synthetic write failure"), { code: "EROFS" }));
      return matrix(options);
    });
    try {
      await expect(moveWorkspace(ws, dest, false)).rejects.toMatchObject({
        code: "MIGRATION_CHECK",
        message: "资料已搬移，新位置的版本未保存。请检查目标文件夹的权限后保存版本",
      });
      expect(ws.root).toBe(dest);
      expect(existsSync(join(dest, "NOW.md"))).toBe(true);
      expect(readFileSync(join(old, "WORKSPACE-MOVED.md"), "utf8")).toContain(dest);
    } finally {
      fail.mockRestore();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("destination final checkpoint catches a concurrent edit after doctor validated the originals", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  try {
    const ws = await initWorkspace(join(home, "source"));
    const dest = join(home, "new");
    const validate = validation.validateWorkspace;
    let injected = false;
    const probe = vi.spyOn(validation, "validateWorkspace").mockImplementation((current, path) => {
      const issues = validate(current, path);
      if (current.root === dest && !injected) {
        injected = true;
        // A second writer changes the destination after this check and before the migration can report success.
        queueMicrotask(() => writeFileSync(join(dest, "me/ongoing.json"), '{"wrong":"shape"}\n'));
      }
      return issues;
    });
    try {
      await expect(moveWorkspace(ws, dest, false, "local")).rejects.toMatchObject({
        code: "MIGRATION_CHECK",
      });
      expect(injected).toBe(true);
      expect(ws.root).toBe(dest);
      expect(validate(ws).some((item) => item.file === "me/ongoing.json")).toBe(true);
      expect(readFileSync(join(home, "source", "WORKSPACE-MOVED.md"), "utf8")).toContain(dest);
    } finally {
      probe.mockRestore();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("doctor 报出冲突与未下载文件，扫描跳过且不覆盖原件或生成删除版本", async () => {
  const home = tmp();
  const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.stubEnv("HOME", home);
  const io = vi.spyOn(childProcess, "spawn").mockImplementation(() => new childProcess.ChildProcess());
  try {
    const cloud = join(home, "Library/Mobile Documents/com~apple~CloudDocs");
    mkdirSync(cloud, { recursive: true });
    const ws = await initWorkspace(join(home, "kaitu"));
    const added = addRecord(ws, "workout", workout);
    await enableSync(ws, "icloud");
    const stamp = new Date().toISOString();
    const handoff = (agent: string) =>
      `---\nagent: ${agent}\nat: ${stamp}\n---\n## 当前下一步\n- 合成下一步\n`;
    const retained = handoff("retained-agent");
    const offline = handoff("offline-agent");
    ws.writeText("handoffs/relay.md", retained);
    ws.writeText("handoffs/offline.md", offline);
    await snapshot(ws, "同步前");
    const versions = await history(ws);
    const conflicts = [
      "NOW 2.md",
      "handoffs/relay 2.md",
      "handoffs/relay (1).md",
      "handoffs/relay (Conflicted Copy).md",
      "handoffs/relay [Conflict].md",
    ];
    writeFileSync(join(ws.root, conflicts[0] as string), "损坏的冲突数据");
    for (const file of conflicts.slice(1)) writeFileSync(join(ws.root, file), handoff("conflict-agent"));
    rmSync(join(ws.root, "handoffs/offline.md"));
    const offlinePlaceholder = "handoffs/.offline.md.icloud";
    writeFileSync(join(ws.root, offlinePlaceholder), "");
    const original = readFileSync(join(ws.root, added.file));
    rmSync(join(ws.root, added.file));
    const slash = added.file.lastIndexOf("/");
    const placeholder = `${added.file.slice(0, slash)}/.${added.file.slice(slash + 1)}.icloud`;
    writeFileSync(join(ws.root, placeholder), "");
    const healthPlaceholder = "inbox/health/.export.zip.icloud";
    writeFileSync(join(ws.root, healthPlaceholder), "");
    const checks = await doctor(ws);
    const reported = checks.filter((check) => !check.ok).flatMap((check) => check.files ?? []);
    expect(reported).toEqual(expect.arrayContaining([...conflicts, added.file, "handoffs/offline.md"]));
    expect(validateWorkspace(ws)).toEqual([]);
    const inbox = await processInbox(ws, { stableMs: 1 });
    expect(inbox.processed).toEqual([]);
    expect(inbox.notes).toEqual([]);
    expect(existsSync(join(ws.root, healthPlaceholder))).toBe(true);
    expect(readRecords(ws, "workout")).toEqual([]);
    expect(readStatus(ws).recent7.workouts).toBe(0);
    writeFileSync(join(ws.root, ".USER.md.icloud"), "");
    ws.writeText(
      "handoffs/daily/2026-10-15.md",
      "---\norganizer: muse\ndate: 2026-10-15\n---\n## 用户近况\n\n- 合成近况\n\n用户近况到此结束。\n",
    );
    refreshOverview(ws);
    expect(existsSync(join(ws.root, "USER.md"))).toBe(false);
    expect(ws.readText("OVERVIEW.md")).toContain("`USER.md` 未通过核对（还没从云盘下载）：改读");
    expect(ws.readText("OVERVIEW.md")).toContain("retained-agent");
    expect(ws.readText("OVERVIEW.md")).not.toContain("conflict-agent");
    expect(ws.readText("OVERVIEW.md")).not.toContain("offline-agent");
    expect(() => ws.writeText(added.file, "")).toThrow();
    expect(() => addRecord(ws, "workout", workout)).toThrow();
    ws.writeText("handoffs/relay.md", `${retained}\n正常更新\n`);
    const pending = await pendingWorkspaceFiles(ws);
    expect(pending).toContain("handoffs/relay.md");
    expect(pending).not.toContain(added.file);
    expect(pending).not.toContain("handoffs/offline.md");
    const oid = await snapshot(ws, "保存已下载文件，不删除未下载数据");
    expect(oid).not.toBeNull();
    expect(await history(ws)).toHaveLength(versions.length + 1);
    for (const [file, bytes] of [
      [added.file, original],
      ["handoffs/offline.md", Buffer.from(offline)],
    ] as const) {
      const { blob } = await git.readBlob({
        fs,
        dir: ws.root,
        gitdir: historyDirectory(ws),
        oid: oid as string,
        filepath: file,
      });
      expect(Buffer.from(blob)).toEqual(bytes);
    }
    const tracked = await git.listFiles({
      fs,
      dir: ws.root,
      gitdir: historyDirectory(ws),
      ref: oid as string,
    });
    for (const file of [...conflicts, placeholder, offlinePlaceholder, healthPlaceholder])
      expect(tracked).not.toContain(file);
    await restore(ws, versions[0]?.oid as string, { path: "handoffs/relay.md" });
    expect(ws.readText("handoffs/relay.md")).toBe(retained);
    await expect(restore(ws, versions[0]?.oid as string, { path: added.file })).rejects.toThrow();
    await expect(restore(ws, versions[0]?.oid as string)).rejects.toThrow();
    expect(io.mock.calls.filter(([, args]) => args?.[1] === join(ws.root, added.file))).toHaveLength(1);
    await expect(disableSync(ws)).rejects.toThrow();
    expect(existsSync(join(ws.root, placeholder))).toBe(true);
    expect(existsSync(join(ws.root, added.file))).toBe(false);
    expect(conflicts.every((file) => existsSync(join(ws.root, file)))).toBe(true);
    rmSync(join(ws.root, placeholder));
    rmSync(join(ws.root, offlinePlaceholder));
    rmSync(join(ws.root, healthPlaceholder));
    writeFileSync(join(ws.root, added.file), original);
    writeFileSync(join(ws.root, "handoffs/offline.md"), handoff("downloaded-agent"));
    expect(readRecords(new Workspace(ws.root), "workout")[0]).toEqual(added.record);
  } finally {
    io.mockRestore();
    Object.defineProperty(process, "platform", platform);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("坚果云往返：资料进同步文件夹、状态留本机；冲突副本不进版本，「沟通-冲突解决」这类普通名字照常保存", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  vi.stubEnv("KAITU_DIR", "");
  try {
    const ws = await initWorkspace(join(home, "kaitu"));
    const added = addRecord(ws, "workout", workout);
    const token = mcpToken(ws);
    await snapshot(ws, "迁移前");
    await expect(enableSync(ws, "drive", { provider: "nutstore" })).rejects.toThrow("坚果云");
    const nutstore = join(home, "Nutstore Files/我的坚果云");
    mkdirSync(nutstore, { recursive: true });
    expect(syncStatus(ws).suggested.nutstore).toBe(nutstore);
    const result = await enableSync(ws, "drive", { provider: "nutstore" });
    expect(result).toMatchObject({
      mode: "drive",
      provider: "nutstore",
      root: join(nutstore, "kaitu-ai-memory"),
    });
    expect(readdirSync(join(ws.root, ".kaitu"))).toEqual(["config.json"]);
    expect(historyDirectory(ws).startsWith(nutstore)).toBe(false);
    expect(mcpToken(ws)).toBe(token);
    expect(syncStatus(new Workspace(ws.root)).provider).toBe("nutstore");
    expect(readRecords(ws, "workout")[0]).toEqual(added.record);
    const handoff = (agent: string) =>
      `---\nagent: ${agent}\nat: ${new Date().toISOString()}\n---\n## 当前下一步\n- 合成下一步\n`;
    ws.writeText("handoffs/relay.md", handoff("retained-agent"));
    await snapshot(ws, "交接");
    const conflicts = ["handoffs/relay (conflicted copy 2026-10-16).md", "handoffs/relay 2.md"];
    for (const file of conflicts) writeFileSync(join(ws.root, file), handoff("conflict-agent"));
    const reported = (await doctor(ws)).filter((check) => !check.ok).flatMap((check) => check.files ?? []);
    expect(reported).toEqual(expect.arrayContaining(conflicts));
    expect(validateWorkspace(ws)).toEqual([]);
    refreshOverview(ws);
    expect(ws.readText("OVERVIEW.md")).not.toContain("conflict-agent");
    ws.writeText("handoffs/relay.md", `${handoff("retained-agent")}\n正常更新\n`);
    ws.writeText("learning/沟通/notes.md", "# 沟通\n");
    ws.writeText("learning/沟通-冲突解决/notes.md", "# 冲突解决\n先复述对方的意思\n");
    expect(ws.scanText("learning/沟通-冲突解决/notes.md")).toContain("先复述对方的意思");
    const oid = await snapshot(ws, "冲突副本不进版本");
    const tracked = await git.listFiles({
      fs,
      dir: ws.root,
      gitdir: historyDirectory(ws),
      ref: oid as string,
    });
    for (const file of conflicts) expect(tracked).not.toContain(file);
    expect(tracked).toContain("learning/沟通-冲突解决/notes.md");
    for (const file of conflicts) rmSync(join(ws.root, file));
    // 同步中换成另一种同步方式，记下的同步方式跟着换。
    mkdirSync(join(home, "Sync"));
    await moveWorkspace(ws, join(home, "Sync/kaitu"), true, "folder");
    expect(syncStatus(new Workspace(ws.root))).toMatchObject({ mode: "drive", provider: "folder" });
    expect(readRecords(ws, "workout")[0]).toEqual(added.record);
    await disableSync(ws, { to: join(home, "back") });
    expect(syncStatus(ws)).toMatchObject({ mode: "local", provider: "local" });
    expect(readRecords(ws, "workout")[0]).toEqual(added.record);
    expect(mcpToken(ws)).toBe(token);
    expect(validateWorkspace(ws)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("returns to the original custom path after changing cloud providers without replacing an edited notice", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  vi.stubEnv("KAITU_LOCAL_STATE_DIR", join(home, "state"));
  try {
    const local = join(home, "custom-home");
    const ws = await initWorkspace(local);
    const folder = join(home, "first");
    mkdirSync(folder);
    const first = await enableSync(ws, "drive", { dir: folder, provider: "folder" });
    const second = join(home, "second", "life");
    const validationCalls = vi.spyOn(validation, "validateWorkspace");
    try {
      await moveWorkspace(ws, second, true, "google-drive");
      const checks = validationCalls.mock.calls.filter(([checked]) => checked.root === second);
      expect(checks).toHaveLength(1);
    } finally {
      validationCalls.mockRestore();
    }
    const marker = join(local, "WORKSPACE-MOVED.md");
    const original = readFileSync(marker, "utf8");
    expect(original).toContain(first.root);
    writeFileSync(marker, `${original}保留这条自写的备注`);
    await expect(disableSync(ws)).rejects.toMatchObject({ code: "TARGET_EXISTS" });
    expect(readFileSync(marker, "utf8")).toContain("保留这条自写的备注");
    writeFileSync(marker, original);
    await disableSync(ws);
    expect(ws.root).toBe(local);
    expect(defaultRoot()).toBe(local);
    expect(existsSync(join(local, ".kaitu/history.git/HEAD"))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("follows the old two-hop notices when the old cloud-provider record lost the original home", async () => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  vi.stubEnv("KAITU_LOCAL_STATE_DIR", join(home, "state"));
  try {
    const local = join(home, "legacy-custom-home");
    const ws = await initWorkspace(local);
    const folder = join(home, "folder");
    mkdirSync(folder);
    await enableSync(ws, "drive", { dir: folder, provider: "folder" });
    await moveWorkspace(ws, join(home, "drive", "life"), true, "google-drive");
    writeFileSync(
      join(stateDirectory(ws.root), "sync-location.json"),
      '{"mode":"drive","provider":"google-drive"}\n',
    );
    await disableSync(ws, { to: local });
    expect(ws.root).toBe(local);
    expect(existsSync(join(local, ".kaitu/history.git/HEAD"))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32").each(["GoogleDrive-test/My Drive", "Library/CloudStorage/Box-test"])(
  "未绑定或旧本地绑定的 %s 配置占位文件只读元数据",
  (provider) => {
    const root = join(tmp(), provider, "workspace");
    const config = join(root, ".kaitu/config.json");
    mkdirSync(join(root, ".kaitu"), { recursive: true });
    writeFileSync(config, "");
    fs.truncateSync(config, 8192);
    expect(fs.lstatSync(config).blocks).toBe(0);
    const reads = vi.spyOn(fs, "readFileSync");
    const spawn = vi.spyOn(childProcess, "spawn");
    try {
      const offline = { code: "CLOUD_UNAVAILABLE" };
      expect(() => readWorkspaceConfig(root)).toThrowError(expect.objectContaining(offline));
      expect(() => stateBinding(root, false)).toThrowError(expect.objectContaining(offline));
      expect(() => new Workspace(root).readJson(".kaitu/config.json")).toThrowError(
        expect.objectContaining(offline),
      );
      setStateBinding(root, join(root, ".kaitu"), "local");
      expect(() => new Workspace(root).readJson(".kaitu/config.json")).toThrowError(
        expect.objectContaining(offline),
      );
      expect(reads.mock.calls.some(([path]) => path === config)).toBe(false);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
      spawn.mockRestore();
    }
  },
);

it("本地编号文件及目录参与扫描和版本记录，明确的冲突副本仍跳过", async () => {
  const ws = await initWorkspace(join(tmp(), "local"));
  const files = ["learning/初稿 2.md", "learning/初稿 (2).md", "learning/初稿 2/notes.md"];
  ws.writeText("learning/初稿.md", "original");
  ws.writeText("learning/初稿/notes.md", "first");
  for (const file of files) ws.writeText(file, file);
  const copy = "learning/初稿 (conflicted copy).md";
  ws.writeText(copy, "conflict");
  for (const file of files) expect(ws.scanText(file)).toBe(file);
  expect(ws.scanText(copy)).toBeUndefined();
  const reported = (await doctor(ws)).flatMap((check) => check.files ?? []);
  expect(reported).toContain(copy);
  for (const file of files) expect(reported).not.toContain(file);
  const oid = await snapshot(ws, "编号草稿");
  const tracked = await git.listFiles({ fs, dir: ws.root, gitdir: historyDirectory(ws), ref: oid as string });
  for (const file of files) expect(tracked).toContain(file);
  expect(tracked).not.toContain(copy);
});
