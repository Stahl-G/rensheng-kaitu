import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { canWritePortraitSkill, writeAgentsMd } from "./agents-md.js";
import { templateDir } from "./assets.js";
import { doctor } from "./doctor.js";
import { GITIGNORE, invalidateHistoryFile, snapshot, userOwnsGitignore } from "./history.js";
import { type ModuleDef, listModules } from "./modules.js";
import { batchOverview, renderOrganizer } from "./overview.js";
import { syncMode } from "./sync-location.js";
import { templateOutdated, templateVersion } from "./template-version.js";
import { validateWorkspace } from "./validate.js";
import { workspaceBackupEnabled } from "./workspace-backup.js";
import { type Workspace, migrateHistory } from "./workspace.js";

// 已发布的官方指令只按完整正文识别，手改过的模块继续使用自己的指令。
const previousInstructions: Record<string, readonly string[]> = {
  explore: [
    "b2590caa1e9067302d014c4a13528cc770e65b43d0fc2c023294b1642cd56c5b", // v0.1.0-rc.3
    "d56bbe5e157ccf0bde847e60392dccbba94da40e10c0e2f7995fa8568491a4ff", // v0.1.4-rc.2
    "df163fa3703708cfba4e3f632a5b9b8ee324048fbf664ba95861931074b72aa7", // main 07863c69
  ],
  finance: ["519ef9ac2358631e68a685ff3a740ab186e88ca7e24066e99e69b42b1919831a"], // v0.1.0-rc.3 至 v0.1.4-rc.2
  learning: ["7699997695b1dd5342e1a3f4bfc9144b60fb6e7a590d1f19802acfd134d3b105"], // v0.1.0-rc.3 至 v0.1.4-rc.2
  me: ["782a080506f685caa497a52417adae5f5bfd3402ebb581ccd91e175eaca7b783"], // v0.1.0-rc.3
};

function relativeFiles(directory: string): string[] {
  const files: string[] = [];
  function walk(path: string) {
    for (const entry of readdirSync(join(directory, path), { withFileTypes: true })) {
      const file = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.push(file);
    }
  }
  walk("");
  return files;
}

function additions<T>(existing: T[] | undefined, defaults: T[], key: (value: T) => string): T[] {
  const have = new Set((existing ?? []).map(key));
  return [...(existing ?? []), ...defaults.filter((item) => !have.has(key(item)))];
}

export async function upgradeWorkspace(ws: Workspace, options: { dryRun?: boolean } = {}) {
  const version = templateVersion();
  const writes = new Map<string, string | Buffer>();
  const portrait = readFileSync(join(templateDir(), ".agents/skills/life-portrait/SKILL.md"));
  for (const base of [".agents", ".claude"]) {
    const path = `${base}/skills/life-portrait/SKILL.md`;
    if (canWritePortraitSkill(ws, path) && (!ws.exists(path) || !ws.readBytes(path).equals(portrait)))
      writes.set(path, portrait);
  }
  if (
    !templateOutdated(ws) &&
    ws.exists("ORGANIZER.md") &&
    ws.exists("handoffs/daily") &&
    ws.exists("explore/module.json")
  ) {
    // 提示词候选迁移只写本技能，不为此重写其他内置技能或工作区元数据。
    if (!options.dryRun) for (const [path, content] of writes) ws.writeText(path, content);
    return { templateVersion: version, changes: [...writes.keys()], version: null };
  }
  if (!options.dryRun) ws.assertDownloaded();
  const template = templateDir();
  const files = new Map(relativeFiles(template).map((file) => [file, readFileSync(join(template, file))]));
  const deletes: string[] = [];
  for (const [file, bytes] of files) {
    if (!file.endsWith("/module.json") || file.split("/").length !== 2) continue;
    const dir = file.split("/")[0];
    const defaults: ModuleDef = JSON.parse(bytes.toString());
    if (!ws.exists(file)) {
      for (const [path, content] of files) {
        if (path.startsWith(`${dir}/`) && !ws.exists(path)) writes.set(path, content);
      }
      continue;
    }
    const existing = ws.readJson<ModuleDef>(file);
    const merged = { ...existing };
    const instructions = existing.agent?.instructions;
    const previous = previousInstructions[defaults.id];
    if (
      previous &&
      existing.id === defaults.id &&
      typeof instructions === "string" &&
      defaults.agent?.instructions &&
      previous.includes(createHash("sha256").update(instructions).digest("hex"))
    )
      merged.agent = { ...existing.agent, instructions: defaults.agent.instructions };
    if (defaults.records) merged.records = { ...defaults.records, ...existing.records };
    if (defaults.tabs) merged.tabs = additions(existing.tabs, defaults.tabs, (tab) => tab);
    if (defaults.sources)
      merged.sources = additions(
        existing.sources,
        defaults.sources,
        (source) => `${source.type}:${source.id ?? ""}`,
      );
    if (defaults.views)
      merged.views = additions(existing.views, defaults.views, (view) =>
        String((view as { title: string }).title),
      );
    if (JSON.stringify(merged) !== JSON.stringify(existing))
      writes.set(file, `${JSON.stringify(merged, null, 2)}\n`);
  }
  if (!ws.exists("me/ongoing.json")) writes.set("me/ongoing.json", "[]\n");
  const feedFile = "feed/feeds.json";
  if (ws.exists(feedFile)) {
    const feeds = ws.readJson<Record<string, unknown>>(feedFile);
    if (feeds.muted === undefined)
      writes.set(feedFile, `${JSON.stringify({ ...feeds, muted: [] }, null, 2)}\n`);
  } else {
    const defaults = files.get(feedFile);
    if (defaults) writes.set(feedFile, defaults);
  }
  const skillRoot = ".agents/skills/";
  const builtinSkills = new Set(
    [...files.keys()].filter((file) => file.startsWith(skillRoot)).map((file) => file.split("/")[2]),
  );
  for (const name of builtinSkills) {
    if (name === "life-portrait") continue; // 正文已单独处理，附带材料不覆盖、不清理。
    for (const base of [".agents", ".claude"]) {
      const directory = `${base}/skills/${name}`;
      const desired = new Set<string>();
      for (const [file, bytes] of files) {
        if (!file.startsWith(`${skillRoot}${name}/`)) continue;
        const target = file.replace(".agents/", `${base}/`);
        desired.add(target);
        if (!ws.exists(target) || !ws.readBytes(target).equals(bytes)) writes.set(target, bytes);
      }
      if (ws.exists(directory)) {
        for (const path of relativeFiles(ws.resolve(directory))) {
          const file = `${directory}/${path}`;
          if (!desired.has(file)) deletes.push(file);
        }
      }
    }
  }
  const ignore = ws.exists(".gitignore") ? ws.readText(".gitignore") : "";
  const missingIgnores = userOwnsGitignore(ws)
    ? []
    : GITIGNORE.split("\n").filter(
        (line) => line && !line.startsWith("#") && !ignore.split("\n").includes(line),
      );
  if (missingIgnores.length)
    writes.set(".gitignore", `${ignore}${ignore.endsWith("\n") ? "" : "\n"}${missingIgnores.join("\n")}\n`);
  const changes = [
    ...writes.keys(),
    ...deletes.map((file) => `删除 ${file}`),
    "AGENTS.md",
    ...(syncMode(ws.root) === "drive" || workspaceBackupEnabled(ws) ? ["AGENT-README.md"] : []),
    "ORGANIZER.md",
    "OVERVIEW.md",
    ".kaitu/config.json",
  ];
  const directories = ["inbox/health", "handoffs/daily", "handoffs/archive"];
  for (const dir of directories) if (!ws.exists(dir)) changes.push(`${dir}/`);
  if (existsSync(join(ws.root, ".git"))) changes.push(".git → 本机状态目录/history.git");
  if (options.dryRun) return { templateVersion: version, changes, version: null };
  migrateHistory(ws.root);
  await batchOverview(ws, async () => {
    for (const dir of directories) mkdirSync(ws.resolve(dir), { recursive: true });
    for (const [file, content] of writes) ws.writeText(file, content);
    for (const file of deletes) {
      rmSync(ws.resolve(file));
      invalidateHistoryFile(ws, file);
    }
    writeAgentsMd(ws);
    // 现状刷新在缺 NOW.md 等文件时会跳过；规则文件直接补上，免得每次启动都重跑升级。
    ws.writeText("ORGANIZER.md", renderOrganizer());
    const config = ws.readJson<Record<string, unknown>>(".kaitu/config.json");
    ws.writeJson(
      ".kaitu/config.json",
      { ...config, template_version: version, modules: listModules(ws).map((m) => m.dir) },
      { internal: true },
    );
  });
  const saved = await snapshot(ws, `开图升级到 ${version}`);
  const validation = validateWorkspace(ws);
  const checks = await doctor(ws);
  return { templateVersion: version, changes, version: saved, validation, checks };
}
