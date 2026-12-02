import fs from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  currentWorkspace,
  driveStatus,
  localStateRoot,
  moveWorkspace,
  rememberWorkspace,
} from "../src/drive.js";
import { handoverPack } from "../src/handover.js";
import { history, snapshot } from "../src/history.js";
import { readHome, readHomeSources } from "../src/home.js";
import { initWorkspace } from "../src/init.js";
import { addRecords } from "../src/records.js";
import { listTasks } from "../src/tasks.js";
import { workspaceBackupRequest } from "../src/workspace-backup.js";
import { Workspace } from "../src/workspace.js";
import { freshWorkspace, tmp, workout } from "./helpers.js";

it("目标状态损坏时保留当前工作区和指针，修好后可重新打开", async () => {
  const current = await freshWorkspace();
  const target = await freshWorkspace();
  const previous = current.root;
  rememberWorkspace(previous);
  for (const file of [".kaitu/secrets.json", ".kaitu/workspace-backup.json"]) {
    target.writeText(file, "{", { internal: true });
    await expect(workspaceBackupRequest(current, "activate", { root: target.root })).rejects.toThrow();
    expect(current.root).toBe(previous);
    expect(currentWorkspace()).toBe(previous);
    target.writeJson(file, file.endsWith("secrets.json") ? {} : { base: {}, conflicts: [] }, {
      internal: true,
    });
  }
  await workspaceBackupRequest(current, "activate", { root: target.root });
  expect(current.root).toBe(target.root);
  expect(currentWorkspace()).toBe(target.root);
});

it("保存打开位置失败时保留当前工作区和原指针", async () => {
  const current = await freshWorkspace();
  const target = await freshWorkspace();
  const previous = current.root;
  rememberWorkspace(previous);
  const temp = join(localStateRoot(), "current-workspace.json.tmp");
  fs.mkdirSync(temp);
  try {
    await expect(workspaceBackupRequest(current, "activate", { root: target.root })).rejects.toThrow();
    expect(current.root).toBe(previous);
    expect(currentWorkspace()).toBe(previous);
  } finally {
    fs.rmdirSync(temp);
  }
});

const manifest = '{ "format": "kaitu-workspace", "version": 1, "text": true, "records": true }\n';

it("按文件夹指南建的共享记忆可以直接打开，最新交接的下一步成为待采纳的建议", async () => {
  const current = await freshWorkspace();
  const root = join(tmp(), "shared");
  fs.mkdirSync(join(root, "handoffs"), { recursive: true });
  fs.writeFileSync(join(root, "kaitu-backup.json"), manifest);
  const handoff = (at: string, steps: string, decisions = "已过时的问题") =>
    `---\nagent: 合成助手\nat: ${at}\n---\n## 做了什么\n\n建好文件夹。\n\n## 当前下一步\n\n${steps}\n## 未决 / 需要用户\n\n${decisions}\n`;
  // 文件名的先后和 at 相反：按 at 认最新的一份。
  fs.writeFileSync(
    join(root, "handoffs/20261202T0900-a.md"),
    handoff("2026-12-01T22:00:00+00:00", "- 旧的一步\n"),
  );
  const latest = handoff(
    "2026-12-02T08:00:00+08:00",
    "- [x] 建好文件夹\n- 写完第一节初稿\n  - 先列提纲\n1. [ ] 周六试跑 8 公里\n- **写完第一节初稿**\n",
    "请决定以下事项：\n\n- [x] 已定稿\n- [ ] 投哪个征文？\n2) 从 A / B 里选一个。\n## 参考\n- 不在未决中",
  );
  fs.writeFileSync(join(root, "handoffs/20261201T2300-b.md"), latest);
  // 建库时的索引只有一条；之后别的 Agent 纠正了它，又记下一条 AI 估算。
  const memory = (dir: string, file: string, fields: string) =>
    fs.writeFileSync(
      join(dir, "memory", file),
      `---\n${fields}created: 2026-12-01\nupdated: 2026-12-01\n---\n`,
    );
  const index = "- [preference] 早上写作 —— 工作日早上 7 点到 8 点写作（preference_writing.md）\n";
  fs.mkdirSync(join(root, "memory"));
  fs.writeFileSync(join(root, "memory/MEMORY.md"), index);
  memory(
    root,
    "preference_writing.md",
    "type: preference\nname: 早上写作\ntext: 工作日早上 7 点到 8 点写作\n",
  );
  memory(
    root,
    "preference_writing-2.md",
    "type: preference\nname: 早上写作\ntext: 工作日早上 6 点半写作\norigin: user-stated\nreplaces: preference_writing.md\n",
  );
  memory(
    root,
    "fact_pace.md",
    "type: fact\nname: 10 公里配速\ntext: 10 公里大约 55 分钟\norigin: ai-estimate\nuncertainty: 只有两次记录\n",
  );

  await workspaceBackupRequest(current, "activate", { root });
  const estimate = "[AI 估算 / AI estimate · 未核实] 10 公里大约 55 分钟";
  expect(fs.readFileSync(join(root, "memory/MEMORY.md"), "utf8")).toBe(
    `- [偏好] 早上写作 —— 工作日早上 6 点半写作（preference_writing-2.md）\n- [事实] 10 公里配速 —— ${estimate}（fact_pace.md）\n`,
  );
  expect(handoverPack(current, "zh-CN").sections.find((s) => s.id === "about")?.lines).toEqual([
    "- 工作日早上 6 点半写作",
    `- ${estimate}`,
  ]);
  expect(current.root).toBe(root);
  expect(fs.readFileSync(join(root, "handoffs/20261201T2300-b.md"), "utf8")).toBe(latest);
  expect(listTasks(new Workspace(root), { status: "all" }).map((t) => [t.title, t.status, t.source])).toEqual(
    [
      ["写完第一节初稿", "proposed", "handoffs/20261201T2300-b.md"],
      ["周六试跑 8 公里", "proposed", "handoffs/20261201T2300-b.md"],
    ],
  );

  const home = async () => readHome(await readHomeSources(current));
  expect((await home()).handoffDecisions).toEqual({
    file: "handoffs/20261201T2300-b.md",
    items: ["投哪个征文？", "从 A / B 里选一个。"],
  });
  const followup = "handoffs/20261201T2000-c.md";
  const english =
    "---\r\nagent: c\r\nat: 2026-12-01T20:00:00-05:00\r\n---\r\n## Unresolved / needs user input\r\n";
  current.writeText(followup, `${english}Should we submit in January?\r\n`);
  current.writeText("handoffs/archive/newer.md", `${english.replace("2026-12-01", "2026-12-03")}Archived`);
  current.writeText("handoffs/.20261204T0900-d.md.icloud", "");
  expect((await home()).handoffDecisions).toEqual({
    file: followup,
    items: ["Should we submit in January?"],
  });
  current.writeText(followup, `${english}- None.\r\n- [x] 已确认\r\n`);
  expect((await home()).handoffDecisions).toBeUndefined();

  // 云盘还没下载下来的任务文件也算已有待办：不补建议，免得下载后重复。
  const pending = join(tmp(), "pending");
  fs.mkdirSync(join(pending, "handoffs"), { recursive: true });
  fs.mkdirSync(join(pending, "me/data/tasks"), { recursive: true });
  fs.writeFileSync(join(pending, "kaitu-backup.json"), manifest);
  fs.writeFileSync(join(pending, "handoffs/20261201T2300-b.md"), latest);
  fs.writeFileSync(join(pending, "me/data/tasks/.2026-11.jsonl.icloud"), "");
  // 还没下载的记忆可能就在索引里：索引不动。
  fs.mkdirSync(join(pending, "memory"));
  fs.writeFileSync(join(pending, "memory/MEMORY.md"), index);
  fs.writeFileSync(join(pending, "memory/.preference_writing.md.icloud"), "");
  memory(pending, "fact_pace.md", "type: fact\nname: 10 公里配速\ntext: 10 公里大约 55 分钟\n");
  await workspaceBackupRequest(current, "activate", { root: pending });
  expect(listTasks(new Workspace(pending), { status: "all" })).toEqual([]);
  expect(fs.readFileSync(join(pending, "memory/MEMORY.md"), "utf8")).toBe(index);

  const plain = join(tmp(), "plain");
  fs.mkdirSync(plain);
  fs.writeFileSync(join(plain, "notes.md"), "随便写的");
  await expect(workspaceBackupRequest(current, "activate", { root: plain })).rejects.toMatchObject({
    code: "NOT_INITIALIZED",
  });
  expect(fs.readdirSync(plain)).toEqual(["notes.md"]);
});

it.skipIf(process.platform === "win32").each([
  ["Google Drive", "Library/CloudStorage/GoogleDrive-x/我的云端硬盘", "google-drive"],
  ["坚果云", "Nutstore Files/我的坚果云", "nutstore"],
  ["Dropbox", "Library/CloudStorage/Dropbox", "folder"],
  ["OneDrive", "OneDrive - 合成公司", "folder"],
] as const)(
  "%s里已有开图资料时可以直接打开，迁移不覆盖它，版本与密钥留本机",
  async (_name, folder, provider) => {
    const home = tmp();
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_STATE_HOME", join(home, "state"));
    try {
      const shared = join(home, folder, "kaitu-ai-memory");
      fs.mkdirSync(shared, { recursive: true });
      fs.writeFileSync(join(shared, "kaitu-backup.json"), manifest);
      // macOS 的 Dropbox 在主目录还有一个指向「云存储」的别名，只算一份。
      if (folder.endsWith("/Dropbox")) fs.symlinkSync(join(home, folder), join(home, "Dropbox"));
      // 其他文件夹里的同名资料不算同步盘根目录下的那份。
      fs.mkdirSync(join(home, "文稿/kaitu-ai-memory"), { recursive: true });
      fs.writeFileSync(join(home, "文稿/kaitu-ai-memory/kaitu-backup.json"), manifest);
      const ws = await initWorkspace(join(home, "kaitu"));
      expect(driveStatus(ws).existing).toEqual([shared]);
      await expect(moveWorkspace(ws, shared, true, provider)).rejects.toThrow("这里已有开图资料");
      expect(fs.readdirSync(shared)).toEqual(["kaitu-backup.json"]);
      await workspaceBackupRequest(ws, "activate", { root: shared });
      expect(driveStatus(ws)).toMatchObject({ existing: [], mode: "drive", provider });
      expect(fs.readdirSync(join(shared, ".kaitu"))).toEqual(["config.json"]);

      // 另一台电脑打开同一份：本机状态目录不同，第一台的看不到；照常记录并存版本。
      const first = JSON.parse(fs.readFileSync(join(shared, ".kaitu/config.json"), "utf8")).state_dir;
      fs.renameSync(first, `${first}-first-computer`);
      vi.stubEnv("KAITU_LOCAL_STATE_DIR", join(home, "second-computer"));
      const second = new Workspace(shared);
      addRecords(second, "workout", [workout]);
      expect(await snapshot(second, "第二台电脑记一条训练")).toBeTruthy();
      expect((await history(second)).map((version) => version.message)).toEqual(["第二台电脑记一条训练"]);
      expect(driveStatus(second)).toMatchObject({ mode: "drive", provider });
      expect(fs.readdirSync(join(shared, ".kaitu"))).toEqual(["config.json"]);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
