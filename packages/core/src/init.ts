import { randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { writeAgentsMd } from "./agents-md.js";
import { templateDir } from "./assets.js";
import { KaituError } from "./errors.js";
import { readHandoffs } from "./handoffs.js";
import { ensureHistory, snapshot } from "./history.js";
import { localStateRoot } from "./local-state.js";
import { listMemories, rewriteMemoryIndex } from "./memory.js";
import { findRecordType, listModules, recordFilePattern } from "./modules.js";
import { addRecords } from "./records.js";
import { populateSample } from "./sample.js";
import { setStateBinding } from "./state-binding.js";
import { isICloudPath, isSyncFolderPath } from "./sync-location.js";
import { templateVersion } from "./template-version.js";
import { assertTimeZone, isoInZone } from "./time.js";
import { Workspace } from "./workspace.js";

export const CONFIG_VERSION = 1;

/** 模板之外还要建的空目录（git 不保存空目录，所以不放进模板）。 */
const EMPTY_DIRS = [
  "me/reports",
  "me/data/tasks",
  "health/data/labs",
  "health/files",
  "feed/digests",
  "reviews/daily",
  "reviews/weekly",
  "reviews/monthly",
  "chats",
  "inbox/agents",
  "handoffs/daily",
  "handoffs/archive",
  "inbox/health",
  ".kaitu/cache",
];

export interface InitOptions {
  sample?: boolean;
  timeZone?: string;
  now?: Date;
}

export async function initWorkspace(root: string, opts: InitOptions = {}): Promise<Workspace> {
  if (existsSync(join(root, ".kaitu", "config.json"))) {
    throw new KaituError(`${root} 已经是开图工作区`, "ALREADY_INITIALIZED");
  }
  // 用纯 Git 模板建的记忆仓库（根目录有 kaitu-backup.json）可以直接接管：只补缺的文件，已有的一律不动。
  const adopt = existsSync(join(root, "kaitu-backup.json"));
  if (!adopt && existsSync(root) && readdirSync(root).some((n) => n !== ".DS_Store")) {
    throw new KaituError(`${root} 不是空目录，换一个位置或先清空`, "NOT_EMPTY");
  }
  // 接管的文件夹没写作息规则时，按本机时区补一份，不套用模板的默认时区。
  const keepRules = adopt && existsSync(join(root, "me", "rules.md"));
  const tz = opts.timeZone ?? (adopt ? Intl.DateTimeFormat().resolvedOptions().timeZone : "Asia/Shanghai");
  assertTimeZone(tz);
  const now = opts.now ?? new Date();

  mkdirSync(root, { recursive: true });
  // 建在同步盘里时，版本库和密钥从一开始就放本机，config 记下 state_dir，另一台电脑打开也一样。
  const stateDir =
    isSyncFolderPath(root) && !isICloudPath(root) ? join(localStateRoot(), randomUUID()) : undefined;
  if (stateDir) setStateBinding(root, stateDir, "drive");
  const template = templateDir();
  cpSync(template, root, {
    recursive: true,
    force: !adopt,
    // 模板的 .gitignore 不同步手机和收件箱文件，不能放进要推到 GitHub 的仓库。
    filter: (src) => !adopt || src !== join(template, ".gitignore"),
  });
  const ws = new Workspace(root);
  for (const d of EMPTY_DIRS) mkdirSync(ws.resolve(d, { internal: true }), { recursive: true });

  if (tz !== "Asia/Shanghai" && !keepRules) {
    const text = ws.readText("me/rules.md");
    const end = text.indexOf("\n---", 4);
    const doc = parseDocument(text.slice(4, end).trim());
    doc.set("timezone", tz);
    ws.writeText("me/rules.md", `---\n${doc.toString().trimEnd()}${text.slice(end)}`);
  }

  ws.writeJson(
    ".kaitu/config.json",
    {
      version: CONFIG_VERSION,
      template_version: templateVersion(),
      created: isoInZone(now, tz),
      modules: listModules(ws).map((m) => m.dir),
      sources: {},
      ...(stateDir ? { state_dir: stateDir } : {}),
    },
    { internal: true },
  );
  ws.writeJson(".kaitu/secrets.json", {}, { internal: true, mode: 0o600 });
  chmodSync(ws.resolve(".kaitu/secrets.json", { internal: true }), 0o600);
  writeAgentsMd(ws);
  if (adopt) {
    proposeHandoffSteps(ws, now);
    refreshMemoryIndex(ws);
  }

  await ensureHistory(ws);
  await snapshot(ws, "初始化开图工作区", now);
  if (opts.sample) await populateSample(ws, now);
  return ws;
}

/**
 * 文件夹指南建的记忆索引只到建库那天，之后新建的记忆和纠正都不在里面，接管时按条目重建。
 * 有读不出的文件（云盘还没下载的占位文件、冲突副本）时不动它：那一条可能就在索引里。
 */
function refreshMemoryIndex(ws: Workspace): void {
  if (!ws.exists("memory")) return;
  const entries = new Set(listMemories(ws, { includeArchived: true }).map((memory) => memory.file));
  const files = readdirSync(ws.resolve("memory")).filter(
    (name) => !["MEMORY.md", ".DS_Store", ".gitkeep"].includes(name),
  );
  if (entries.size && files.every((name) => entries.has(name))) rewriteMemoryIndex(ws);
}

/** 接管的文件夹还没有待办时，最新交接里的「当前下一步」作为建议出现在今天，由用户采纳或忽略。 */
function proposeHandoffSteps(ws: Workspace, now: Date): void {
  const latest = readHandoffs(ws)[0];
  if (!latest?.steps.length) return;
  // 任务目录里有任何文件（包括云盘还没下载的占位文件）就不补：读不出来不等于没有。
  const { dir } = recordFilePattern(findRecordType(ws, "task"));
  if (
    ws.exists(dir) &&
    readdirSync(ws.resolve(dir)).some((name) => name !== ".gitkeep" && name !== ".DS_Store")
  )
    return;
  addRecords(
    ws,
    "task",
    latest.steps.map((title) => ({ title, source: latest.file })),
    { by: "agent", now },
  );
}
