import { rmSync, statSync } from "node:fs";
import { expect, it } from "vitest";
import {
  type ModuleDef,
  Workspace,
  addRecord,
  createProject,
  doctor,
  history,
  readRecords,
  readWorkbench,
  snapshot,
  upgradeWorkspace,
  validateWorkspace,
  workspaceFileStamps,
} from "../src/index.js";
import { freshWorkspace } from "./helpers.js";

const oldMeInstructions =
  "profile.md 由用户维护，Agent 只在晚间复盘时刷新末尾的「Agent 摘要」一节。修改 goals.json 与 rules.md 必须先提出建议、等用户确认。月度现状报告写入 reports/YYYY-MM.md。";
const oldExploreInstructions =
  "地点经历通过 experience_add 或 kaitu_add_experience 提交，只给城市名和国家代码，坐标由城市表解析。计划用 planned，歧义交给用户核对。 方向与实验通过 exploration_read / exploration_write（DSH 加 kaitu_ 前缀）读写，保留预期版本。AI 新方向只作 suggested，采纳、暂停和归档由用户决定。记录行动完成与假设结论两件事，负面证据和历史不删除。 来源排除与批次撤销由用户在足迹的来源与导入中操作，Agent 可用 experience_imports 查询状态。经历提交结果的 excluded 表示来源被排除，不改名来源或定位符重试绕过。";

it("旧模板升级补类型和模块、覆盖内置技能，保留用户内容，预览及重复升级不写入", async () => {
  const original = await freshWorkspace();
  try {
    const me = original.readJson<ModuleDef>("me/module.json");
    const currentMeAgent = me.agent;
    me.agent = { instructions: oldMeInstructions };
    me.name = "我的生活";
    const { task: _task, ...oldMeRecords } = me.records ?? {};
    me.records = oldMeRecords;
    original.writeJson("me/module.json", me);
    const explore = original.readJson<ModuleDef>("explore/module.json");
    const currentExploreAgent = explore.agent;
    explore.agent = {
      instructions: `${oldExploreInstructions} 尝试可选 direction_id 或 investment，也可都不挂。打卡用 create_checkin，记录是否按计划做到。`,
    };
    original.writeJson("explore/module.json", explore);
    const health = original.readJson<ModuleDef>("health/module.json");
    const {
      photo: _photo,
      symptom: _symptom,
      mood: _mood,
      heart_notification: _heart,
      ...oldHealthRecords
    } = health.records ?? {};
    health.records = oldHealthRecords;
    health.visibility = "agent";
    health.agent = { instructions: "用户自己的指令" };
    health.records = {
      ...health.records,
      custom: { path: "data/custom/{YYYY-MM}.jsonl", schema: "schemas/metric.schema.json" },
    };
    const originalView = health.views?.[0];
    health.views = [{ ...(originalView as object), y: "custom_value" }];
    health.sources = [{ type: "import", id: "apple-health", custom: true } as { type: string; id: string }];
    health.tabs = ["workouts", "custom-tab"];
    original.writeJson("health/module.json", health);
    rmSync(original.resolve("projects"), { recursive: true });
    rmSync(original.resolve("inbox/health"), { recursive: true });
    rmSync(original.resolve("feed/COLLECT.md"));
    const config = original.readJson<Record<string, unknown>>(".kaitu/config.json");
    config.template_version = undefined;
    original.writeJson(".kaitu/config.json", config, { internal: true });
    original.writeText(".agents/skills/log-workout/SKILL.md", "旧技能");
    original.writeText(".claude/skills/log-workout/obsolete.txt", "旧附件");
    original.writeText(".agents/skills/my-skill/SKILL.md", "自建技能");
    original.writeText(".claude/skills/my-skill/SKILL.md", "另一份自建技能");
    original.writeText("AGENTS.md", `${original.readText("AGENTS.md")}我的补充说明\n`);
    await snapshot(original, "旧工作区与自定义内容");
    const beforeHistory = await history(original);
    const beforeStamps = workspaceFileStamps(original);
    const configStamp = statSync(original.resolve(".kaitu/config.json", { internal: true })).mtimeMs;
    const ws = new Workspace(original.root, { maintain: false });
    expect(readWorkbench(ws).warnings.length).toBeGreaterThan(0);
    expect((await doctor(ws)).some((check) => !check.ok)).toBe(true);
    const preview = await upgradeWorkspace(ws, { dryRun: true });
    expect(preview.changes).toEqual(expect.arrayContaining(["me/module.json", "explore/module.json"]));
    expect(ws.readJson<ModuleDef>("explore/module.json").agent).toEqual(explore.agent);
    expect(ws.readJson<ModuleDef>("me/module.json").agent).toEqual(me.agent);
    expect(workspaceFileStamps(ws)).toEqual(beforeStamps);
    expect(await history(ws)).toEqual(beforeHistory);
    expect(statSync(ws.resolve(".kaitu/config.json", { internal: true })).mtimeMs).toBe(configStamp);
    const upgraded = await upgradeWorkspace(ws);
    expect(upgraded.version).not.toBeNull();
    expect(upgraded.validation).toEqual([]);
    expect(upgraded.checks?.filter((check) => !check.ok)).toEqual([]);
    expect(await history(ws)).toHaveLength(beforeHistory.length + 1);
    expect(ws.readJson<ModuleDef>("me/module.json").agent).toEqual(currentMeAgent);
    expect(ws.readJson<ModuleDef>("explore/module.json").agent).toEqual(currentExploreAgent);
    expect(ws.readJson<ModuleDef>("me/module.json").name).toBe(me.name);
    // 资讯采集规则补进资讯文件夹，不只在隐藏的技能目录里。
    expect(ws.readText("feed/COLLECT.md")).toContain("# 资讯采集规则");
    const after = ws.readJson<ModuleDef>("health/module.json");
    expect(after.agent).toEqual(health.agent);
    expect(after.visibility).toBe(health.visibility);
    expect(after.records?.custom).toEqual(health.records.custom);
    expect(after.views?.[0]).toEqual(health.views[0]);
    expect(after.sources?.[0]).toEqual(health.sources[0]);
    expect(after.tabs).toContain("custom-tab");
    expect(ws.readText(".agents/skills/log-workout/SKILL.md")).toBe(
      ws.readText(".claude/skills/log-workout/SKILL.md"),
    );
    expect(ws.exists(".claude/skills/log-workout/obsolete.txt")).toBe(false);
    expect(ws.readText(".agents/skills/my-skill/SKILL.md")).toBe("自建技能");
    expect(ws.readText(".claude/skills/my-skill/SKILL.md")).toBe("另一份自建技能");
    expect(ws.readText("AGENTS.md").endsWith("我的补充说明\n")).toBe(true);
    expect(readWorkbench(ws).warnings).toEqual([]);
    const upgradedStamps = workspaceFileStamps(ws);
    const versions = await history(ws);
    expect((await upgradeWorkspace(ws)).changes).toEqual([]);
    expect(workspaceFileStamps(ws)).toEqual(upgradedStamps);
    expect(await history(ws)).toEqual(versions);
    addRecord(ws, "task", { title: "合成待办", status: "open" });
    addRecord(ws, "photo", { file: "files/photos/2026-10-15-01J9Z8Y7X6W5V4T3S2R1Q0P9N8.jpg", pose: "front" });
    addRecord(ws, "workout", { modality: "cardio", exercise: "跑步", duration_min: 30, distance_km: 5 });
    const project = await createProject(ws, { title: "合成项目", kind: "personal" });
    addRecord(ws, "project_metric", { project: project.slug, kind: "words", value: 200 });
    addRecord(ws, "symptom", { kind: "appetite_changes", appetite_change: "decreased", source: "user" });
    addRecord(ws, "mood", { valence: "slightly_unpleasant", source: "user" });
    addRecord(ws, "heart_notification", { kind: "low_heart_rate", source: "apple-health" });
    for (const type of [
      "task",
      "photo",
      "workout",
      "project_metric",
      "symptom",
      "mood",
      "heart_notification",
    ])
      expect(readRecords(ws, type)).toHaveLength(1);
    expect(validateWorkspace(ws)).toEqual([]);
  } finally {
    rmSync(original.root, { recursive: true, force: true });
  }
});

it("修复最早的足迹指令，保留用户改写的旧版我的模块指令", async () => {
  const ws = await freshWorkspace();
  try {
    const explore = ws.readJson<ModuleDef>("explore/module.json");
    const me = ws.readJson<ModuleDef>("me/module.json");
    const customAgent = { instructions: `${oldMeInstructions} 我想在周末回顾。` };
    ws.writeJson("explore/module.json", { ...explore, agent: { instructions: oldExploreInstructions } });
    ws.writeJson("me/module.json", { ...me, agent: customAgent });
    const config = ws.readJson<Record<string, unknown>>(".kaitu/config.json");
    // main acf587a，修复前的生成器已把工作区标为此模板版本。
    ws.writeJson(".kaitu/config.json", { ...config, template_version: "1eb24f8a7a05" }, { internal: true });
    await upgradeWorkspace(ws);
    expect(ws.readJson<ModuleDef>("explore/module.json").agent).toEqual(explore.agent);
    expect(ws.readJson<ModuleDef>("me/module.json").agent).toEqual(customAgent);
    expect((await upgradeWorkspace(ws)).changes).toEqual([]);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("改版前的足迹、财务、学习官方指令升级为新版，用户补写过的保留", async () => {
  const ws = await freshWorkspace();
  try {
    const old = {
      explore: `${oldExploreInstructions} 尝试可选 direction_id 或 investment，也可都不挂。打卡用 exploration_write（DSH：kaitu_exploration_write），command.operation 填 create_checkin，记录是否按计划做到。`,
      finance:
        "财务原币金额用十进制字符串，未知值为 null。批量导入先预览再确认。转账、本金与收益分开，使用 core finance 数据函数查询。",
      learning:
        "每个主题一个子目录 <topic>/，含 STATUS.md、sources/、notes.md、beliefs.md、actions.md。需要用户做的事放进 STATUS.md 的 next，会出现在「今天」。",
    };
    const current = new Map<string, ModuleDef["agent"]>();
    for (const [id, instructions] of Object.entries(old)) {
      const module = ws.readJson<ModuleDef>(`${id}/module.json`);
      current.set(id, module.agent);
      ws.writeJson(`${id}/module.json`, { ...module, agent: { instructions } });
    }
    const customLearning = { instructions: `${old.learning} 每周日整理一次。` };
    ws.writeJson("learning/module.json", {
      ...ws.readJson<ModuleDef>("learning/module.json"),
      agent: customLearning,
    });
    const config = ws.readJson<Record<string, unknown>>(".kaitu/config.json");
    ws.writeJson(".kaitu/config.json", { ...config, template_version: "1eb24f8a7a05" }, { internal: true });
    await upgradeWorkspace(ws);
    expect(ws.readJson<ModuleDef>("explore/module.json").agent).toEqual(current.get("explore"));
    expect(ws.readJson<ModuleDef>("finance/module.json").agent).toEqual(current.get("finance"));
    expect(ws.readJson<ModuleDef>("learning/module.json").agent).toEqual(customLearning);
    expect((await upgradeWorkspace(ws)).changes).toEqual([]);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});
