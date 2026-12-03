import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, posix, sep } from "node:path";
import { agentPathResolver } from "./agent-file-policy.js";
import { publicRecords } from "./agent-tools.js";
import { AI_NETWORK_RULES } from "./ai-instructions.js";
import { templateDir } from "./assets.js";
import { normalizeNow } from "./doc-input.js";
import { agentReadFilter } from "./exposure.js";
import { parseFrontmatter, stringifyFrontmatter } from "./frontmatter.js";
import { readHandoffs } from "./handoffs.js";
import { historyNeedsRetry } from "./history.js";
import { listRecordTypes, recordFilePattern } from "./modules.js";
import {
  type ProjectionManifest,
  projectionDay,
  projectionExpiry,
  projectionFingerprint,
  projectionManifest,
  projectionUnchanged,
  readProjection,
  writeProjection,
} from "./projection-cache.js";
import { readRecords } from "./records.js";
import { containsKey } from "./redact.js";
import { schemas } from "./schema.js";
import { readStatus, summarizeStatus, workoutSessions } from "./status.js";
import { syncMode } from "./sync-location.js";
import { deadlinePassed, tasksForToday } from "./tasks.js";
import { templateOutdated } from "./template-version.js";
import { displayLocalTime, localDate, shiftDate, timeZoneNotice } from "./time.js";
import { readWorkbench } from "./workbench.js";
import { workspaceBackupEnabled } from "./workspace-backup.js";
import type { Workspace } from "./workspace.js";

export function renderAgentReadme(page: UserPage): string {
  return `# 开图云端 Agent：任务入口

${userPageLine(page)}

按根目录 \`AGENTS.md\` 的路由选择当前任务，只读相关摘要、技能和必要格式；外部 Agent 从文件读取入口。接续任务才读相关交接，整理员按 \`ORGANIZER.md\` 执行。

## 投递与结果

在 \`inbox/agents/<agent>-<唯一时间>.records.jsonl\` 新建文件，每行一个带 type 的对象，以换行结束。类型从相关模块的 module.json.records 查，字段与示例按类型读 \`RECORDS.md\` 的相关类型；其他收件箱格式见 \`RECORDS.md\`。
原始文字用唯一的 \`*.note.md\`：它保存原文，后续如何记由用户决定。放进收件箱只能说「已投递」；原文保存与餐食入账分别核对，只有处理结果和记录回读才能确认餐食已保存。不要重复投递同一餐来试探是否入账。
本机工作台或 \`kaitu inbox process\` 处理文件，成功原件归档到 \`inbox/processed/YYYY-MM-DD/\`，错误部分附原因保存在 \`inbox/notes/YYYY-MM-DD/\`。

## 写入边界

- 只交新文件，不建收件箱子目录、不改已有文件，包括各模块与项目的 STATUS.md、log.md；进展和下一步写进交接，整理员按 ORGANIZER.md 合并。项目链接目录只读。
- 时间用 ISO 8601 带偏移，按用户当前所在地的时间写；不知道所在地就用 \`me/rules.md\` 的 timezone，没有它才用运行环境的时区，不要猜。「明天」「下午」这类说法按同一个时区换算。
- 档案、偏好、目标、规则保留原内容，建议交到收件箱；用户明确授权的修改按确认范围执行。收件箱不接受删除、恢复、规则或目标修改。
- 日程建议等待用户确认；敏感记忆须用户明确要求。记忆替换只交 replaces 候选，用户确认前保留旧条。
- \`.kaitu/\`、版本库、密钥由程序管理。RECORDS.md、ORGANIZER.md、AGENT-README.md、AGENTS.md 与 OVERVIEW.md 由本机维护；USER.md 与手机文件只由整理员按 ORGANIZER.md 更新。
- 密钥保留在本机，不写入投递文件或日志。健康只做记录、趋势与提醒。

${AI_NETWORK_RULES}

## 完成后交接

新建 \`handoffs/<YYYYMMDDTHHMM>-<agent>.md\`，frontmatter 写 agent、带时区的 at；接续已有交接时可写 follows 路径。正文写「做了什么」「当前下一步」「未决 / 需要用户」，列实际投递路径和已核对结果；下一步保留该任务的完整清单。接续同一任务的多份交接保留各方未完成项，不把无关项目加入读取清单。
`;
}

let organizer: string | undefined;

export function renderOrganizer(): string {
  organizer ??= readFileSync(join(templateDir(), "ORGANIZER.md"), "utf8");
  return organizer;
}

function recentHandoffs(ws: Workspace) {
  return readHandoffs(ws)
    .slice(0, 3)
    .map(({ steps, ...handoff }) => ({ ...handoff, next: steps[0] ?? "待补" }));
}

const userPageEnd = "用户近况到此结束";
const userPageLimit = 1500;

export type UserPage = {
  state: "ok" | "stale" | "invalid" | "missing";
  organizer?: string;
  date?: string;
  problems: string[];
};

const dataEnd = String.raw`\.(?:md|jsonl?)(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])`;
const fileEnd = String.raw`\.[A-Za-z0-9]{1,10}(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])`;
const stops = String.raw`\s\x60'"<>()（）【】「」『』《》、，。；：！？,;!?|`;
const escapeName = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dataFile = /\.(?:md|jsonl?)$/i;

/**
 * 近况里引用的路径，统一成工作区相对路径：反引号里的整段、以现有顶层目录开头的文件或目录（含中文、任意扩展名）、
 * 根目录现有的文件名，以及其余 ASCII 的 Markdown / JSON 路径。
 */
function citedPaths(ws: Workspace, body: string, canRead: (path: string) => boolean): Set<string> {
  const paths = new Set<string>();
  const add = (path: string) => paths.add(posix.normalize(path).replace(/(.)\/$/, "$1"));
  const exists = (path: string) => {
    try {
      return ws.exists(path);
    } catch {
      return false;
    }
  };
  const entries = readdirSync(ws.root, { withFileTypes: true });
  const names = (keep: (entry: (typeof entries)[number]) => boolean) =>
    entries.filter(keep).map((entry) => escapeName(entry.name));
  const dirs = names((entry) => entry.isDirectory() || entry.isSymbolicLink());
  const files = names((entry) => !entry.isDirectory());
  const top = dirs.length ? `(?:\\./)?(?:${dirs.join("|")})/` : undefined;
  let rest = body.replace(/\\/g, "/").replace(/`([^`\n]+)`/g, (_, value: string) => {
    // #片段、?查询和 :行号指向的还是同一个文件。
    const path = value.trim().replace(/(?:[#?].*|:\d+(?::\d+)?)$/, "");
    const cited =
      !path.includes("://") &&
      !/[、，。；：！？,;|]/.test(path) &&
      (path.includes("/")
        ? (top && new RegExp(`^${top}`, "iu").test(path)) || dataFile.test(path)
        : /^[^\s:*?"<>]+$/.test(path) && (dataFile.test(path) || exists(path) || !canRead(path)));
    if (!cited) return ` ${value} `;
    add(path);
    return " ";
  });
  // 没有扩展名的末段紧挨着中文正文时（「见 health/data里」），在字母与汉字交界处断开。
  const proseEnd = (path: string) =>
    /\.[A-Za-z0-9]{1,10}$/.test(path) || exists(path)
      ? path
      : (/^(.*\/[A-Za-z0-9_.-]+)\P{ASCII}[^/]*$/u.exec(path)?.[1] ?? path);
  const scan = (pattern: string, toPath = (path: string) => path) => {
    rest = rest.replace(new RegExp(`(?<![A-Za-z0-9_./-])(${pattern})`, "giu"), (_, path: string) => {
      add(toPath(path));
      return " ";
    });
  };
  if (top) scan(`${top}(?:[^${stops}/]+/)*(?:[^${stops}/]+?${fileEnd}|[^${stops}/]+)?`, proseEnd);
  if (files.length) scan(`(?:\\./)?(?:${files.join("|")})(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])`);
  for (const match of rest.matchAll(
    new RegExp(`(?<![\\w./-])((?:\\./)?(?:[\\w.-]+/)*[\\w.-]+${dataEnd})`, "g"),
  ))
    add(match[1] as string);
  return paths;
}

/** 以 / 开头的两段以上路径或带扩展名的文件、~/、盘符与 UNC；前面紧挨文字、点或斜杠的（早/午/晚、./、https://）不算。 */
const absolutePath =
  /(?<![\p{L}\p{N}_.~:/\\-])(?:~[/\\]|[A-Za-z]:[/\\]|\\\\[^\s/\\]+[/\\]|\/[^\s/`'"<>()（）]+(?:\/|\.[A-Za-z0-9]{1,10}(?![A-Za-z0-9])))/u;

/** 健康模块的原始记录与附件：按 module.json 找到模块的实际目录，挡住 files、记录所在的子目录和直接放在模块目录下的记录文件。 */
function rawHealthCheck(ws: Workspace) {
  const roots = new Set(["health/data", "health/files"]);
  const files: { dir: string; match: RegExp }[] = [];
  for (const ref of listRecordTypes(ws)) {
    if (ref.module.def.id !== "health") continue;
    const { dir } = ref.module;
    roots.add(`${dir}/files`.toLowerCase());
    const [first, rest] = ref.def.path.split(/\/(.*)/s);
    if (rest !== undefined) roots.add(`${dir}/${first}`.toLowerCase());
    else files.push({ dir: dir.toLowerCase(), match: recordFilePattern(ref).match });
  }
  return (path: string) => {
    const lower = path.toLowerCase();
    return (
      [...roots].some((root) => lower === root || lower.startsWith(`${root}/`)) ||
      files.some(({ dir, match }) => posix.dirname(lower) === dir && match.test(posix.basename(path)))
    );
  };
}

/** 整理员写的一页近况：只在这里核对一次，读者按 AGENT-README 的结论决定读它还是读正本。字数与结尾只看正文，其余连 frontmatter 一起查。 */
function checkUserPage(ws: Workspace, body: string, text: string): string[] {
  const problems: string[] = [];
  const size = [...body.trim()].length;
  if (size > userPageLimit) problems.push(`超过 ${userPageLimit} 字（${size} 字）`);
  if (!body.includes(userPageEnd)) problems.push("缺少结尾一行，可能没写完");
  if (absolutePath.test(text)) problems.push("写了本机绝对路径");
  if (containsKey(text)) problems.push("写了密钥");
  const canRead = agentReadFilter(ws, { id: "handover", finance: false });
  const physical = agentPathResolver(ws.root);
  const rawHealth = rawHealthCheck(ws);
  for (const path of citedPaths(ws, text, canRead)) {
    let real: string | undefined;
    try {
      real = physical(path);
    } catch {
      // 越出工作区或指向程序目录。
    }
    if (real === undefined || rawHealth(path) || rawHealth(real) || !canRead(path))
      problems.push(`引用了不对外的 ${path}`);
    else if (!ws.exists(real) && !ws.isUnavailable(path)) problems.push(`引用的 ${path} 不存在`);
  }
  return problems;
}

function userPageSection(body: string): string | undefined {
  const section = body.split(/^## 用户近况[^\S\n]*\r?\n/m)[1];
  return section?.split(/^## /m)[0]?.trim();
}

function judgeUserPage(
  ws: Workspace,
  now: Date,
  organizer: string,
  date: string,
  body: string,
  text: string,
): UserPage {
  const problems = checkUserPage(ws, body, text);
  if (problems.length) return { state: "invalid", organizer, date, problems };
  const fresh = date >= shiftDate(localDate(now, ws.timeZone()), -1);
  return { state: fresh ? "ok" : "stale", organizer, date, problems };
}

export function readUserPage(ws: Workspace, now = new Date()): UserPage {
  if (!ws.exists("USER.md")) return { state: "missing", problems: [] };
  let text: string | undefined;
  try {
    text = ws.scanText("USER.md");
  } catch {
    // 权限不够或同名目录占着：近况是可选的，不能挡住工作区打开。
    return { state: "missing", problems: ["无法读取"] };
  }
  if (text === undefined) return { state: "missing", problems: ["还没从云盘下载"] };
  try {
    const { data, body } = parseFrontmatter<{ organizer: string; date: string }>(text);
    if (schemas().builtin("daily.schema.json")(data))
      return judgeUserPage(ws, now, data.organizer, data.date, body, text);
  } catch {
    // 下面按缺 frontmatter 报告。
  }
  return { state: "invalid", problems: ["frontmatter 缺 organizer 或 date"] };
}

/** 电脑开着时，把比 USER.md 新的每日整理里的「用户近况」复制过去；只能新建文件的整理员靠它更新。 */
function prepareUserPage(ws: Workspace, now: Date, daily: ReturnType<typeof latestDaily>) {
  const current = readUserPage(ws, now);
  const section = daily && userPageSection(daily.body);
  // 在但读不到的 USER.md（云盘占位、读不了）写不进去，照实报告，不宣称已复制。
  const unreadable = current.state === "missing" && current.problems.length > 0;
  if (
    !daily ||
    section === undefined ||
    unreadable ||
    (current.date !== undefined && current.date >= daily.date)
  )
    return { page: current };
  const body = `# 用户近况\n\n${section.replace(/^###(?=[^\S\n])/gm, "##")}\n`;
  const text = stringifyFrontmatter({ organizer: daily.organizer, date: daily.date }, body);
  const page = judgeUserPage(ws, now, daily.organizer, daily.date, body, text);
  if (page.state === "invalid")
    return { page: { ...page, problems: page.problems.map((problem) => `${daily.file}：${problem}`) } };
  return { page, text };
}

export function userPageLine(page: UserPage): string {
  if (page.state === "ok")
    return `先读 \`USER.md\`：${page.organizer} 在 ${page.date} 写的用户近况，电脑已核对。`;
  if (page.state === "stale")
    return `先读 \`USER.md\`：${page.organizer} 在 ${page.date} 写的，已超过一天，读后用最新每日整理和 \`NOW.md\` 核对。`;
  const reason =
    page.state === "missing" && !page.problems.length
      ? "还没有整理员写的 `USER.md`"
      : `\`USER.md\` 未通过核对（${page.problems.join("；")}）`;
  return `${reason}：改读 \`me/goals.json\`、\`me/profile.md\` 与 \`memory/MEMORY.md\`。`;
}

export function latestDaily(ws: Workspace) {
  if (!ws.exists("handoffs/daily")) return;
  const entries: { file: string; date: string; organizer: string; body: string }[] = [];
  for (const entry of readdirSync(ws.resolve("handoffs/daily"), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = `handoffs/daily/${entry.name}`;
    if (ws.scanText(file) === undefined) continue;
    try {
      const { data, body } = parseFrontmatter<{ organizer: string; date: string }>(ws.readText(file));
      if (schemas().builtin("daily.schema.json")(data)) {
        entries.push({ file, date: data.date, organizer: data.organizer, body });
      }
    } catch {
      // 格式错误交给 validate 报告，不阻断现状刷新。
    }
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date) || b.file.localeCompare(a.file))[0];
}

const deferred = new WeakMap<Workspace, number>();

export function overviewDeferred(ws: Workspace): boolean {
  return (deferred.get(ws) ?? 0) > 0;
}

/** 界面进程里写入后不再同步刷新现状，由文件监听在后台刷新。 */
export function holdOverview(ws: Workspace): void {
  deferred.set(ws, (deferred.get(ws) ?? 0) + 1);
}

export async function batchOverview<T>(ws: Workspace, operation: () => Promise<T>): Promise<T> {
  deferred.set(ws, (deferred.get(ws) ?? 0) + 1);
  try {
    return await operation();
  } finally {
    deferred.set(ws, (deferred.get(ws) ?? 1) - 1);
    if (!overviewDeferred(ws)) refreshOverview(ws);
  }
}

function renderTasks(tasks: ReturnType<typeof readStatus>["tasks"], timeZone: string) {
  const display = (value: string) => displayLocalTime(value, timeZone);
  const lines = ["", "## 待办与提醒", ""];
  for (const task of tasks) {
    const tags = [
      task.overdue && "已过期",
      task.dueToday && "今天到期",
      task.remindToday && "今天提醒",
    ].filter(Boolean);
    lines.push(
      `- ${task.title}（${tags.join(" / ")}）${task.due ? ` 截止：${display(task.due)}` : ""}${task.remind_at ? ` 提醒：${display(task.remind_at)}` : ""}`,
    );
  }
  if (!tasks.length) lines.push("今天没有到期或提醒的待办，也没有过期项。");
  return lines;
}

/** Store rendered sections alongside their validated inputs. A workout write only replaces the count. */
function renderStatus(ws: Workspace, now: Date, data: ReturnType<typeof readStatus>) {
  const timeZone = ws.timeZone();
  const display = (value: string) => displayLocalTime(value, timeZone);
  const lines: string[] = [
    `待确认建议：${data.now.pending}`,
    `${data.inboxNotes} 条待整理笔记`,
    "",
    `## 今天（${timeZone}）`,
    "",
  ];
  for (const block of data.now.blocks) {
    lines.push(`- ${block.start ?? ""}–${block.end ?? ""} ${block.title}（${block.kind} / ${block.status}）`);
  }
  if (!data.now.blocks.length) lines.push("暂无安排。");
  if (data.now.date && data.now.date !== data.today) {
    // 过期计划仍是接力证据，明确标出日期，避免把它混入今天或在更新时丢掉变化。
    try {
      const plan = normalizeNow(parseFrontmatter(ws.readText("NOW.md")).data) as {
        date: string;
        blocks: { start?: string; end?: string; title: string; status: string }[];
      };
      lines.push(
        "",
        `## ${plan.date < data.today ? "历史计划 · 已过期" : "后续计划 · 未到日期"}（${plan.date}）`,
        "",
      );
      for (const block of plan.blocks)
        if (block && typeof block.title === "string")
          lines.push(`- ${block.start ?? ""}–${block.end ?? ""} ${block.title}（${block.status}）`);
    } catch {
      // 格式问题已由 readStatus 的 warnings 报告。
    }
  }
  lines.push("", "## 最新每日整理", "");
  const plan = lines.join("\n");
  lines.length = 0;
  lines.push("", "## 最近交接", "");
  const handoffs = recentHandoffs(ws);
  for (const handoff of handoffs) {
    lines.push(`- ${handoff.agent} · ${display(handoff.at)} · 下一步：${handoff.next}（${handoff.file}）`);
  }
  if (!handoffs.length) lines.push("暂无交接记录。");
  const handoffsText = lines.join("\n");
  lines.length = 0;
  const stepLine = (next: { title: string; status: string; due?: string | null }) => {
    const overdue =
      (next.status === "todo" || next.status === "proposed") && deadlinePassed(next.due, data.today, now);
    return `- ${next.title}（${next.status}${overdue ? " / 已过期" : ""}）${next.due ? ` 截止：${display(next.due)}` : ""}`;
  };
  lines.push("", "## 模块进度与下一步", "");
  for (const module of data.modules) {
    lines.push(`### ${module.module}（${module.file}）`, "");
    if (module.progress) {
      const p = module.progress;
      lines.push(`${p.label}：${p.current} / ${p.target} ${p.unit ?? ""}`, "");
    }
    for (const next of module.next ?? []) lines.push(stepLine(next));
    lines.push("");
  }
  lines.push("## 项目", "");
  for (const project of data.projects) {
    lines.push(
      `### ${project.title}（${project.kind === "work" ? "工作" : project.kind === "learning" ? "学习" : "个人"} / ${project.stage}）`,
      "",
      `近 7 天：字数变化 ${project.recent7.words ?? "待补"}；${project.recent7.commits} 次提交`,
      `最近进展：${project.lastLogDate ?? "待补"}`,
    );
    for (const next of project.next) lines.push(stepLine(next));
    lines.push("");
  }
  return {
    today: data.today,
    plan,
    handoffs: handoffsText,
    tasks: renderTasks(data.tasks, timeZone),
    projects: lines.join("\n"),
    recent7: data.recent7,
    warnings: data.warnings,
  };
}

type OverviewRecordType = "workout" | "task";
type RecordInputs = Partial<Record<OverviewRecordType, ProjectionManifest>>;
type CachedStatus = {
  status: ReturnType<typeof renderStatus>;
  since: number;
  outdated: boolean;
  records: RecordInputs;
};

/** Only detach existing monthly files in the built-in exclusive record directories. Keep the directory
 * itself in the shared manifest: additions, replacements, permission and layout changes get a full read. */
function recordInputs(ws: Workspace, manifest: ProjectionManifest): RecordInputs {
  const refs = listRecordTypes(ws);
  const result: RecordInputs = {};
  for (const [type, dir] of [
    ["workout", "health/data/workouts"],
    ["task", "me/data/tasks"],
  ] as const) {
    const matches = refs.filter((ref) => ref.type === type);
    if (matches.length !== 1) continue;
    const ref = matches[0];
    if (!ref) continue;
    const pattern = recordFilePattern(ref);
    if (pattern.dir !== dir || refs.some((other) => other !== ref && recordFilePattern(other).dir === dir))
      continue;
    const absolute = ws.resolve(dir);
    result[type] = manifest.filter(
      ([path]) => dirname(path) === absolute && pattern.match.test(basename(path)),
    );
  }
  return result;
}

/** Reuse the expensive status section only while its local source files and time window still match. */
function overviewStatus(ws: Workspace, now: Date) {
  if (syncMode(ws.root) !== "local" || historyNeedsRetry(ws) || ws.pendingDownloads().length)
    return renderStatus(ws, now, readStatus(ws, now, true));
  const input = { root: ws.root, state: dirname(ws.resolve(".kaitu/cache", { internal: true })) };
  const zone = ws.timeZone();
  const outdated = templateOutdated(ws);
  const key = "overview-status-v2";
  const hit = readProjection<CachedStatus>(input, key, now);
  if (hit && hit.value.outdated === outdated && hit.timeZone === zone && hit.value.since <= now.getTime()) {
    const status = hit.value.status;
    const records = hit.value.records;
    let expires = hit.expires;
    try {
      let changed = false;
      for (const type of ["workout", "task"] as const) {
        const previous = records[type];
        if (!previous || projectionUnchanged(input, previous)) continue;
        const current: ProjectionManifest = previous.map(([path]) => [path, projectionFingerprint(path)]);
        if (current.some(([path]) => lstatSync(path).isSymbolicLink())) throw new Error("linked record");
        // Read all revisions of this type, including corrections and deletions from older months.
        const options = type === "workout" ? { from: status.recent7.from, to: status.today } : {};
        const rows = publicRecords(ws, type, readRecords(ws, type, options));
        if (type === "workout") status.recent7.workouts = workoutSessions(rows, zone).length;
        else {
          status.tasks = renderTasks(tasksForToday(rows, zone, now), zone);
          const next = projectionExpiry(rows, new Date(now.getTime() - 1));
          if (next !== null) expires = Math.min(expires ?? next, next);
        }
        records[type] = current;
        changed = true;
      }
      if (!changed) return status;
      if (
        Object.values(records).every((group) => projectionUnchanged(input, group)) &&
        projectionUnchanged(input, hit.manifest) &&
        !ws.pendingDownloads().length
      ) {
        writeProjection(input, key, {
          ...hit,
          expires,
          value: { status, records, outdated, since: now.getTime() },
        });
        return status;
      }
    } catch {
      // The ordinary reader produces the complete warnings for malformed, missing or inaccessible records.
    }
  }
  let before: ReturnType<typeof projectionManifest> | undefined;
  try {
    // The summary reader omits memories and chats; the live USER.md check still validates its cited paths.
    // A linked directory could expose those files via a module, so skip caching linked layouts.
    const skipped = ["memory", "chats"].map((name) => join(ws.root, name));
    const manifest = projectionManifest(input).filter(
      ([path]) => !skipped.some((dir) => path === dir || path.startsWith(dir + sep)),
    );
    if (!manifest.some(([path]) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()))
      before = manifest;
  } catch {
    // Unavailable cache metadata must not prevent reading the source documents.
  }
  const source = readWorkbench(ws, now, true, true);
  const summary = summarizeStatus(source);
  const status = renderStatus(ws, now, summary);
  try {
    if (before && status.warnings.length === Number(outdated) && projectionUnchanged(input, before)) {
      // Include the input rows: future project metrics have already been filtered out of status.
      const expires = projectionExpiry(
        [source.records.project_metric, source.records.task, summary.modules, summary.projects],
        new Date(now.getTime() - 1),
      );
      const records = recordInputs(ws, before);
      const detached = new Set(
        Object.values(records)
          .flat()
          .map(([path]) => path),
      );
      writeProjection(input, key, {
        value: { status, since: now.getTime(), outdated, records },
        manifest: before.filter(([path]) => !detached.has(path)),
        timeZone: zone,
        day: projectionDay(now, zone),
        expires,
      });
    }
  } catch {
    // The status remains usable when the optional local cache cannot be published.
  }
  return status;
}

export function prepareOverview(ws: Workspace, now = new Date()) {
  const documents: { file: string; text: string; previous: string | undefined }[] = [];
  const result = { root: ws.root, documents };
  function put(file: string, text: string) {
    const exists = ws.exists(file);
    const previous = exists ? ws.scanText(file) : undefined;
    if (exists && previous === undefined) return;
    if (text !== previous) documents.push({ file, text, previous });
  }
  if (!ws.exists(".kaitu/config.json") || !ws.exists("NOW.md") || !ws.exists("me/rules.md")) return result;
  if ([".kaitu/config.json", "NOW.md", "me/rules.md"].some((file) => ws.scanText(file) === undefined))
    return result;
  const data = overviewStatus(ws, now);
  const timeZone = ws.timeZone();
  const lines = [
    `# 开图现状 · ${data.today}`,
    "",
    `生成时间：${now.toISOString()}`,
    "",
    timeZoneNotice(timeZone, now),
    "",
    data.plan,
  ];
  const daily = latestDaily(ws);
  lines.push(daily ? `- ${daily.date}（${daily.file}）` : "暂无每日整理。");
  const user = prepareUserPage(ws, now, daily);
  lines.push(`- ${userPageLine(user.page)}`);
  lines.push(data.handoffs, ...data.tasks, data.projects);
  const r = data.recent7;
  lines.push(
    "## 最近 7 天",
    "",
    `${r.from} 至 ${r.to}`,
    "",
    `- 训练：${r.workouts} 次`,
    `- 日均睡眠：${r.averageSleepHours?.toFixed(1) ?? "待补"} 小时`,
    `- 日均蛋白质：${r.averageProteinG?.toFixed(1) ?? "待补"} g`,
    `- 最新体重：${r.latestWeight ? `${r.latestWeight.value} ${r.latestWeight.unit ?? "kg"}（${r.latestWeight.ts}）` : "待补"}`,
    ...data.warnings.map((warning) => `- ${typeof warning === "string" ? warning : warning.message}`),
    "",
  );
  // 接力说明与整理规则随版本维护，GitHub 与同步盘使用同一份入口。
  if (user.text) put("USER.md", user.text);
  if (syncMode(ws.root) === "drive" || workspaceBackupEnabled(ws))
    put("AGENT-README.md", renderAgentReadme(user.page));
  put("ORGANIZER.md", renderOrganizer());
  const text = lines.join("\n");
  // 内容不变时保留原生成时间，避免派生文件持续改动。
  const withoutTime = (value: string) => value.replace(/^生成时间：.*$/m, "");
  if (!ws.exists("OVERVIEW.md") || withoutTime(ws.scanText("OVERVIEW.md") ?? "") !== withoutTime(text)) {
    put("OVERVIEW.md", text);
  }
  return result;
}

export function publishOverview(ws: Workspace, prepared: ReturnType<typeof prepareOverview>): boolean {
  if (prepared.root !== ws.root) return false;
  for (const { file, previous } of prepared.documents) {
    if ((ws.exists(file) ? ws.scanText(file) : undefined) !== previous) return false;
  }
  for (const { file, text } of prepared.documents) ws.writeText(file, text);
  return true;
}

export function refreshOverview(ws: Workspace, now = new Date()): string[] {
  const prepared = prepareOverview(ws, now);
  return publishOverview(ws, prepared) ? prepared.documents.map(({ file }) => file) : [];
}
