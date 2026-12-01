import fs from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { currentWorkspace, localStateRoot, rememberWorkspace } from "../src/drive.js";
import { listTasks } from "../src/tasks.js";
import { workspaceBackupRequest } from "../src/workspace-backup.js";
import { Workspace } from "../src/workspace.js";
import { freshWorkspace, tmp } from "./helpers.js";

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

it("按文件夹指南建的共享记忆可以直接打开，最新交接的下一步成为待采纳的建议", async () => {
  const current = await freshWorkspace();
  const root = join(tmp(), "shared");
  fs.mkdirSync(join(root, "handoffs"), { recursive: true });
  fs.writeFileSync(
    join(root, "kaitu-backup.json"),
    '{ "format": "kaitu-workspace", "version": 1, "text": true, "records": true }\n',
  );
  const handoff = (at: string, steps: string) =>
    `---\nagent: 合成助手\nat: ${at}\n---\n## 做了什么\n\n建好文件夹。\n\n## 当前下一步\n\n${steps}\n## 未决 / 需要用户\n\n- 投哪个征文\n`;
  // 文件名的先后和 at 相反：按 at 认最新的一份。
  fs.writeFileSync(
    join(root, "handoffs/20261202T0900-a.md"),
    handoff("2026-12-01T22:00:00+00:00", "- 旧的一步\n"),
  );
  const latest = handoff(
    "2026-12-02T08:00:00+08:00",
    "- [x] 建好文件夹\n- 写完第一节初稿\n  - 先列提纲\n1. [ ] 周六试跑 8 公里\n- **写完第一节初稿**\n",
  );
  fs.writeFileSync(join(root, "handoffs/20261201T2300-b.md"), latest);

  await workspaceBackupRequest(current, "activate", { root });
  expect(current.root).toBe(root);
  expect(fs.readFileSync(join(root, "handoffs/20261201T2300-b.md"), "utf8")).toBe(latest);
  expect(listTasks(new Workspace(root), { status: "all" }).map((t) => [t.title, t.status, t.source])).toEqual(
    [
      ["写完第一节初稿", "proposed", "handoffs/20261201T2300-b.md"],
      ["周六试跑 8 公里", "proposed", "handoffs/20261201T2300-b.md"],
    ],
  );

  const plain = join(tmp(), "plain");
  fs.mkdirSync(plain);
  fs.writeFileSync(join(plain, "notes.md"), "随便写的");
  await expect(workspaceBackupRequest(current, "activate", { root: plain })).rejects.toMatchObject({
    code: "NOT_INITIALIZED",
  });
  expect(fs.readdirSync(plain)).toEqual(["notes.md"]);
});
