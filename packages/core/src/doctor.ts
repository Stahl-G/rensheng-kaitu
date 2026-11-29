import { existsSync, readFileSync, statSync } from "node:fs";
import {
  NEVER_TRACK,
  hasHistory,
  historyDirectory,
  historyExcludeFile,
  isTracked,
  userOwnsGitignore,
} from "./history.js";
import { inboxNotes } from "./inbox-notes.js";
import { CONFIG_VERSION } from "./init.js";
import { investmentOf, listInvestments } from "./investments.js";
import { listModules, listRecordTypes } from "./modules.js";
import { readRecords } from "./records.js";
import { syncInventory } from "./sync-files.js";
import { templateOutdated } from "./template-version.js";
import { validateWorkspace } from "./validate.js";
import type { Workspace } from "./workspace.js";

const isWindows = process.platform === "win32";

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
  files?: string[];
}

const REQUIRED_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "NOW.md",
  "me/profile.md",
  "me/rules.md",
  "me/goals.json",
  "memory/MEMORY.md",
];
const BUILTIN_MODULES = [
  "me",
  "health",
  "calendar",
  "feed",
  "learning",
  "decisions",
  "reviews",
  "projects",
  "explore",
];

export async function doctor(ws: Workspace, options: { requireFormat?: boolean } = {}): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string, files?: string[]) =>
    checks.push({ name, ok, detail, files });

  function finish(ready: boolean) {
    if (ready || options.requireFormat) {
      const issues = validateWorkspace(ws);
      add(
        "数据格式校验",
        issues.length === 0,
        issues.length
          ? issues
              .slice(0, 5)
              .map((i) => `${i.file}${i.line ? `:${i.line}` : ""} ${i.message}`)
              .join("\n") +
              (issues.length > 5 ? `\n……共 ${issues.length} 处，运行 kaitu validate 查看全部` : "")
          : undefined,
      );
    }
    return checks;
  }

  if (!existsSync(ws.root)) {
    add("工作区存在", false, `${ws.root} 不存在，先运行 kaitu init`);
    return finish(false);
  }
  if (!ws.exists(".kaitu/config.json")) {
    add("工作区已初始化", false, "缺少 .kaitu/config.json，先运行 kaitu init");
    return finish(false);
  }
  const unavailable = ws.unavailableFiles();
  add(
    "iCloud 文件已下载",
    !unavailable.length,
    unavailable.length ? `还没从云盘下载：${unavailable.join("、")}` : undefined,
    unavailable,
  );
  if (ws.scanText(".kaitu/config.json") === undefined) return finish(false);
  try {
    const outdated = templateOutdated(ws);
    add("内置模板版本", !outdated, outdated ? "运行 kaitu upgrade" : undefined);
    const cfg = ws.readJson<{ version?: number }>(".kaitu/config.json");
    add(
      "配置版本",
      cfg.version === CONFIG_VERSION,
      cfg.version === CONFIG_VERSION ? undefined : `版本 ${cfg.version}，当前程序支持 ${CONFIG_VERSION}`,
    );
  } catch (e) {
    add("配置可读", false, (e as Error).message);
  }

  const missing = REQUIRED_FILES.filter((f) => !ws.exists(f));
  add("必需文件齐全", missing.length === 0, missing.length ? `缺少：${missing.join("、")}` : undefined);

  if (ws.exists("memory/MEMORY.md") && ws.scanText("memory/MEMORY.md") !== undefined) {
    // 中文约每字一个 token，其他字符约四个一个，仅用于提醒整理。
    const text = ws.readText("memory/MEMORY.md");
    const chinese = [...text].filter((char) => /[\u3400-\u9fff]/.test(char)).length;
    const tokens = Math.ceil(chinese + ([...text].length - chinese) / 4);
    add("记忆索引大小", tokens <= 3000, tokens > 3000 ? "需要在晚间复盘中合并" : undefined);
  }

  const have = new Set(listModules(ws).map((m) => m.dir));
  const lacking = BUILTIN_MODULES.filter(
    (m) => !have.has(m) && !unavailable.some((file) => file === m || file === `${m}/module.json`),
  );
  add("内置模块齐全", lacking.length === 0, lacking.length ? `缺少：${lacking.join("、")}` : undefined);

  try {
    add("时区有效", true, ws.timeZone());
  } catch (e) {
    add("时区有效", false, (e as Error).message);
  }

  const secrets = ws.resolve(".kaitu/secrets.json", { internal: true });
  if (!existsSync(secrets)) add("密钥文件", false, "缺少 .kaitu/secrets.json");
  else if (!isWindows) {
    const mode = statSync(secrets).mode & 0o777;
    add(
      "密钥文件权限为 600",
      mode === 0o600,
      mode === 0o600 ? undefined : `当前为 ${mode.toString(8)}，运行 chmod 600 ${secrets}`,
    );
  }

  if (!hasHistory(ws)) add("版本历史已启用", false, "缺少版本库");
  else {
    add("版本历史已启用", true, historyDirectory(ws));
    const own = userOwnsGitignore(ws);
    const ignoreFile = own ? historyExcludeFile(ws) : ws.resolve(".gitignore");
    const ignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, "utf8") : "";
    const notIgnored = NEVER_TRACK.filter((p) => !ignore.split("\n").includes(p));
    add(
      "密钥与索引不进版本历史",
      notIgnored.length === 0,
      notIgnored.length
        ? `${own ? "版本库排除规则" : ".gitignore"} 缺少：${notIgnored.join("、")}`
        : undefined,
    );
    const leaked = [];
    for (const p of [".kaitu/secrets.json", ".kaitu/index.sqlite"])
      if (await isTracked(ws, p)) leaked.push(p);
    if (leaked.length) add("版本历史中没有密钥", false, `已被记录：${leaked.join("、")}`);
  }

  try {
    const investments = new Set(listInvestments(ws).map((item) => item.ref));
    const dangling: string[] = [];
    for (const ref of listRecordTypes(ws)) {
      for (const record of readRecords(ws, ref.type)) {
        const refs = [
          investmentOf(record),
          ...(ref.type === "phase" && Array.isArray(record.investments) ? record.investments : []),
        ];
        for (const investment of refs)
          if (investment && !investments.has(String(investment)))
            dangling.push(`${ref.type}:${record.id} → ${investment}`);
      }
    }
    for (const note of inboxNotes(ws)) {
      const investment = investmentOf(note);
      if (investment && !investments.has(investment)) dangling.push(`${note.path} → ${investment}`);
    }
    add("投入引用有效", !dangling.length, dangling.length ? dangling.join("、") : undefined);
  } catch (error) {
    add("投入引用有效", false, (error as Error).message);
  }

  const { conflicts } = syncInventory(ws.root);
  add("无同步冲突副本", !conflicts.length, conflicts.length ? conflicts.join("、") : undefined, conflicts);
  return finish(true);
}
