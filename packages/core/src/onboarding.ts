import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { templateDir } from "./assets.js";
import type { CalendarSubscription } from "./calendar.js";
import { type ImportResult, listChatFiles, readChat } from "./chats.js";
import { normalizeStatus } from "./doc-input.js";
import { localStateRoot } from "./drive.js";
import { KaituError } from "./errors.js";
import { writeExploration } from "./exploration.js";
import { parseFrontmatter, stringifyFrontmatter } from "./frontmatter.js";
import { type GithubProblem, bindGithub, parseGithubRepo, projectGithub } from "./github.js";
import { batchSnapshot, history, snapshot } from "./history.js";
import type { BatchImportResult } from "./importers/batch.js";
import {
  archiveInboxNote,
  captureNote,
  findCaptureNote,
  isCaptureSource,
  noteMetadata,
} from "./inbox-notes.js";
import { type Locale, type Preferences, normalizeLocale, pick, readPreferences } from "./locale.js";
import {
  type Memory,
  type MemoryInput,
  type MemoryType,
  importMemories,
  listMemories,
  normalizedMemory,
} from "./memory.js";
import { listModules, listRecordTypes } from "./modules.js";
import { ONBOARDING_EN } from "./onboarding-en.js";
import { type GoalOrigin, noteLine, upsertGoal } from "./plans.js";
import {
  type ProjectInput,
  type ProjectStatus,
  createProject,
  listProjects,
  projectDirectory,
} from "./projects.js";
import { readRecords, updateRecord } from "./records.js";
import { schemas } from "./schema.js";
import { syncMode } from "./sync-location.js";
import { type Task, addTask, listTasks } from "./tasks.js";
import { isoInZone, localDate } from "./time.js";
import {
  type FileImportSource,
  type ImportSource,
  discardUpload,
  importSources,
  importUpload,
  stageUpload,
} from "./ui-imports.js";
import { ulid } from "./ulid.js";
import { type Goal, type ModuleStatus, type TodayPlan, readWorkbenchInputs } from "./workbench.js";
import { workspaceBackupEnabled } from "./workspace-backup.js";
import type { Workspace } from "./workspace.js";

/** 搬来记忆时的类别：中英文标签都认；目标、项目、在考虑的事默认进对应模块，其余进记忆。 */
export type OnboardingTarget = "memory" | "goal" | "project" | "direction";
const CATEGORY_GROUPS = [
  {
    type: "preference",
    zh: "偏好和规则",
    en: "Preferences and rules",
    tags: ["偏好", "指令", "preference", "preferences", "instruction", "instructions"],
  },
  { type: "person", zh: "重要的人", en: "People", tags: ["人物", "person", "people"] },
  { type: "fact", zh: "事实", en: "Facts", tags: ["事实", "fact", "facts"] },
  { type: "decision", zh: "决定", en: "Decisions", tags: ["决定", "决策", "decision", "decisions"] },
  { type: "context", zh: "背景", en: "Background", tags: ["背景", "context", "background"] },
  { type: "context", zh: "工作", en: "Work", tags: ["工作", "work", "job", "career"] },
  {
    type: "context",
    zh: "在做的事",
    en: "Projects",
    tags: ["项目", "project", "projects"],
    target: "project",
  },
  { type: "context", zh: "目标", en: "Goals", tags: ["目标", "goal", "goals"], target: "goal" },
  {
    type: "context",
    zh: "在考虑的事",
    en: "Still deciding",
    tags: ["在考虑", "考虑", "待决定", "considering", "deciding"],
    target: "direction",
  },
  { type: "context", zh: "健康", en: "Health", tags: ["健康", "作息", "health", "routine", "sleep"] },
  { type: "preference", zh: "兴趣", en: "Interests", tags: ["兴趣", "interest", "interests"] },
  { type: "fact", zh: "地点", en: "Places", tags: ["地点", "place", "places", "location"] },
] as const;
function categoryMap(locale: Locale): Record<string, readonly [string, string]> {
  return Object.fromEntries(
    CATEGORY_GROUPS.flatMap((group) =>
      group.tags
        .filter((tag) => (locale === "en") === /^[a-z]/.test(tag))
        .map((tag) => [tag, [group.type, pick(locale, group.zh, group.en)] as const]),
    ),
  );
}

export const ONBOARDING = {
  welcome: {
    title: "让 AI 持续了解你，把想改变的事变成能推进、能查回的个人进度",
    first: "说出想改变的一件事",
  },
  matter: {
    entry: "说出想改变的一件事",
    question: "最近有什么想改变，却一直没推进？",
    examples: [
      { title: "吃饭和训练总坚持不了", text: "我想吃得健康点、每周练三次，但每次坚持不到两周就断了。" },
      {
        title: "不想再做现在的工作又不知道能做什么",
        text: "现在的工作做了四年，越来越没意思，但不知道自己还能做什么。",
      },
      {
        title: "六周内做完作品集",
        text: `我：我想六周内做完作品集，转岗去做产品设计。
ChatGPT：可以先挑 2–3 个最能体现你解决问题能力的项目，每个写清背景、你的决策和结果。
ChatGPT：建议每周固定两个晚上推进，第一周先选项目、列出缺的材料。
我：我手上有 4 个项目，其中「门店排班」那个还缺上线后的数据。
ChatGPT：那可以先选另外两个，排班项目等补到数据再加。`,
      },
    ],
  },
  steps: ["带来一件事", "先管哪些", "接入健康、日历等", "选一个 AI"],
  ais: [
    {
      id: "chatgpt",
      name: "ChatGPT",
      hint: "再到「设置 → 个性化 → 记忆 → 管理」，把列表也复制过来。",
    },
    { id: "claude", name: "Claude", hint: "开了记忆的话，把「设置」里的记忆内容也一起复制过来。" },
    { id: "gemini", name: "Gemini", hint: "把「保存的信息」页面里的内容也一起复制过来。" },
    { id: "doubao", name: "豆包", hint: "开了记忆的话，把设置里的记忆列表也一起复制过来。" },
    { id: "other", name: "其他", hint: "" },
  ],
  prompt: `请把你记住的关于我的所有信息完整列出来，尽量保持原文，不要总结或省略。包括：
1. 你保存的记忆条目
2. 我设置的自定义指令或个性化偏好
3. 你从我们的对话里了解到的我的情况：工作、目标、健康、作息、兴趣、正在做的项目、重要的人
4. 我还没决定、正在考虑的事（比如要不要换工作、换城市）
按下面的格式输出，每条一行，类别从「工作、目标、项目、在考虑、健康、偏好、人物、事实、兴趣、地点」里选：
[类别] 内容 （如果知道记下的时间，写在最后）`,
  categories: categoryMap("zh-CN"),
  starts: [
    {
      id: "me",
      title: "了解自己的现状",
      summary: "把散在各处的情况放在一起，攒一段时间再看变化",
      sources: ["mail"],
      module: "me",
      next: "搬来记忆，补充自己的现状",
    },
    {
      id: "projects",
      title: "推进手上的项目",
      summary: "记下在做的事，AI 帮你盯里程碑和下一步",
      sources: ["projects"],
      module: "projects",
      next: "接上一个项目，写下下一步",
    },
    {
      id: "health",
      title: "吃好、睡好、练好",
      summary: "睡眠、训练、饮食和体检放在一起看",
      sources: ["health"],
      module: "health",
      next: "导入健康数据或记一餐、一次训练",
    },
    {
      id: "finance",
      title: "管好钱",
      summary: "账单、持仓和资产，一眼看到钱去了哪里",
      sources: ["finance", "mail"],
      module: "finance",
      next: "导入账单或持仓",
    },
    {
      id: "calendar",
      title: "把日程排明白",
      summary: "接上日历，AI 每天早上帮你排今天",
      sources: ["calendar"],
      module: "calendar",
      next: "导入日历，安排今天",
    },
    {
      id: "explore",
      title: "想清楚一个方向",
      summary: "比如要不要换城市、换工作，先写问题再慢慢试",
      sources: [],
      module: "explore",
      next: "记下一个想探索的问题",
    },
    {
      id: "news",
      title: "每天看点有用的资讯",
      summary: "只看和你在做的事有关的",
      sources: ["news"],
      module: "feed",
      next: "写下关注方向",
    },
  ],
  sources: [
    {
      id: "calendar",
      title: "日历",
      description: "订阅 Google 日历、iCloud 或 Outlook 的 ICS 地址，自动更新日程。",
      action: "添加日历订阅",
      target: "calendar",
      available: true,
    },
    {
      id: "health",
      title: "Apple 健康",
      description: "iPhone「健康」→ 右上角头像 → 导出所有健康数据，把压缩包导入。",
      action: "选择导出文件",
      target: "import:apple-health",
      available: true,
    },
    {
      id: "finance",
      title: "账单与持仓",
      description: "导入已有适配器支持的账单或持仓 CSV，先预览再确认。",
      action: "选择账单文件",
      target: "finance",
      available: true,
    },
    {
      id: "projects",
      title: "项目",
      description: "接上本机文件夹或 GitHub 仓库，确认后建立项目。",
      action: "选择项目",
      target: "setup:projects",
      available: true,
    },
    {
      id: "mail",
      title: "邮件和聊天",
      description: "在「AI 与连接」里接上邮箱或聊天账号，接收摘录与原文链接。",
      action: "设置邮件和聊天",
      target: "connections",
      available: true,
    },
    {
      id: "news",
      title: "关注方向",
      description: "写几个你关心的方向，比如「独立开发」「东南亚生活」。",
      action: "写下方向",
      target: "setup:news",
      available: true,
    },
  ],
  aiChoices: [
    {
      id: "builtin",
      title: "用开图里的「问问」",
      description: "填一个 AI 服务的 API Key（DeepSeek、OpenAI、Claude、Gemini、Kimi、智谱等都可以）",
      target: "ask",
    },
    {
      id: "mine",
      title: "在原来的 AI 里继续",
      description: "把资料包复制给常用的 AI，再贴回回答继续整理",
      target: "connections",
    },
    { id: "none", title: "先不用 AI", description: "随手记和导入都能用，等你连上再整理", target: "today" },
  ],
  checklist: {
    matter: "带来一件事并采纳第一个下一步",
    memory: "让开图认识你（可选）",
    starts: "选你想先管的事",
    storage: "选资料放哪",
    sources: "接入健康、日历等",
    ai: "选一个 AI 帮你整理",
    plan: "拿到第一份今天计划",
    sourcePrefix: "接上",
    action: "去做",
  },
} as const;

export type OnboardingStart = (typeof ONBOARDING.starts)[number]["id"];
export type OnboardingSource = (typeof ONBOARDING.sources)[number]["id"];
export type OnboardingAi = (typeof ONBOARDING.ais)[number]["id"];
export interface OnboardingChoices {
  seen?: boolean;
  /** true：已确认或关闭位置选择；false：主动选择先写，稍后从今天处理。未参与的工作区不提示。 */
  storage?: boolean;
  starts?: OnboardingStart[];
  skipped?: (OnboardingSource | "memory" | "ai" | "plan")[];
  memoryAi?: OnboardingAi;
  aiChoice?: (typeof ONBOARDING.aiChoices)[number]["id"];
}
export interface LocalOnboardingChoices {
  seenAt?: string;
  storage?: boolean;
  starts?: OnboardingStart[];
  skipped?: (OnboardingSource | "memory" | "ai" | "plan")[];
  memoryAi?: OnboardingAi;
  aiChoice?: "builtin" | "mine" | "none";
}
export interface OnboardingSourceInfo {
  id: string;
  title: string;
  description: string;
  action: string;
  target: string;
  available: boolean;
}
export interface OnboardingContent {
  welcome: { title: string; first: string };
  matter: { entry: string; question: string; examples: readonly { title: string; text: string }[] };
  steps: readonly string[];
  ais: readonly { id: string; name: string; hint: string }[];
  prompt: string;
  categories: Record<string, readonly string[]>;
  starts: readonly {
    id: string;
    title: string;
    summary: string;
    sources: readonly string[];
    module: string;
    next: string;
  }[];
  sources: readonly OnboardingSourceInfo[];
  aiChoices: readonly { id: string; title: string; description: string; target: string }[];
  checklist: {
    storage: string;
    matter: string;
    memory: string;
    starts: string;
    sources: string;
    ai: string;
    plan: string;
    sourcePrefix: string;
    action: string;
  };
}
export function onboardingContent(locale: Locale = "zh-CN"): OnboardingContent {
  return locale === "en" ? { ...ONBOARDING_EN, categories: categoryMap("en") } : ONBOARDING;
}
export interface OnboardingStatus {
  locale: Locale;
  content: OnboardingContent;
  choices: LocalOnboardingChoices | null;
  showGuide: boolean;
  hasUserData: boolean;
  sources: readonly (OnboardingSourceInfo & { done: boolean; skipped: boolean })[];
  next: OnboardingNext | null;
  draft: OnboardingMatter | null;
  checklist: {
    items: {
      id: string;
      title: string;
      done: boolean;
      skipped: boolean;
      action: { kind: string; target: string; label: string };
    }[];
    completed: number;
    total: number;
    progress: number;
    visible: boolean;
  };
}
export interface OnboardingMemoryPreview {
  token: string;
  candidates: MemoryCandidate[];
}
export interface OnboardingMemoryResult {
  /** IDs from the preview that created records, in their original order. */
  savedIds: string[];
  entries: Memory[];
  version: string | null;
  before: string | null;
  skipped: number;
  goals: number;
  projects: number;
  directions: number;
}
export interface OnboardingImportPreview {
  token: string;
  preview: BatchImportResult | ImportResult;
}
export interface OnboardingImportResult {
  result: BatchImportResult | ImportResult;
  before: string | null;
}
export interface OnboardingChoiceResult {
  version: string | null;
  status: OnboardingStatus;
}
export interface OnboardingOptions {
  stateRoot?: string;
  /** 界面语言：决定返回的引导文字与搬入时写下的来源说明。 */
  locale?: Locale;
}

function localDirectory(ws: Workspace, options: OnboardingOptions): string {
  const key = createHash("sha256").update(realpathSync(ws.root)).digest("hex").slice(0, 24);
  return join(options.stateRoot ?? process.env.KAITU_LOCAL_STATE_DIR ?? localStateRoot(), "onboarding", key);
}
function localRead<T>(ws: Workspace, file: string, fallback: T, options: OnboardingOptions): T {
  const path = join(localDirectory(ws, options), file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}
/** Existing onboarding interests, without reading or changing life records. */
export function onboardingModuleChoices(ws: Workspace): string[] {
  const choices = localRead<LocalOnboardingChoices | null>(ws, "choices.json", null, {});
  return (choices?.starts ?? []).flatMap((id) => {
    const module = ONBOARDING.starts.find((item) => item.id === id)?.module;
    return module ? [module] : [];
  });
}

function localWrite(ws: Workspace, file: string, value: unknown, options: OnboardingOptions) {
  const dir = localDirectory(ws, options);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, file);
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}
function aiInfo(ai: unknown) {
  const info = ONBOARDING.ais.find((item) => item.id === ai);
  if (!info) throw new KaituError("请选择记忆来自哪个 AI", "BAD_ARGS");
  return info;
}

export interface MemoryCandidate extends MemoryInput {
  id: string;
  category: string;
  content: string;
  when: string | null;
  raw: boolean;
  original: string;
  /** 确认时默认写到哪里：目标、项目、在考虑的方向，或记忆。 */
  target: OnboardingTarget;
}
const withoutPrefix = (line: string) => line.replace(/^(?:[-*+]\s+|\d+[.)、]\s*)/, "").trim();
/** 行尾括号只有像日期时才当作「记下的时间」；「（优先 macOS）」这类条件留在正文里。 */
const WHEN = new RegExp(
  `^(?:(?:记于|记下于|记录于|更新于|截至|约|大约|as of|recorded|saved|noted|updated|around|since)\\s*)?(?:${[
    "\\d{4}(?:[-/.年]\\d{1,2}(?:[-/.月]\\d{1,2}[日号]?)?月?)?年?",
    "\\d{1,2}月(?:\\d{1,2}[日号])?",
    "去年|今年|前年|明年|年初|年中|年底|上个?月|这个?月|本月|下个?月|上周|这周|本周|下周|昨天|今天|前天|最近|刚刚|近期",
    "\\d+\\s*(?:天|周|个月|年)前",
    "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?(?:\\s+\\d{1,2},?)?(?:\\s+\\d{4})?",
    "(?:last|this|next)\\s+(?:week|month|year)",
    "\\d+\\s+(?:days?|weeks?|months?|years?)\\s+ago",
    "recently|today|yesterday",
  ].join("|")})$`,
  "i",
);
const onboardingTargets = ["memory", "goal", "project", "direction"] as const;
// 有的 AI 复制出来的回答没有换行，多条挤在一行里；在每个已知类别标签前断开。
// 标签可紧贴上一段正文；分隔标点在解析各段时移除，正文里的标点保留。
const INLINE_TAG = new RegExp(
  `(?<=.)\\s*(?=[[【](?:${CATEGORY_GROUPS.flatMap((group) => group.tags).join("|")})[\\]】])`,
  "gi",
);

export function parseMemoryPaste(
  text: string,
  existing: readonly Pick<MemoryInput, "text">[] = [],
  locale: Locale = "zh-CN",
): MemoryCandidate[] {
  if (typeof text !== "string") throw new KaituError("请粘贴记忆文本", "BAD_ARGS");
  // 已有记忆只和要记成记忆的条目去重：同样的话也可以设为目标、项目或方向。
  const known = new Set(existing.map((entry) => withoutPrefix(entry.text.trim())));
  const seen = new Set<string>();
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      const prefix = /^\s*(?:[-*+]\s+|\d+[.)、]\s*)?/.exec(line)?.[0] ?? "";
      return (prefix + line.slice(prefix.length).replace(INLINE_TAG, "\n")).split("\n");
    })
    .flatMap((line, index) => {
      const original = line.trim();
      if (!original) return [];
      const match = /^[[【]([^\]】]+)[\]】]\s*[:：]?\s*(.+)$/.exec(withoutPrefix(original));
      const category = match?.[1]?.trim().toLowerCase();
      let group = category
        ? CATEGORY_GROUPS.find((item) => item.tags.some((tag) => tag === category))
        : undefined;
      let body = group ? (match?.[2]?.replace(/[，,；;、\s]+$/u, "") ?? original) : original;
      let time = group ? /\s*[（(]([^（）()]+)[）)]$/.exec(body) : null;
      if (time && !WHEN.test(time[1]?.trim() ?? "")) time = null;
      let content = time ? body.slice(0, time.index).trim() : body;
      if (!content) {
        group = undefined;
        body = original;
        content = original;
        time = null;
      }
      const raw = !group;
      const target: OnboardingTarget = group && "target" in group ? group.target : "memory";
      const key = withoutPrefix(body);
      if (target === "memory" && known.has(key)) return [];
      if (seen.has(`${target}\0${key}`)) return [];
      seen.add(`${target}\0${key}`);
      return [
        {
          id: `line-${index + 1}`,
          type: (group?.type ?? "context") as MemoryType,
          name: content.slice(0, 60),
          text: body,
          content,
          when: time?.[1] ?? null,
          category: group ? pick(locale, group.zh, group.en) : pick(locale, "其他", "Other"),
          raw,
          original,
          target,
        },
      ];
    });
}

interface MemoryPreview {
  kind: "memory";
  ai: OnboardingAi;
  locale?: Locale;
  candidates: MemoryCandidate[];
  expires: number;
}
interface FilePreview {
  kind: "file";
  digest: string;
  source: ImportSource;
  file: string;
  name: string;
  preview: BatchImportResult | ImportResult;
  expires: number;
}
export type OnboardingSetupInput =
  | { source: "projects"; project: ProjectInput; github?: string }
  | { source: "news"; keywords: string[] };
export interface OnboardingSetupPreview {
  token: string;
  input: OnboardingSetupInput;
}
export interface OnboardingSetupResult {
  version: string | null;
  before: string | null;
  slug?: string;
  github?: { repo: string; ok: boolean; problem: GithubProblem; error?: string };
}
interface SetupPreview {
  kind: "setup";
  input: OnboardingSetupInput;
  previousFeeds: string | null;
  expires: number;
}
type Preview = MemoryPreview | FilePreview | SetupPreview;
export const onboardingSetupSchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("projects"),
      github: z.string().trim().min(1).optional(),
      project: z
        .object({
          title: z.string().trim().min(1).max(200),
          kind: z.enum(["work", "learning", "personal"]),
          links: z
            .array(
              z
                .object({
                  path: z.string().min(1),
                  role: z.enum(["manuscript", "repo", "folder"]),
                  include: z.array(z.string().min(1)).optional(),
                })
                .strict(),
            )
            .default([]),
        })
        .strict(),
    })
    .strict()
    .refine((input) => input.project.links.length > 0 || !!input.github),
  z
    .object({
      source: z.literal("news"),
      keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
    })
    .strict(),
]);
export function previewOnboardingSetup(
  ws: Workspace,
  value: OnboardingSetupInput,
  options: OnboardingOptions = {},
): OnboardingSetupPreview {
  const parsed = onboardingSetupSchema.safeParse(value);
  if (!parsed.success) throw new KaituError("请提供项目文件夹、GitHub 仓库或关注方向", "BAD_ARGS");
  const input = parsed.data;
  if (input.source === "projects") {
    if (!ws.exists("projects/module.json")) throw new KaituError("请先升级工作区以启用项目", "BAD_ARGS");
    if (input.github) input.github = parseGithubRepo(input.github);
    for (const link of input.project.links) {
      if (!isAbsolute(link.path) || !existsSync(link.path) || !statSync(link.path).isDirectory())
        throw new KaituError("项目链接必须是本机已有文件夹的绝对路径", "BAD_ARGS");
      link.path = resolve(link.path);
      if (link.include?.some((pattern) => isAbsolute(pattern) || pattern.split("/").includes("..")))
        throw new KaituError("正文范围必须在项目文件夹内", "BAD_ARGS");
    }
  } else input.keywords = [...new Set(input.keywords)];
  const previousFeeds =
    input.source === "news" && ws.exists("feed/feeds.json") ? ws.readText("feed/feeds.json") : null;
  const token = savePreview(
    ws,
    { kind: "setup", input, previousFeeds, expires: Date.now() + 30 * 60000 },
    options,
  );
  return { token, input };
}
export async function confirmOnboardingSetup(
  ws: Workspace,
  token: string,
  options: OnboardingOptions = {},
): Promise<OnboardingSetupResult> {
  const preview = readPreview(ws, token, options);
  if (preview.kind !== "setup") throw new KaituError("不是数据源设置预览", "BAD_ARGS");
  const before = (await history(ws, { limit: 1 }))[0]?.oid ?? null;
  let result: OnboardingSetupResult;
  if (preview.input.source === "projects") {
    const input = preview.input.project;
    const github = preview.input.github;
    input.links ??= [];
    if (!input.links.every((link) => existsSync(link.path) && statSync(link.path).isDirectory()))
      throw new KaituError("项目文件夹已变化，请重新预览", "CONFLICT");
    const existing = listProjects(ws).find(
      (project) =>
        project.title === input.title &&
        project.kind === input.kind &&
        (!github || !project.github || project.github.repo.toLowerCase() === github.toLowerCase()) &&
        JSON.stringify(project.links) === JSON.stringify(input.links),
    );
    result = existing
      ? { slug: existing.slug, version: null, before: before }
      : {
          ...(await createProject(ws, input)),
          before: before,
        };
    if (github && result.slug) {
      try {
        const bound = await bindGithub(ws, result.slug, github);
        result.github = {
          repo: bound.repo,
          ok: bound.ok,
          problem: bound.problem,
          ...(bound.ok ? {} : { error: projectGithub(ws, result.slug)?.error ?? "GitHub 同步失败" }),
        };
        result.version = bound.version ?? result.version;
      } catch (error) {
        result.github = {
          repo: github,
          ok: false,
          problem:
            error instanceof KaituError && "problem" in error ? (error.problem as GithubProblem) : "network",
          error: error instanceof Error ? error.message : "GitHub 连接失败",
        };
      }
      result.version = (await snapshot(ws, "新手引导：保存项目与 GitHub 连接")) ?? result.version;
    }
  } else {
    const current = ws.exists("feed/feeds.json") ? ws.readText("feed/feeds.json") : null;
    if (current !== preview.previousFeeds) throw new KaituError("关注方向已变化，请重新预览", "CONFLICT");
    const feeds = current ? JSON.parse(current) : { feeds: [], keywords: [], muted: [] };
    if (!Array.isArray(feeds.keywords)) throw new KaituError("关注方向格式不合法", "BAD_ARGS");
    const keywords = [...new Set([...feeds.keywords, ...preview.input.keywords])];
    const changed = keywords.length !== feeds.keywords.length;
    if (changed) ws.writeJson("feed/feeds.json", { ...feeds, keywords });
    result = { before, version: changed ? await snapshot(ws, "新手引导：保存关注方向") : null };
  }
  if (!result.github || result.github.ok) cancelOnboardingPreview(ws, token, options);
  return result;
}
function previewFile(token: string) {
  if (typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token))
    throw new KaituError("无效的预览", "BAD_ARGS");
  return `preview-${token}.json`;
}
function readPreview(ws: Workspace, token: string, options: OnboardingOptions): Preview {
  const preview = localRead<Preview | null>(ws, previewFile(token), null, options);
  if (!preview || preview.expires < Date.now()) {
    if (preview) cancelOnboardingPreview(ws, token, options);
    throw new KaituError("预览已过期，请重新预览", "CONFLICT");
  }
  return preview;
}
function savePreview(ws: Workspace, value: Preview, options: OnboardingOptions) {
  const dir = localDirectory(ws, options);
  if (existsSync(dir))
    for (const file of readdirSync(dir)) {
      const token = /^preview-([a-f0-9-]{36})\.json$/.exec(file)?.[1];
      if (token && localRead<Preview>(ws, file, value, options).expires < Date.now())
        cancelOnboardingPreview(ws, token, options);
    }
  const token = randomUUID();
  localWrite(ws, previewFile(token), value, options);
  return token;
}
export function previewOnboardingMemory(
  ws: Workspace,
  text: string,
  ai: OnboardingAi,
  options: OnboardingOptions = {},
): OnboardingMemoryPreview {
  aiInfo(ai);
  const locale = normalizeLocale(options.locale);
  // 旧工作区没有方向模块时，「在考虑」默认记为记忆，确认时不会因为缺模块失败。
  const directions = listRecordTypes(ws).some((ref) => ref.type === "direction");
  const candidates = parseMemoryPaste(text, listMemories(ws), locale).map((entry) =>
    entry.target === "direction" && !directions ? { ...entry, target: "memory" as const } : entry,
  );
  const token = savePreview(
    ws,
    { kind: "memory", ai, locale, candidates, expires: Date.now() + 30 * 60000 },
    options,
  );
  return { token, candidates };
}
export async function confirmOnboardingMemory(
  ws: Workspace,
  token: string,
  selected: string[],
  options: OnboardingOptions & { targets?: Record<string, OnboardingTarget> } = {},
): Promise<OnboardingMemoryResult> {
  const preview = readPreview(ws, token, options);
  const targets = options.targets ?? {};
  if (
    preview.kind !== "memory" ||
    !Array.isArray(selected) ||
    selected.some((id) => !preview.candidates.some((item) => item.id === id)) ||
    typeof targets !== "object" ||
    Object.entries(targets).some(
      ([id, target]) => !selected.includes(id) || !onboardingTargets.includes(target),
    )
  )
    throw new KaituError("确认范围不在预览内", "BAD_ARGS");
  const locale = normalizeLocale(preview.locale);
  const chosen = preview.candidates.filter((entry) => selected.includes(entry.id));
  const routed = chosen.map((entry) => ({ ...entry, target: targets[entry.id] ?? entry.target ?? "memory" }));
  const hasDirections = listRecordTypes(ws).some((ref) => ref.type === "direction");
  // 先确认能写到方向，再动手写，免得一半写进去一半报错。
  if (routed.some((entry) => entry.target === "direction") && !hasDirections)
    throw new KaituError(
      pick(
        locale,
        "这个工作区还没有开图（方向）模块。运行 kaitu upgrade 后再搬，或把「在考虑」改为记为记忆",
        "This workspace has no Explore (directions) module yet. Run kaitu upgrade, or save the “still deciding” lines as memories",
      ),
      "BAD_ARGS",
    );
  const before = (await history(ws, { limit: 1 }))[0]?.oid ?? null;
  let written = {
    entries: [] as Memory[],
    savedIds: [] as string[],
    skipped: 0,
    goals: 0,
    projects: 0,
    directions: 0,
  };
  await batchSnapshot(
    ws,
    () => pick(locale, `从 ${aiInfo(preview.ai).name} 搬来资料`, `Imported from ${aiInfo(preview.ai).name}`),
    async () => {
      written = await writeImported(ws, routed, preview.ai, locale);
    },
  );
  const latest = (await history(ws, { limit: 1 }))[0]?.oid ?? null;
  cancelOnboardingPreview(ws, token, options);
  return {
    ...written,
    version: latest !== before ? latest : null,
    before,
  };
}
/** 把搬来的条目按去向写进记忆、目标、项目和方向；调用方负责快照。 */
async function writeImported(ws: Workspace, chosen: MemoryCandidate[], ai: OnboardingAi, locale: Locale) {
  const name = aiInfo(ai).name;
  const existing = new Set(listMemories(ws).map((entry) => withoutPrefix(entry.text.trim())));
  const memoryRows = chosen.filter(
    (entry) => entry.target === "memory" && !existing.has(withoutPrefix(entry.text)),
  );
  const inputs = memoryRows.map(({ type, name: title, text }) => ({
    type,
    name: title,
    text,
    source: pick(locale, `从 ${name} 搬来`, `Imported from ${name}`),
  }));
  const date = localDate(new Date(), ws.timeZone());
  const routed = chosen.filter((entry) => entry.target !== "memory");
  const result = await importMemories(ws, inputs, { by: `import:${ai}`, actor: `从 ${name} 搬来：` });
  const saved = new Set(memoryRows.map((entry) => entry.id));
  // 搬进目标、项目、方向的原文整段留档：括号里的条件和记下的时间都能查回。
  if (routed.length)
    ws.writeText(
      `inbox/notes/done/${date}/${ulid().toLowerCase()}.md`,
      stringifyFrontmatter(
        {
          agent: pick(locale, `从 ${name} 搬来`, `Imported from ${name}`),
          date,
          created: isoInZone(new Date(), ws.timeZone()),
          kind: "import",
        },
        routed.map((entry) => entry.original).join("\n"),
      ),
    );
  let goals = 0;
  for (const entry of chosen.filter((item) => item.target === "goal")) {
    if (upsertGoal(ws, entry.content, ai as GoalOrigin, date).created) {
      goals++;
      saved.add(entry.id);
    }
  }
  // 项目按完整内容判断是否重复；标题可以截短，但截短后撞名就加序号，不吞掉另一项。
  const known = listProjects(ws);
  const titles = new Set(known.map((project) => project.title));
  const imported = new Set<string>();
  const notesOf = (slug: string) =>
    ws.exists(`projects/${slug}/notes.md`) ? ws.readText(`projects/${slug}/notes.md`) : "";
  let projects = 0;
  for (const entry of chosen.filter((item) => item.target === "project")) {
    const full = entry.content;
    if (imported.has(full)) continue;
    imported.add(full);
    const short = full.length > 80 ? `${full.slice(0, 79)}…` : full;
    // 同名即同一项；截短过的标题（含加了序号的）要再看备注里的完整原文。
    if (
      known.some(
        (project) =>
          project.title === full ||
          (short !== full &&
            project.title.startsWith(short) &&
            notesOf(project.slug)
              .split("\n")
              .some((line) => line.trim() === entry.text.trim())),
      )
    )
      continue;
    let title = short;
    for (let n = 2; titles.has(title); n++) title = `${short}（${n}）`;
    titles.add(title);
    const { slug } = await createProject(ws, { title, kind: "personal" });
    const notes = `projects/${slug}/notes.md`;
    ws.writeText(
      notes,
      `${ws.readText(notes).trimEnd()}\n\n${pick(locale, `来源：从 ${name} 搬来（${date}）`, `Source: imported from ${name} (${date})`)}\n\n${entry.text}\n`,
    );
    projects++;
    saved.add(entry.id);
  }
  const hasDirections = listRecordTypes(ws).some((ref) => ref.type === "direction");
  const directionTitles = new Set(
    hasDirections ? readRecords(ws, "direction").map((row) => String(row.title).trim()) : [],
  );
  let directions = 0;
  for (const entry of chosen.filter((item) => item.target === "direction")) {
    if (directionTitles.has(entry.content)) continue;
    directionTitles.add(entry.content);
    await writeExploration(
      ws,
      {
        operation: "create_direction",
        data: {
          title: entry.content,
          motivation: pick(locale, `从 ${name} 搬来：${entry.text}`, `Imported from ${name}: ${entry.text}`),
          hypothesis: "",
        },
      },
      // 用户已在搬入预览里确认这是自己在考虑的事，来源写在动机里。
      "user",
    );
    directions++;
    saved.add(entry.id);
  }
  return {
    entries: result.entries,
    savedIds: chosen.filter((entry) => saved.has(entry.id)).map((entry) => entry.id),
    goals,
    skipped: chosen.filter((item) => item.target === "memory").length - inputs.length,
    projects,
    directions,
  };
}
/**
 * 旧版搬记忆遇到多条挤在一行时，整行成了一个目标或项目。
 * 按类别标签拆开：原条目只留第一条，其余照常搬进记忆、目标、项目和方向。没有这种条目时不写任何东西。
 */
export async function splitImportedBlobs(ws: Workspace) {
  const ais = ONBOARDING.ais.map((ai) => ai.id) as OnboardingAi[];
  const hasDirections = listRecordTypes(ws).some((ref) => ref.type === "direction");
  const split = (tag: string, text: string) => {
    if (text.search(INLINE_TAG) <= 0) return null;
    const parts = parseMemoryPaste(`[${tag}] ${text}`).map((entry) =>
      entry.target === "direction" && !hasDirections ? { ...entry, target: "memory" as const } : entry,
    );
    return parts.length > 1 ? parts : null;
  };
  const goals = ws.exists("me/goals.json") ? ws.readJson<Goal[]>("me/goals.json") : [];
  const goalFixes = goals.flatMap((goal) => {
    const parts = split("目标", goal.title);
    return parts ? [{ goal, parts }] : [];
  });
  const projectFixes = listProjects(ws).flatMap((project) => {
    const file = `projects/${project.slug}/notes.md`;
    const notes = ws.exists(file) ? (ws.scanText(file) ?? "") : "";
    const line = notes.split("\n").find((row) => split("项目", row));
    const parts = line && split("项目", line);
    const ai = ais.find((id) => notes.includes(`从 ${aiInfo(id).name} 搬来`)) ?? "other";
    return parts && line ? [{ slug: project.slug, file, notes, line, parts, ai }] : [];
  });
  if (!goalFixes.length && !projectFixes.length) return { goals: 0, projects: 0 };
  await batchSnapshot(ws, "把搬记忆时挤在一起的条目拆开", async () => {
    for (const { goal, parts } of goalFixes) {
      const [first, ...rest] = parts as [MemoryCandidate, ...MemoryCandidate[]];
      const all = ws.readJson<Goal[]>("me/goals.json");
      ws.writeJson(
        "me/goals.json",
        all.map((item) => (item.id === goal.id ? { ...item, title: first.content } : item)),
      );
      const ai = ais.find((id) => goal.id.startsWith(`${id}-`)) ?? "other";
      await writeImported(ws, rest, ai, "zh-CN");
    }
    for (const { slug, file, notes, line, parts, ai } of projectFixes) {
      const [first, ...rest] = parts as [MemoryCandidate, ...MemoryCandidate[]];
      const status = `${projectDirectory(ws, slug)}/STATUS.md`;
      const doc = parseFrontmatter<ProjectStatus>(ws.readText(status));
      const title = first.content.length > 80 ? `${first.content.slice(0, 79)}…` : first.content;
      ws.writeText(
        status,
        stringifyFrontmatter({ ...doc.data, title }, doc.body.replace(`# ${doc.data.title}`, `# ${title}`)),
      );
      ws.writeText(file, notes.replace(line, first.text));
      await writeImported(ws, rest, ai, "zh-CN");
    }
  });
  return { goals: goalFixes.length, projects: projectFixes.length };
}
export function cancelOnboardingPreview(ws: Workspace, token: string, options: OnboardingOptions = {}) {
  const file = previewFile(token);
  const preview = localRead<Preview | null>(ws, file, null, options);
  if (preview?.kind === "file") discardUpload(ws, preview.file);
  rmSync(join(localDirectory(ws, options), file), { force: true });
}
export async function previewOnboardingImport(
  ws: Workspace,
  source: ImportSource,
  name: string,
  bytes: Uint8Array,
  options: OnboardingOptions = {},
): Promise<OnboardingImportPreview> {
  if (!Object.hasOwn(importSources, source) || !importSources[source as FileImportSource].onboarding)
    throw new KaituError("请使用对应数据源的导入预览", "BAD_ARGS");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const file = stageUpload(ws, source, name, bytes);
  try {
    const preview = await importUpload(ws, source, file, true, name);
    const token = savePreview(
      ws,
      { kind: "file", digest, source, file, name, preview, expires: Date.now() + 30 * 60000 },
      options,
    );
    return { token, preview };
  } catch (error) {
    discardUpload(ws, file);
    throw error;
  }
}
export async function confirmOnboardingImport(
  ws: Workspace,
  token: string,
  options: OnboardingOptions = {},
): Promise<OnboardingImportResult> {
  const preview = readPreview(ws, token, options);
  if (preview.kind !== "file") throw new KaituError("不是文件导入预览", "BAD_ARGS");
  if (createHash("sha256").update(ws.readBytes(preview.file)).digest("hex") !== preview.digest)
    throw new KaituError("文件已变化，请重新预览", "CONFLICT");
  const current = await importUpload(ws, preview.source, preview.file, true, preview.name);
  if (JSON.stringify(current) !== JSON.stringify(preview.preview))
    throw new KaituError("数据已变化，请重新预览", "CONFLICT");
  const before = (await history(ws, { limit: 1 }))[0]?.oid ?? null;
  const result = await importUpload(ws, preview.source, preview.file, false, preview.name);
  cancelOnboardingPreview(ws, token, options);
  return { result, before };
}

export function recordOnboardingAiConnection(ws: Workspace, client: string, options: OnboardingOptions = {}) {
  localWrite(ws, "ai.json", { client: client.slice(0, 100), connectedAt: new Date().toISOString() }, options);
}

function hasUserFiles(ws: Workspace): boolean {
  const ignored = new Set([
    ".kaitu",
    ".git",
    ".agents",
    ".claude",
    "AGENTS.md",
    "RECORDS.md",
    "AGENT-README.md",
    "OVERVIEW.md",
    "ORGANIZER.md",
    ".mcp.json",
    ".gitignore",
    ".DS_Store",
  ]);
  function walk(dir: string): boolean {
    return readdirSync(ws.resolve(dir), { withFileTypes: true }).some((entry) => {
      if (ignored.has(entry.name) || entry.isSymbolicLink() || entry.name.endsWith(".tmp")) return false;
      const file = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return walk(file);
      const template = join(templateDir(), file);
      if (!existsSync(template)) return statSync(ws.resolve(file)).size > 0;
      const text = ws.scanText(file);
      if (text === undefined) return true;
      const normalize = (value: string) =>
        file === "me/rules.md" ? value.replace(/^timezone:.*$/m, "") : value;
      return normalize(text) !== normalize(readFileSync(template, "utf8"));
    });
  }
  return walk("");
}
function hasCollectedMessages(ws: Workspace, dir = "inbox"): boolean {
  if (!ws.exists(dir)) return false;
  return readdirSync(ws.resolve(dir), { withFileTypes: true }).some((entry) => {
    if (entry.isSymbolicLink()) return false;
    const file = `${dir}/${entry.name}`;
    return entry.isDirectory()
      ? hasCollectedMessages(ws, file)
      : entry.isFile() && /^channel-[a-f0-9]{64}\.note\.md$/.test(entry.name);
  });
}
function hasVisibleMemory(ws: Workspace): boolean {
  if (!ws.exists("memory")) return false;
  const files = readdirSync(ws.resolve("memory"), { withFileTypes: true });
  for (const entry of files) {
    const file = entry.name;
    if (!entry.isFile() || !file.endsWith(".md") || file === "MEMORY.md" || file.startsWith("."))
      continue;
    if (ws.shouldSkipSyncFile(`memory/${file}`)) continue;
    const memory = normalizedMemory(ws, file);
    // A finite chain ending at a live memory without a predecessor has a visible head.
    // Cycles, archived entries and linked files go through the complete reader.
    if (memory && !memory.ended && !memory.replaces) return true;
  }
  return listMemories(ws).length > 0;
}

export function onboardingStatus(ws: Workspace, options: OnboardingOptions = {}): OnboardingStatus {
  const locale = normalizeLocale(options.locale);
  const content = onboardingContent(locale);
  const choices = localRead<LocalOnboardingChoices | null>(ws, "choices.json", null, options);
  const { read, readDocument } = readWorkbenchInputs(ws, new Set());
  const recordTypes = listRecordTypes(ws);
  const recordRows = new Map<string, ReturnType<typeof readRecords>>();
  function records(type: string) {
    const cached = recordRows.get(type);
    if (cached) return cached;
    const rows = recordTypes.some((ref) => ref.type === type)
      ? read(type, () => readRecords(ws, type, { onError: () => {} }, recordTypes), [])
      : [];
    recordRows.set(type, rows);
    return rows;
  }
  const calendarFile = ws.resolve(".kaitu/calendar-subscriptions.json", { internal: true });
  const calendars: CalendarSubscription[] = existsSync(calendarFile)
    ? JSON.parse(readFileSync(calendarFile, "utf8"))
    : [];
  const collected = hasCollectedMessages(ws);
  const projects = read(
    "项目",
    () => listProjects(ws, { partial: true, onError: () => {} }).filter((project) => !project.error),
    [],
  );
  const required = new Set(
    (choices?.starts ?? []).flatMap((id) => [
      ...(ONBOARDING.starts.find((item) => item.id === id)?.sources ?? []),
    ]),
  );
  function hasRecords(module: string) {
    return listModules(ws).some(
      (entry) =>
        entry.def.id === module &&
        Object.keys(entry.def.records ?? {}).some((type) => records(type).length > 0),
    );
  }
  const sourceData: Record<OnboardingSource, () => boolean> = {
    calendar: () => records("event").length > 0 || calendars.some((subscription) => !!subscription.syncedAt),
    health: () =>
      hasRecords("health") ||
      (ws.exists("health/data/labs") &&
        readdirSync(ws.resolve("health/data/labs"), { withFileTypes: true }).some((entry) => {
          if (!entry.isFile() || !entry.name.endsWith(".json")) return false;
          const file = `health/data/labs/${entry.name}`;
          return (
            ws.scanText(file) !== undefined &&
            read(
              file,
              () => {
                ws.readJson(file);
                return true;
              },
              false,
            )
          );
        })),
    finance: () => hasRecords("finance"),
    projects: () => projects.some((p) => p.links.length > 0 || !!p.github?.latest),
    mail: () => collected || listChatFiles(ws).some((file) => readChat(ws, file).messages.length > 0),
    news: () => {
      const feeds = read(
        "订阅源",
        () => ws.readJson<{ feeds: unknown[]; keywords: string[] }>("feed/feeds.json"),
        {
          feeds: [],
          keywords: [],
        },
      );
      return feeds.feeds.length + feeds.keywords.length > 0 || hasRecords("feed");
    },
  };
  const sources = content.sources
    .filter((source) => required.has(source.id as OnboardingSource))
    .map((source) => ({
      ...source,
      done: sourceData[source.id as OnboardingSource](),
      skipped: choices?.skipped?.includes(source.id as OnboardingSource) ?? false,
    }));
  const planText = ws.exists("NOW.md") ? ws.scanText("NOW.md") : undefined;
  const plan = planText ? parseFrontmatter<{ generated_at?: string | null }>(planText).data : {};
  const connected = localRead<{ connectedAt?: string }>(ws, "ai.json", {}, options).connectedAt;
  // 剪贴板贴回的方向也记为 agent 写入，但那不算连接 AI；真正接入的 Agent 会写 ai.json。
  const ai =
    !!connected ||
    recordTypes.some(({ type }) => type !== "direction" && records(type).some((row) => row.by === "agent"));
  const adopted = listTasks(ws, { status: "all" }).filter(isOnboardingTask);
  const live = adopted
    .filter((task) => task.status !== "cancelled")
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts) || b.id.localeCompare(a.id));
  // 「现在最该做的一件事」优先给还没做完的；都做完了，只在完成当天显示刚完成的那一步和结果。
  const today = localDate(new Date(), ws.timeZone());
  const latest =
    live.find((task) => task.status === "open") ??
    live.find((task) => {
      // 完成时间带着当时的时区偏移；换算到现在的工作区时区再比日期。
      const at = Date.parse(noteLine(task.notes ?? "", "完成时间"));
      return !Number.isNaN(at) && localDate(new Date(at), ws.timeZone()) === today;
    });
  const items = [
    {
      id: "storage",
      title: content.checklist.storage,
      done: !!choices?.storage || syncMode(ws.root) !== "local",
      action: { kind: "storage", target: "storage" },
    },
    {
      id: "matter",
      title: content.checklist.matter,
      done: adopted.length > 0,
      action: { kind: "matter", target: "matter" },
    },
    {
      id: "memory",
      title: content.checklist.memory,
      done: read("记忆", () => hasVisibleMemory(ws), false),
      action: { kind: "memory", target: "memory" },
    },
    {
      id: "starts",
      title: content.checklist.starts,
      done: !!choices?.starts?.length,
      action: { kind: "starts", target: "starts" },
    },
    {
      id: "sources",
      title: content.checklist.sources,
      // 接上一个就算：GitHub 同步、任一数据源，或用户跳过；不要求每个都连上。
      done:
        !!choices?.starts?.length &&
        (workspaceBackupEnabled(ws) ||
          sources.length === 0 ||
          sources.some((source) => source.done || source.skipped)),
      // 还没选要管的事时先去选，选完接着接数据，不让这一项变成点不动的灰按钮。
      action: choices?.starts?.length
        ? { kind: "source", target: "sources" }
        : { kind: "starts", target: "starts" },
    },
    {
      id: "ai",
      title: content.checklist.ai,
      done: ai || !!plan.generated_at,
      action: { kind: "ai", target: "ai" },
    },
    {
      id: "plan",
      title: content.checklist.plan,
      done:
        !!plan.generated_at ||
        readDocument<TodayPlan>("NOW.md", { date: null, blocks: [] }).data.blocks.some(
          (block) => block.status === "confirmed" || block.status === "done",
        ),
      action: { kind: "plan", target: "plan" },
    },
  ].map((item) => ({
    ...item,
    action: { ...item.action, label: content.checklist.action },
    skipped: choices?.skipped?.includes(item.id as OnboardingSource | "memory" | "ai" | "plan") ?? false,
  }));
  const completed = items.filter((item) => item.done).length;
  const hasUserData =
    calendars.length > 0 ||
    collected ||
    ws.unavailableFiles().length > 0 ||
    projects.length > 0 ||
    recordTypes.some(({ type }) => records(type).length > 0) ||
    hasUserFiles(ws);
  return {
    locale,
    content,
    choices,
    showGuide: !choices && !hasUserData,
    hasUserData,
    sources,
    next: latest ? onboardingNext(ws, latest) : null,
    draft: pendingOnboardingMatter(ws),
    checklist: {
      items,
      completed,
      total: items.length,
      progress: completed / items.length,
      visible: !!choices?.seenAt && completed < items.length,
    },
  };
}

/**
 * 手动选择优先，否则跟随系统首选语言：中文用中文，其他语言用英文。
 */
export function resolvePreferences(
  _ws: Workspace,
  hint?: unknown,
  _options: OnboardingOptions = {},
): Preferences {
  const saved = readPreferences();
  if (saved.locale) return { ...saved, followSystem: false };
  return {
    ...saved,
    locale: typeof hint === "string" && /^zh(?:[-_]|$)/i.test(hint.trim()) ? "zh-CN" : "en",
    followSystem: true,
  };
}

export async function saveOnboardingChoices(
  ws: Workspace,
  input: OnboardingChoices,
  options: OnboardingOptions = {},
): Promise<OnboardingChoiceResult> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !["seen", "storage", "starts", "skipped", "memoryAi", "aiChoice"].includes(key),
    )
  )
    throw new KaituError("引导选择不合法", "BAD_ARGS");
  if (
    (input.seen !== undefined && typeof input.seen !== "boolean") ||
    (input.storage !== undefined && typeof input.storage !== "boolean")
  )
    throw new KaituError("引导选择不合法", "BAD_ARGS");
  for (const [ids, allowed] of [
    [input.starts, ONBOARDING.starts.map((item) => item.id)],
    [input.skipped, ["memory", "ai", "plan", ...ONBOARDING.sources.map((item) => item.id)]],
  ] as const) {
    if (
      ids !== undefined &&
      (!Array.isArray(ids) || ids.some((id) => !(allowed as readonly string[]).includes(id)))
    )
      throw new KaituError("引导选项不合法", "BAD_ARGS");
  }
  if (input.memoryAi !== undefined) aiInfo(input.memoryAi);
  if (input.aiChoice !== undefined && !ONBOARDING.aiChoices.some((item) => item.id === input.aiChoice))
    throw new KaituError("AI 选项不合法", "BAD_ARGS");
  const edits = [...new Set(input.starts ?? [])].flatMap((id) => {
    const start = ONBOARDING.starts.find((item) => item.id === id);
    if (!start) throw new KaituError("引导选项不合法", "BAD_ARGS");
    const file = `${start.module}/STATUS.md`;
    const raw = ws.exists(file)
      ? parseFrontmatter<ModuleStatus>(ws.readText(file))
      : { data: { updated: null } as ModuleStatus, body: "" };
    const doc = {
      ...raw,
      data: normalizeStatus(raw.data as unknown as Record<string, unknown>) as unknown as ModuleStatus,
    };
    if (doc.data.next?.some((item) => item.id === `onboarding-${id}`)) return [];
    doc.data.next = [...(doc.data.next ?? []), { id: `onboarding-${id}`, title: start.next, status: "todo" }];
    doc.data.updated = isoInZone(new Date(), ws.timeZone());
    if (!schemas().builtin("status.schema.json")(doc.data))
      throw new KaituError("模块状态不合法", "INVALID_DOCUMENT");
    return [{ file, doc }];
  });
  for (const { file, doc } of edits) ws.writeText(file, stringifyFrontmatter(doc.data, doc.body));
  const version = edits.length ? await snapshot(ws, "新手引导：选择先管哪些事") : null;
  const previous = localRead<LocalOnboardingChoices>(ws, "choices.json", {}, options);
  const { seen, ...selection } = input;
  const choices = { ...previous, ...selection, ...(seen ? { seenAt: new Date().toISOString() } : {}) };
  if (choices.starts) choices.starts = [...new Set(choices.starts)];
  if (choices.skipped) choices.skipped = [...new Set(choices.skipped)];
  localWrite(ws, "choices.json", choices, options);
  return { version, status: onboardingStatus(ws, options) };
}
export function resetOnboarding(ws: Workspace, options: OnboardingOptions = {}) {
  rmSync(join(localDirectory(ws, options), "choices.json"), { force: true });
  return onboardingStatus(ws, options);
}

export interface OnboardingMatterDraft {
  goal: string;
  current: string;
  next: string;
}
export interface OnboardingPath {
  name: string;
  fit: string;
  unknown: string;
  experiment: string;
}
export interface OnboardingMatterSuggestion extends OnboardingMatterDraft {
  paths?: OnboardingPath[];
}
export interface OnboardingMatter {
  source: string;
  text: string;
  kind: "conversation" | "note";
  draft: OnboardingMatterSuggestion | null;
}
export interface OnboardingNext extends OnboardingMatterDraft {
  /** goal：从「你带来的规划」里为某个目标定的下一步，依据是这个目标本身。 */
  kind: "conversation" | "note" | "goal";
  id: string;
  source: string;
  goalId: string | null;
  status: string;
  due: string | null;
  result: string;
  rev: number;
}
export const onboardingMatterSchema = z
  .object({
    goal: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .regex(/^[^\r\n]+$/),
    current: z
      .string()
      .trim()
      .max(4000)
      .regex(/^[^\r\n]*$/),
    next: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .regex(/^[^\r\n]+$/),
  })
  .strict();
const pathText = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .regex(/^[^\r\n]+$/);
export const onboardingPathSchema = z
  .object({ name: pathText, fit: pathText, unknown: pathText, experiment: pathText })
  .strict();
export const onboardingMatterSuggestionSchema = onboardingMatterSchema
  .extend({
    next: z
      .string()
      .trim()
      .max(2000)
      .regex(/^[^\r\n]*$/),
    paths: z.array(onboardingPathSchema).min(2).max(3).optional(),
  })
  .refine((input) => (input.paths ? !input.next : !!input.next), "路径先由用户选择，不预填下一步");
function inputKind(text: string): "conversation" | "note" {
  // 带角色标记的对话，或 AI 按开图格式（【目标】…【下一步】/【路径】）回复的整理结果，都算来自 AI。
  return /(?:^|\n)\s*(?:[-*>]\s*)?(?:ChatGPT|Claude|Gemini|DeepSeek|豆包|Kimi|通义|元宝|千问|助手|assistant|AI|你)\s*[:：]/i.test(
    text,
  ) ||
    (/(?:^|\n)\s*(?:【目标】|\[Goal\])/i.test(text) &&
      /(?:^|\n)\s*(?:【下一步】|【路径】|\[Next\]|\[Path\])/i.test(text))
    ? "conversation"
    : "note";
}
function pathNotes(paths: OnboardingPath[]) {
  return paths
    .map(
      (path, index) =>
        `\n#### 可能路径 ${index + 1}\n名称：${path.name}\n为什么适合：${path.fit}\n还有哪些不清楚：${path.unknown}\n小实验：${path.experiment}\n`,
    )
    .join("");
}
function readPaths(section: string): OnboardingPath[] {
  return section
    .split(/\n#### 可能路径 \d+\n/)
    .slice(1)
    .map((part) => ({
      name: noteLine(part, "名称"),
      fit: noteLine(part, "为什么适合"),
      unknown: noteLine(part, "还有哪些不清楚"),
      experiment: noteLine(part, "小实验"),
    }));
}
const matterId = (source: string) =>
  `onboarding-matter-${createHash("sha256").update(source).digest("hex").slice(0, 20)}`;
function matterNotes(draft: OnboardingMatterDraft) {
  return `当前目标：${draft.goal}\n已知现状：${draft.current}\n`;
}
const goalSource = /^me\/goals\.json#([a-z0-9-]+)$/;
function isOnboardingTask(task: Task): boolean {
  return (
    task.status !== "proposed" &&
    typeof task.source === "string" &&
    (isCaptureSource(task.source) || goalSource.test(task.source)) &&
    !!noteLine(task.notes ?? "", "当前目标")
  );
}
const goals = (ws: Workspace) => (ws.exists("me/goals.json") ? ws.readJson<Goal[]>("me/goals.json") : []);
function onboardingNext(ws: Workspace, task: Task): OnboardingNext {
  let kind: OnboardingNext["kind"] = goalSource.test(task.source ?? "") ? "goal" : "note";
  if (kind !== "goal")
    try {
      kind = readOnboardingMatter(ws, task.source ?? "").kind;
    } catch {}
  const goalId = noteLine(task.notes ?? "", "目标编号") || goalSource.exec(task.source ?? "")?.[1] || null;
  return {
    kind,
    id: task.id,
    source: task.source ?? "",
    goalId,
    next: task.title,
    // 目标改过名（比如拆开了挤在一起的条目）时以目标列表为准，备注里是采纳时的原文。
    goal:
      (goalId && goals(ws).find((goal) => goal.id === goalId)?.title) ||
      noteLine(task.notes ?? "", "当前目标"),
    current: noteLine(task.notes ?? "", "已知现状"),
    result: noteLine(task.notes ?? "", "完成结果"),
    status: task.status,
    due: task.due ?? null,
    rev: task.rev ?? 1,
  };
}
export function readOnboardingMatter(ws: Workspace, source: string): OnboardingMatter {
  if (!isCaptureSource(source)) throw new KaituError("请选择已保存的原文记录", "BAD_ARGS");
  const file = findCaptureNote(ws, source);
  const text = file ? ws.scanText(file) : undefined;
  if (!text || noteMetadata(text).kind !== "capture") throw new KaituError("原文记录不存在", "NOT_FOUND");
  if (source !== `inbox/notes/${noteMetadata(text).date}/${basename(source)}`)
    throw new KaituError("原文来源与保存记录不一致", "BAD_ARGS");
  const doc = parseFrontmatter<ModuleStatus>(ws.readText("me/STATUS.md"));
  const item = doc.data.next?.find((item) => item.id === matterId(source) && item.status === "proposed");
  const section = doc.body.split(`### ${matterId(source)}\n`)[1]?.split("\n### ")[0] ?? "";
  const paths = readPaths(section);
  const draft = item
    ? {
        goal: noteLine(section, "当前目标"),
        current: noteLine(section, "已知现状"),
        next: paths.length ? "" : item.title,
        ...(paths.length ? { paths } : {}),
      }
    : null;
  const original = parseFrontmatter(text).body;
  return { source, text: original, kind: inputKind(original), draft };
}
function pendingOnboardingMatter(ws: Workspace): OnboardingMatter | null {
  const doc = parseFrontmatter<ModuleStatus>(ws.readText("me/STATUS.md"));
  const item = [...(doc.data.next ?? [])]
    .reverse()
    // Agent 手写的下一步可能没有 id，跳过它们，不让整个今天页的引导读不出。
    .find(
      (item) =>
        typeof item?.id === "string" &&
        item.id.startsWith("onboarding-matter-") &&
        item.status === "proposed",
    );
  if (!item?.ref) return null;
  try {
    return readOnboardingMatter(ws, item.ref);
  } catch {
    return null;
  }
}
export async function saveOnboardingMatter(ws: Workspace, text: string): Promise<OnboardingMatter> {
  const result = await captureNote(ws, text);
  return readOnboardingMatter(ws, result.path);
}
export async function draftOnboardingMatter(
  ws: Workspace,
  source: string,
  input: OnboardingMatterSuggestion,
): Promise<OnboardingMatter> {
  readOnboardingMatter(ws, source);
  const parsed = onboardingMatterSuggestionSchema.safeParse(input);
  if (!parsed.success)
    throw new KaituError("请填写当前目标、已知现状和一个下一步，均使用单行文本", "BAD_ARGS");
  const draft = parsed.data;
  const doc = parseFrontmatter<ModuleStatus>(ws.readText("me/STATUS.md"));
  const id = matterId(source);
  if (listTasks(ws, { status: "all" }).some((task) => task.status !== "proposed" && task.source === source))
    throw new KaituError("这段原文已有采纳的下一步", "CONFLICT");
  doc.data.next = [
    ...(doc.data.next ?? []).filter((item) => item.id !== id),
    { id, title: draft.paths ? "从可能路径中选择一个小实验" : draft.next, status: "proposed", ref: source },
  ];
  doc.data.updated = isoInZone(new Date(), ws.timeZone());
  const section = `### ${id}\n${matterNotes(draft)}${pathNotes(draft.paths ?? [])}`;
  const old = doc.body.indexOf(`### ${id}\n`);
  const end = old < 0 ? -1 : doc.body.indexOf("\n### ", old + 4);
  doc.body =
    old < 0
      ? `${doc.body.trimEnd()}\n\n${section}`
      : `${doc.body.slice(0, old)}${section}${end < 0 ? "" : doc.body.slice(end)}`;
  ws.writeText("me/STATUS.md", stringifyFrontmatter(doc.data, doc.body));
  await snapshot(ws, "AI 整理了一条待核对的下一步");
  return readOnboardingMatter(ws, source);
}
export async function keepOnboardingMatter(ws: Workspace, source: string): Promise<OnboardingMatter> {
  const matter = readOnboardingMatter(ws, source);
  if (matter.draft) {
    const doc = parseFrontmatter<ModuleStatus>(ws.readText("me/STATUS.md"));
    doc.data.next = (doc.data.next ?? []).filter((item) => item.id !== matterId(source));
    ws.writeText("me/STATUS.md", stringifyFrontmatter(doc.data, doc.body));
  }
  // 核对过、只留原文：归档后不再算待整理，每日整理也不会再为它起草。
  const file = findCaptureNote(ws, source);
  if (file && !file.startsWith("inbox/notes/done/")) archiveInboxNote(ws, file);
  await snapshot(ws, "你只保留了原文，未采纳下一步");
  return readOnboardingMatter(ws, source);
}
export async function adoptOnboardingMatter(
  ws: Workspace,
  source: string,
  input: OnboardingMatterDraft,
  path: OnboardingPath | null = null,
): Promise<OnboardingNext> {
  const matter = readOnboardingMatter(ws, source);
  const parsed = onboardingMatterSchema.safeParse(input);
  if (!parsed.success)
    throw new KaituError("请填写当前目标、已知现状和一个下一步，均使用单行文本", "BAD_ARGS");
  const draft = parsed.data;
  const existing = listTasks(ws, { status: "all" }).find(
    (task) => task.status !== "proposed" && task.source === source,
  );
  if (existing) return onboardingNext(ws, existing);
  const paths = matter.draft?.paths;
  const selected = onboardingPathSchema.safeParse(path);
  const chosen = paths?.find(
    (item) =>
      selected.success &&
      item.name === selected.data.name &&
      item.fit === selected.data.fit &&
      item.unknown === selected.data.unknown &&
      item.experiment === selected.data.experiment,
  );
  if (paths?.length && !chosen)
    throw new KaituError(
      path ? "路径已经变化，请重新核对" : "请先选一条可能路径，再核对小实验",
      path ? "CONFLICT" : "USER_DECISION",
    );
  const notes =
    matterNotes(draft) +
    (chosen
      ? `所选路径：${chosen.name}\n为什么适合：${chosen.fit}\n还有哪些不清楚：${chosen.unknown}\n原建议小实验：${chosen.experiment}\n`
      : "");
  let task: Task | undefined;
  await batchSnapshot(ws, "你从原文采纳了一个下一步", async () => {
    // 采纳即确认目标：登记进 goals.json，下一步用目标编号关联。
    const goal = upsertGoal(ws, draft.goal, matter.kind, localDate(new Date(), ws.timeZone()));
    task = (await addTask(ws, { title: draft.next, source, notes: `${notes}目标编号：${goal.id}\n` }))
      .record as Task;
    const doc = parseFrontmatter<ModuleStatus>(ws.readText("me/STATUS.md"));
    doc.data.next = (doc.data.next ?? []).filter((item) => item.id !== matterId(source));
    ws.writeText("me/STATUS.md", stringifyFrontmatter(doc.data, doc.body));
    // 原文已经整理成下一步，归档后不再算待整理，依据仍可按原路径读回。
    const file = findCaptureNote(ws, source);
    if (file && !file.startsWith("inbox/notes/done/")) archiveInboxNote(ws, file);
  });
  if (!task) throw new KaituError("下一步未保存", "WRITE_FAILED");
  return onboardingNext(ws, task);
}

/** 为「你带来的规划」里的一个目标定下一步。每个目标同时只留一个未完成的下一步。 */
export async function addGoalNext(ws: Workspace, goalId: string, title: string): Promise<OnboardingNext> {
  const goals = ws.exists("me/goals.json") ? ws.readJson<Goal[]>("me/goals.json") : [];
  const goal = goals.find((item) => item.id === goalId);
  if (!goal) throw new KaituError("目标不存在，请刷新", "NOT_FOUND");
  const parsed = onboardingMatterSchema.shape.next.safeParse(title);
  if (!parsed.success) throw new KaituError("请用一行文字写下一步", "BAD_ARGS");
  const open = listTasks(ws).find(
    (task) => isOnboardingTask(task) && onboardingNext(ws, task).goalId === goalId,
  );
  if (open) throw new KaituError("这个目标已有一个下一步，先完成或改期", "CONFLICT");
  const task = (
    await addTask(ws, {
      title: parsed.data,
      source: `me/goals.json#${goalId}`,
      notes: `当前目标：${goal.title}\n已知现状：\n目标编号：${goalId}\n`,
    })
  ).record as Task;
  return onboardingNext(ws, task);
}
export async function changeOnboardingNext(
  ws: Workspace,
  id: string,
  rev: number,
  action: string,
  value: string,
): Promise<OnboardingNext> {
  const task = listTasks(ws, { status: "all" }).find((item) => item.id === id && isOnboardingTask(item));
  if (!task) throw new KaituError("下一步不存在", "NOT_FOUND");
  if (task.status !== "open" || (task.rev ?? 1) !== rev)
    throw new KaituError("下一步已变化，请刷新后重试", "CONFLICT");
  if (typeof value !== "string" || !value.trim()) throw new KaituError("请写一句结果或选择日期", "BAD_ARGS");
  let patch: Record<string, unknown>;
  if (action === "complete") {
    if (value.length > 2000 || /[\r\n]/.test(value)) throw new KaituError("请用一句话记录结果", "BAD_ARGS");
    // 完成时间写进备注（当地时间，精确到毫秒）：记录的 ts 是创建时间，「最近的结果」要按真正完成的时间排。
    const now = new Date();
    const at = isoInZone(now, ws.timeZone()).replace(
      /(Z|[+-]\d{2}:\d{2})$/,
      `.${String(now.getMilliseconds()).padStart(3, "0")}$1`,
    );
    patch = { status: "done", notes: `${task.notes ?? ""}完成结果：${value.trim()}\n完成时间：${at}\n` };
  } else if (action === "defer" && /^\d{4}-\d{2}-\d{2}$/.test(value)) patch = { due: value };
  else throw new KaituError("操作或日期不合法", "BAD_ARGS");
  const result = updateRecord(ws, "task", id, patch, { by: "user" });
  await snapshot(ws, action === "complete" ? "你完成下一步并记下结果" : "你调整了下一步的日期");
  return onboardingNext(ws, result.record as Task);
}
