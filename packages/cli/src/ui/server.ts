import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { type FSWatcher, existsSync, readFileSync, unwatchFile, watch, watchFile } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Context } from "@deepseek-ai/cordis";
import { PhoneService } from "@kaitu/channels";
import { CollectorService } from "@kaitu/channels/collectors";
import { createHomeCache, phoneReadable } from "@kaitu/core";
import { startPhoneSnapshots } from "@kaitu/core";
import {
  type CalendarExecutor,
  CalendarPush,
  DeferredSnapshot,
  FRAME_CSP,
  type ImportSource,
  KaituError,
  type Locale,
  MAX_PHOTO_BYTES,
  MAX_UPLOAD_BYTES,
  type Pose,
  type Workspace,
  addCalendarSubscription,
  addPhotoBytes,
  assetsRoot,
  calendarPushEntries,
  calendarPushStore,
  cancelGithubCliLogin,
  completeNext,
  completeTask,
  decideProposal,
  deferSnapshots,
  disableSync,
  discardUpload,
  disposeNoteIndex,
  dshFiles,
  enableSync,
  externalHealthPaths,
  history,
  holdOverview,
  ignoredWorkspaceChange,
  importUpload,
  invalidateHistoryFile,
  invalidateLifeAtlas,
  invalidateWorkspaceBackup,
  normalizeLocale,
  onboardingStatus,
  pauseNoteIndex,
  phoneConsumerStatus,
  pick,
  processInbox,
  pullCalendarSubscriptions,
  readPhoto,
  readPreferences,
  readWorkbench,
  removeMemory,
  removePhoto,
  renderTeachingFrame,
  resolvePreferences,
  restore,
  resumeNoteIndex,
  snapshotNow,
  stageUpload,
  startProjectGithubSync,
  startWeatherSync,
  startWorkspaceBackup,
  subscribeLifeAtlas,
  subscribeOrganizer,
  syncProject,
  syncProjects,
  syncStatus,
  withImportUpload,
  workspaceFileStampsAsync,
} from "@kaitu/core";
import { KaituFinanceService, KaituOverviewService, TYPERT } from "@kaitu/dsh-plugin/service";
import { dshCommand } from "../dsh.js";
import type { AskService } from "./ask.js";
import { browserAsk } from "./browser-ask.js";
import { phoneAnswer } from "./phone-answer.js";
import { type ProductServices, productMutations, productRequest } from "./product.js";

export interface UiOptions {
  port?: number;
  open?: boolean;
  snapshotDelayMs?: number;
  versionDelayMs?: number;
  refreshDelayMs?: number;
  inboxStableMs?: number;
  webRoot?: string;
  collectorStateRoot?: string;
  ask?: AskService;
  calendarExecutor?: CalendarExecutor;
  onWorkspaceChanging?: () => Promise<void>;
  onWorkspaceChanged?: () => Promise<void>;
  onAutomationChanged?: () => Promise<void>;
  openAi?: () => Promise<{ url?: string }>;
  pickDirectory?: () => Promise<string | null>;
  desktopUpdate?: (action: string) => Promise<unknown>;
  privacyNotice?: () => Promise<unknown>;
  speech?: (action: string, locale?: string) => Promise<unknown>;
  /** 开图 App 的插件：list、install、remove、open（打开 DSH 窗口里的插件页面）。 */
  plugins?: (action: string, input?: string) => Promise<unknown>;
  systemLocale?: string;
}
const PRODUCT_ROOT = fileURLToPath(new URL("../../../dsh-plugin/dist/standalone/", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};
const MAX_JSON = 16 * 1024;

async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new KaituError("文件或请求过大", "TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function requestJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const text = (await body(req, limit)).toString();
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new KaituError(
      pick(
        normalizeLocale(readPreferences().locale),
        "请求内容不是合法 JSON，请修正格式后重试。",
        "The request body is not valid JSON; correct its format and retry.",
      ),
      "BAD_ARGS",
    );
  }
}
function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

const errorMessages: Record<string, [string, string]> = {
  NOT_EMPTY: [
    "文件夹已有内容，请选择空文件夹创建工作区。",
    "Choose an empty folder to create a blank workspace.",
  ],
  NOT_INITIALIZED: [
    "这个文件夹还没有开图资料，请选择「新建空白工作区」。",
    "This folder has no Kaitu workspace. Use Create a blank workspace.",
  ],
  CONFLICT: ["资料已变化，请刷新并核对后重试。", "This item has changed. Refresh, review it and try again."],
  TOO_LARGE: ["文件或请求过大，请分批提交。", "The file or request is too large."],
  NOT_FOUND: ["找不到这项资料，请刷新后重试。", "This item could not be found. Refresh and try again."],
  USER_DECISION: ["这项更改需要确认，请在开图中确认。", "This change needs your confirmation in Kaitu."],
  BACKUP_BUSY: ["同步正在进行，请等同步完成后重试。", "Wait for the current sync to finish, then try again."],
  CLOUD_UNAVAILABLE: [
    "资料尚未下载，请在同步应用中下载后重试。",
    "Download the workspace files in your sync app, then try again.",
  ],
  TARGET_EXISTS: [
    "目标文件夹已存在，请打开已有工作区或选择新文件夹。",
    "That folder already exists and was not overwritten. Choose a new folder.",
  ],
  READ_ONLY: [
    "工作区只读，请检查文件夹的写入权限。",
    "This workspace is read-only. Check its folder permissions.",
  ],
  INVALID_RECORD: [
    "记录格式有误，请检查必填项和内容后重试。",
    "Check the record's required fields and values, then try again.",
  ],
  INVALID_CONFIG: ["设置无效，请检查后重试。", "Check the settings and try again."],
  INVALID_IMPORT: [
    "导入文件无法读取，请检查格式或重新导出。",
    "The import file could not be read. Check its format and export it again.",
  ],
  INVALID_DOCUMENT: [
    "文档格式有误，请修正后重试。",
    "This document could not be read. Check its format and try again.",
  ],
  INVALID_AVATAR: [
    "头像格式无效，请选择 JPG、PNG 或 WebP 图片。",
    "Choose a valid JPG, PNG or WebP image and try again.",
  ],
  BAD_ARGS: ["输入内容有误，请检查后重试。", "Check the input and try again."],
  BAD_REFERENCE: ["引用无效，请重新选择。", "The reference is invalid. Select the item again."],
  INVALID_MEMORY: ["记忆内容有误，请检查字段后重试。", "Check the memory fields and try again."],
  AI_CONNECTION: [
    "AI 连接未完成，请检查连接设置后重试。",
    "The AI connection could not complete. Check AI & connections and try again.",
  ],
  AI_NOT_CONFIGURED: ["尚未连接 AI，请先在「AI 与连接」中设置。", "Connect an AI in AI & connections first."],
  AI_START: [
    "本机 Agent 启动失败，请检查安装和登录状态。",
    "Could not start the local Agent. Check that it is installed and signed in.",
  ],
  AI_TIMEOUT: ["AI 请求超时，请重试。", "The AI request timed out. Try again."],
  AI_RESULT: ["AI 返回的内容不完整，请重试。", "The AI returned an incomplete response. Try again."],
  AI_RESPONSE: ["AI 回复无法读取，请重试。", "The AI response could not be read. Try again."],
  AI_FAILED: [
    "AI 请求失败，请检查连接或额度后重试。",
    "The AI request failed. Check your connection or quota and try again.",
  ],
  AI_IMAGE: [
    "当前模型不支持图片，请更换模型或移除图片。",
    "The current model does not support images. Switch models or remove the image.",
  ],
  AI_ATTACHMENT: [
    "附件发送失败，请更换附件后重试。",
    "This attachment could not be sent to the current model.",
  ],
  AI_APPROVAL_REQUIRED: [
    "这项操作需要批准，请确认后继续。",
    "This action needs your approval before continuing.",
  ],
  PLUGIN_NETWORK: [
    "插件目录连接失败，请检查网络后重试。",
    "The plugin catalog could not connect. Check the network and try again.",
  ],
  MIGRATION_CHECK: [
    "资料搬移检查未通过，请核对资料位置和备份。",
    "The folder move check failed. Review the workspace location and backup.",
  ],
  OUT_OF_SCOPE: ["文件位置无效，请重新选择文件。", "The file location is invalid. Select the file again."],
  INVALID_ATTACHMENT: [
    "附件无法读取，请选择普通文件。",
    "The attachment could not be read. Select a regular file.",
  ],
  INVALID_PHOTO: [
    "照片无法读取，请导出为 JPG、PNG 或 WebP 后重试。",
    "The photo could not be read. Export a JPG, PNG or WebP and try again.",
  ],
  NO_TEXT: [
    "简历没有可读取的文字，请上传清晰的简历截图。",
    "The résumé has no readable text. Upload a clear screenshot.",
  ],
  IMPORT_LIMIT: [
    "导入文件超过限制，请分批导入。",
    "The import exceeds the limit. Split it into smaller files.",
  ],
  DRIVE_DIRECTORY: [
    "无法确定云盘位置，请选择「我的云端硬盘」文件夹。",
    "The Drive location could not be determined. Choose your My Drive folder.",
  ],
  ICLOUD_DIRECTORY: [
    "iCloud 云盘不可用，请在系统设置中打开 iCloud 云盘。",
    "iCloud Drive is unavailable. Enable it in System Settings.",
  ],
  NUTSTORE_DIRECTORY: [
    "找不到坚果云目录，请选择同步文件夹。",
    "The Nutstore folder could not be found. Choose the sync folder.",
  ],
  UNSUPPORTED_PLATFORM: [
    "此系统不支持所选同步方式，请选择其他方式。",
    "This sync method is unavailable on this system. Select another method.",
  ],
};
const publicParameterErrors = new Set(
  (TYPERT as { invocations: { parameters: { name: string }[] }[] }).invocations.flatMap(({ parameters }) =>
    parameters.map(({ name }) => `缺少有效参数：${name}`),
  ),
);

// Public input wording is matched in full: a shared error code alone does not identify its origin.
const publicInputText: Record<string, ReadonlySet<string>> = {
  BAD_ARGS: new Set([
    "AI 选项不合法",
    "Add a goal or a project first so Kaitu has something to look at",
    "Agent 读取设置不合法",
    "Choose an absolute workspace folder path",
    "GitHub token 不合法",
    "GitHub 仓库地址不合法",
    "Invalid action ID",
    "No [Direction] found. Paste the whole answer the AI gave in the format",
    "No [Goal] found. Paste the whole answer the AI gave in the format",
    "No [Next] or at least two [Path] lines found",
    "Paste the AI's answer",
    "The request body is not valid JSON; correct its format and retry.",
    "This workspace has no Explore (directions) module yet. Run kaitu upgrade, or save the “still deciding” lines as memories",
    "Write each [Path] as: name | why it fits | what's unclear | experiment",
    "name 必须是单个目录名",
    "token 恢复需要用 --dir 指向存有凭据的原工作区",
    "【路径】要写成：名称｜为什么适合｜还有哪些不清楚｜小实验",
    "不支持的同步方式",
    "不支持的操作 / Unsupported action",
    "不是数据源设置预览",
    "不是文件导入预览",
    "会话草稿不合法",
    "作业内有重复目标",
    "候选文件必须是记忆数组",
    "先写下一个目标或建一个项目，开图才有东西可看",
    "先给这个项目绑定 GitHub 仓库或关联代码目录",
    "关注方向格式不合法",
    "关注方向请填写最多 100 条，每条不超过 200 字",
    "关联资料不完整",
    "关联资料必须是列表",
    "原文来源与保存记录不一致",
    "参数必须是对象",
    "参数必须是数组",
    "只能永久删除已移除且非当前的地图",
    "同步方式与云盘不一致",
    "地点只接受城市名 name 和国家代码 country，坐标由城市表提供",
    "城市信息不完整",
    "导入批次无法建立",
    "尚无绑定项目，请先绑定 GitHub 仓库",
    "引导选择不合法",
    "引导选项不合法",
    "所选项目未绑定这个代码仓库，请先核对绑定",
    "手机通道操作无效",
    "插件只在开图 App 里可用",
    "操作或日期不合法",
    "改变地形参数需要生成新地形",
    "文件类型与导入来源不匹配",
    "文件过大或格式不合法",
    "无效的上传文件",
    "无效的恢复作业",
    "无效的确认操作",
    "无效的资讯反馈",
    "无效的预览",
    "无效语音操作",
    "日历窗口必须是有效日期，且起始日期不能晚于结束日期",
    "日期不合法",
    "日程建议不合法",
    "未知地图操作",
    "未知导入来源",
    "未知探索操作",
    "未知的关联资料类型",
    "未知的导入操作",
    "未知资料分类",
    "来源链接不能含登录信息",
    "架构图超过 8 MB",
    "架构图需要是 Archify 生成的 HTML 文件",
    "正文范围必须在项目文件夹内",
    "每个操作须独立文件 / Send one action per file",
    "没读到【下一步】或两条以上【路径】",
    "没读到【方向】。请把 AI 按格式回复的内容整段贴回来",
    "没读到【目标】。请把 AI 按格式回复的内容整段贴回来",
    "界面偏好不合法",
    "目标需要一行文字",
    "确认范围不在预览内",
    "端口必须是 1–65535 的整数",
    "简报日期不合法",
    "经历必须是数组",
    "结束时间不能早于开始时间，请核对经历日期",
    "结束时间必须晚于开始时间",
    "结果须为一行且不超过2000字，请保留草稿修改 / Keep the draft; use one line up to 2000 characters",
    "缺少decision",
    "缺少file",
    "缺少id",
    "缺少mode",
    "缺少token",
    "缺少version",
    "缺少单次审批选项",
    "缺少存放方式",
    "缺少开关状态",
    "缺少文件名 / Missing filename",
    "缺少有效参数",
    "自动任务设置不合法",
    "草稿无效 / Invalid draft",
    "记录操作编号不合法",
    "请使用对应数据源的导入预览",
    "请先切换地图再移除",
    "请先升级工作区以启用项目",
    "请先完成永久删除",
    "请先恢复地图",
    "请写一句结果或选择日期",
    "请填写当前目标、已知现状和一个下一步，均使用单行文本",
    "请填写当天有效的起止时间，结束须晚于开始",
    "请填写新仓库名称",
    "请填写目标名称、当前数值和大于零的目标数值",
    "请填完整通道凭据",
    "请指定同步文件夹 --dir <路径>",
    "请提供城市名",
    "请提供城市名和可选的国家代码",
    "请提供来源",
    "请提供项目文件夹、GitHub 仓库或关注方向",
    "请求内容不是合法 JSON，请修正格式后重试。",
    "请求内容过长",
    "请求格式无效 / Invalid request",
    "请用一句话记录结果",
    "请用一行文字写下一步",
    "请粘贴 AI 的回答",
    "请粘贴记忆文本",
    "请输入有效的 ICS 订阅地址",
    "请输入要记录的内容（最多 10 万字）",
    "请选择 1–12 个已有领域",
    "请选择 icloud 或 drive",
    "请选择 icloud、drive 或 nutstore",
    "请选择一个城市",
    "请选择人生展览 / Select a life exhibition",
    "请选择匹配的城市",
    "请选择已保存的原文记录",
    "请选择待核对列表中的城市",
    "请选择有效的手机通道",
    "请选择绝对路径",
    "请选择要打开的资料",
    "请选择记忆来自哪个 AI",
    "请选择资料文件夹的完整路径",
    "资料类型不合法",
    "迁移目录不能彼此包含",
    "这个工作区还没有开图（方向）模块。运行 kaitu upgrade 后再搬，或把「在考虑」改为记为记忆",
    "这条下一步已变化，请重新读取后选择",
    "这条经历并未隐藏",
    "这次保存编号已用于其他内容，请为新记录使用新编号",
    "进展不能为空",
    "链接必须使用绝对路径或 ~/",
    "问问引擎未载入，请重新安装开图 CLI/Web 包并重启工作台",
    "项目 slug 不合法",
    "项目未绑定 GitHub 仓库",
    "项目视图引用不存在或超出本项目，请检查 source",
    "项目链接必须是本机已有文件夹的绝对路径",
    "飞书 App ID 格式不正确",
  ]),
  BAD_REFERENCE: new Set(["尝试不属于这个方向"]),
  CONFLICT: new Set([
    "AI 推测不能更正用户陈述",
    "Conflict not found; refresh the list",
    "GitHub 凭据已变化，请重新同步",
    "The local file changed; review the updated comparison and choose again",
    "下一步已变化，请刷新后重试",
    "关注方向已变化，请重新预览",
    "内容已更新，请刷新后重试 / Content changed; refresh and retry",
    "同一修订有不同内容，请先核对 / Conflicting contents at the same revision",
    "同一幂等标识已有不同内容，未覆盖",
    "同步文件夹的 .kaitu/ 有额外文件，请先核对再迁移",
    "备份连接已变化，请重新连接",
    "导入状态已更新，请重新查看影响范围",
    "工作区已切换 / Workspace changed",
    "工作区已切换，重新读取总览",
    "工作区正在切换",
    "已在同步模式，请先运行 kaitu sync disable 搬回本机",
    "当前是本地模式",
    "待办已处理或不存在",
    "待办已处理，未覆盖",
    "待办已处理，请刷新",
    "待办已处理，请刷新 / Task already handled; refresh",
    "待办已更新，请刷新 / Task changed; refresh",
    "恢复作业的目标已有不同内容，请检查资料",
    "恢复作业的目标已经更新，未覆盖新资料",
    "找不到下一步来源",
    "找不到待处理的冲突，请刷新",
    "操作审批已处理或过期",
    "操作编号已使用 / Action ID already used",
    "操作编号已绑定不同内容 / Action ID is bound to different content",
    "数据已变化，请重新预览",
    "文件夹已变化，请重新预览后确认",
    "文件已变化，请重新预览",
    "日程建议已处理或不存在",
    "更正对象已变化，请先回读",
    "更正尚未保存",
    "替换目标已有不同内容，未覆盖",
    "本机文件又有修改，已更新对照内容，请重新选择",
    "来源设置已更新，请重新读取",
    "简历原件已改变，请重新导入",
    "简历原件已改变，请重新导入 / The original has changed. Import it again.",
    "自动记录的更正须追加关联原条，请用 memory_capture 或个人档案替换",
    "草稿已变化，请重新打开 / Draft changed; reopen the app",
    "记录已更新或原修订不存在 / Record changed or revision missing",
    "记录已更新，请刷新 / Record changed; refresh",
    "记录已经更新，请重新读取后修改",
    "资料位置或版本已变化，请重试",
    "这一步已处理或不存在，请刷新",
    "这一步的内容已更新，请核对后再完成",
    "这个日历已经添加",
    "这个目标已有一个下一步，先完成或改期",
    "这个记录操作已用于其他内容",
    "这条建议已处理或不存在，请刷新",
    "这条待办已存在，未覆盖",
    "这条待办已更新，请核对两端内容",
    "这条日程由 iPhone 写进了日历，这里改不到日历里的那条，请在 iPhone 上改时间",
    "这条经历已经更新，请重新读取后再修改",
    "这条记忆已归档，请重新核对",
    "这条记忆已更新或归档，请核对后再确认",
    "这条记忆已更新，请核对后再确认",
    "这段原文已有采纳的下一步",
    "阶段已经更新，请携带当前预期修订号",
    "附件已变化，请重新选择文件",
    "项目文件夹已变化，请重新预览",
    "预览已过期，请重新选择文件",
    "预览已过期，请重新预览",
  ]),
  INVALID_DOCUMENT: new Set([
    "docx 缺少 document.xml",
    "jobs/jobs.json 不是有效的 JSON",
    "jobs/jobs.json 含有非对象岗位",
    "jobs/jobs.json 应为岗位数组",
    "文档格式不合法",
    "模块状态不合法",
    "目标格式不合法",
    "项目状态格式不合法",
    "项目视图格式不合法",
  ]),
  INVALID_MEMORY: new Set([
    "AI 估算或建议须注明不确定性",
    "替换需要保留旧记忆文件",
    "记忆没有正文 text",
    "记忆类型只能是 preference、fact、context、person、decision",
  ]),
  INVALID_RECORD: new Set(["睡眠阶段须在记录起止时间内且结束晚于开始"]),
};

// The schema validator's root-field messages name a field the caller can correct.
function publicSchemaInput(code: string, message: string): boolean {
  const missingField = /^(?:缺少字段|多余字段) [A-Za-z_][A-Za-z0-9_]{0,63}$/u;
  if (code === "INVALID_DOCUMENT" && message.startsWith("文件格式不合法："))
    return message
      .slice("文件格式不合法：".length)
      .split("，")
      .every((issue) => missingField.test(issue));
  const prefix =
    code === "INVALID_MEMORY"
      ? /^记忆不合法：/u
      : code === "INVALID_RECORD"
        ? /^「[a-z][a-z0-9_]{0,63}」记录不合法：/u
        : undefined;
  const match = prefix?.exec(message);
  return (
    !!match &&
    message
      .slice(match[0].length)
      .split("；")
      .every((issue) => issue.startsWith("/ ") && missingField.test(issue.slice(2)))
  );
}

export function uiErrorMessage(error: KaituError, locale: Locale, statusFile?: string): string {
  const { code, message } = error;
  if (error.name === "KaituError" && !("cause" in error) && !("errors" in error)) {
    if (Object.hasOwn(publicInputText, code) && publicInputText[code]?.has(message)) return message;
    if ((code === "BAD_ARGS" && publicParameterErrors.has(message)) || publicSchemaInput(code, message))
      return message;
  }
  if (code === "INVALID_DOCUMENT" && relativeStatusFile(statusFile)) {
    return pick(
      locale,
      `${statusFile} 格式有误，请检查 YAML 后重试。`,
      `Check the YAML in ${statusFile} and try again.`,
    );
  }
  const messages = Object.hasOwn(errorMessages, code) ? errorMessages[code] : undefined;
  return messages
    ? pick(locale, ...messages)
    : pick(
        locale,
        "操作未完成，请检查输入后重试。",
        "The action could not be completed. Check the input and try again.",
      );
}

function relativeStatusFile(input: unknown): string | undefined {
  return typeof input === "string" && /^(?:[\p{L}\p{N}_-]+\/)+STATUS\.md$/u.test(input) ? input : undefined;
}

function field(data: Record<string, unknown>, key: string): string {
  if (typeof data[key] !== "string" || !data[key]) throw new KaituError(`缺少${key}`, "BAD_ARGS");
  return data[key];
}

export async function startUi(ws: Workspace, input: UiOptions = {}) {
  const files = dshFiles(ws);
  const options = { ...input, ask: input.ask ?? (await browserAsk(ws)) };
  const packagedWeb = resolve(assetsRoot(), "web");
  const WEB_ROOT = options.webRoot ?? (existsSync(`${packagedWeb}/index.html`) ? packagedWeb : PRODUCT_ROOT);
  const calendarPush = new CalendarPush(calendarPushStore(ws), options.calendarExecutor);
  const collectors = new CollectorService(ws, options.collectorStateRoot);
  const phones = new PhoneService(ws, phoneAnswer(options.ask));
  let aiChild: ReturnType<typeof spawn> | undefined;
  let aiReady: Promise<{ url?: string }> | undefined;
  const openAi = () => {
    if (options.openAi) return options.openAi();
    if (aiReady) return aiReady;
    dshCommand(ws);
    aiReady = new Promise<{ url: string }>((resolveAi, rejectAi) => {
      aiChild = spawn(
        "npx",
        [
          "--yes",
          "@deepseek-ai/dsh@0.2.2-rc.4",
          "web",
          "--patch",
          ws.resolve(".kaitu/cache/dsh/cordis.yml", { internal: true }),
          "--port",
          "0",
          "--no-open",
        ],
        {
          env: { ...process.env, DSH_HOME: ws.resolve(".kaitu/optional-ai", { internal: true }) },
          stdio: ["ignore", "pipe", "ignore"],
          detached: process.platform !== "win32",
        },
      );
      let output = "";
      aiChild.stdout?.on("data", (chunk) => {
        output = (output + String(chunk)).slice(-4000);
        const url = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+)/.exec(output)?.[1];
        if (url) resolveAi({ url });
      });
      aiChild.once("error", () => {
        aiReady = undefined;
        rejectAi(new KaituError("无法启动内置 AI，请检查 Node.js 与网络连接", "AI_START"));
      });
      aiChild.once("exit", () => {
        aiReady = undefined;
        aiChild = undefined;
        rejectAi(new KaituError("内置 AI 已退出，请重新打开", "AI_START"));
      });
    });
    return aiReady;
  };
  const requestedPort = options.port ?? 4870;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new KaituError("端口必须是 1–65535 的整数", "BAD_ARGS");
  }
  const serviceContext = new Context();
  // 要等网络的写入按请求开始时的资料位置和版本落盘；等待期间换了位置或恢复了版本，迟到的结果作废。
  const requestWriter = new AsyncLocalStorage<ReturnType<typeof workspaceWriter>>();
  const clients = new Set<ServerResponse>();
  const askClients = new Set<ServerResponse>();
  const uploads = new Map<
    string,
    { source: ImportSource; file: string; name: string; preview: unknown; digest: string; expires: number }
  >();
  // 本地写入、派生文件、版本快照和恢复共用顺序；网络拉取不占此队列。
  let workspaceGeneration = 0;
  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }
  function workspaceWriter() {
    const generation = workspaceGeneration;
    return <T>(operation: () => Promise<T>) =>
      exclusive(() => {
        if (closed || generation !== workspaceGeneration)
          throw new KaituError("资料位置或版本已变化，请重试", "CONFLICT");
        return operation();
      });
  }
  let pullingCalendars = false;
  const pullCalendars = async () => {
    if (pullingCalendars || closed) return;
    pullingCalendars = true;
    try {
      await pullCalendarSubscriptions(ws, new Date(), workspaceWriter());
      syncCalendar();
      notify();
    } finally {
      pullingCalendars = false;
    }
  };
  const calendarTimer = setInterval(() => void pullCalendars().catch(() => {}), 60000);
  calendarTimer.unref();
  let inboxTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saveAt = Number.POSITIVE_INFINITY;
  let saveQueued = false;
  let versionQueue: Promise<void> = Promise.resolve();
  let snapshotsPaused = false;
  let closed = false;
  let watchError = "";
  let polling: ReturnType<typeof setTimeout> | undefined;
  let pollPending: Promise<void> = Promise.resolve();
  let stamps = new Map<string, string>();
  let pollingAbort: AbortController | undefined;
  const versionDelay = options.versionDelayMs ?? 2000;
  const snapshotDelay = options.snapshotDelayMs ?? 30000;
  holdOverview(ws);
  const inboxVersions: DeferredSnapshot[] = [];
  let drainingInbox = false;
  const versionBatchSize = 16;
  function batchReady() {
    return (
      inboxVersions.length > 0 &&
      (activeInbox === undefined || inboxCount <= 1 || inboxVersions.length >= versionBatchSize)
    );
  }
  function saveInboxVersions(flushAll = true) {
    const flush = versionQueue.then(async () => {
      while (flushAll ? inboxVersions.length : batchReady()) {
        // Files arriving while immutable objects are being written can use the
        // same index. Remove only the entries actually published in this chain.
        const saved = await DeferredSnapshot.saveBatch(ws, inboxVersions, 96);
        inboxVersions.splice(0, saved.length);
      }
    });
    versionQueue = flush.catch(() => {});
    return flush;
  }
  function startInboxVersions() {
    if (drainingInbox || !batchReady()) return;
    drainingInbox = true;
    void saveInboxVersions(false)
      .then(
        () => {
          drainingInbox = false;
          startInboxVersions();
        },
        () => {
          drainingInbox = false;
          reportError();
        },
      )
      .finally(() => {
        if (!closed) scheduleSave(messages.length ? versionDelay : snapshotDelay);
      });
  }
  deferSnapshots(ws, (message, snapshot) => {
    if (snapshot) {
      inboxVersions.push(snapshot);
      startInboxVersions();
      return;
    }
    messages.push(message);
    scheduleSave(versionDelay);
  });
  let calendarQueue: Promise<unknown> = Promise.resolve();
  async function calendarOperation<T>(operation: () => Promise<T>) {
    let result!: Promise<T>;
    // 只登记顺序，不把系统日历等待放进资料写入队列。搬移/恢复会等已登记操作结束。
    await exclusive(async () => {
      result = calendarQueue.then(operation);
      calendarQueue = result.catch(() => {});
    });
    return result;
  }
  const syncCalendar = () => {
    if (!options.calendarExecutor || closed) return;
    void calendarOperation(() => calendarPush.sync(calendarPushEntries(ws)))
      .then(notify)
      .catch(() => {});
  };
  const notify = () => {
    if (closed) return;
    for (const client of clients)
      client.write(`data: ${JSON.stringify({ changed: true, error: watchError || undefined })}\n\n`);
  };
  let stopAtlas = subscribeLifeAtlas(ws, notify);
  // 与下面的 startPhoneSnapshots 必须紧邻、同步；其他后台写入在两者之后启动。
  const home = createHomeCache(ws, notify, {
    write: exclusive,
    report: () => reportError(),
    shareStartupChecks: phoneReadable(ws),
  });
  // 共享检查只限本次同步启动窗口；微任务后读数失效，后续检查重新读取原件。
  let stopPhone = startPhoneSnapshots(ws, () => reportError(), exclusive, home.startupChecks);
  // 界面接口和 DSH 插件是同一份实现；这里只交出本机服务已经在管的东西。
  const services: ProductServices = {
    kaitu: new KaituOverviewService(
      serviceContext,
      {},
      ws,
      (operation) => (requestWriter.getStore() ?? workspaceWriter())(operation),
      undefined,
      { home, files, calendarPush, syncCalendar, savesVersions: true, changed: notify },
    ),
    kaituFinance: new KaituFinanceService(serviceContext, {}, ws, (operation) =>
      workspaceWriter()(operation).finally(notify),
    ),
  };
  const request = (
    method: string,
    args: unknown[],
    write?: Parameters<typeof productRequest>[5],
    pendingVersionMessage?: string,
  ) => productRequest(ws, method, args, options.ask, calendarPush, write, services, pendingVersionMessage);
  let atlasRoot = ws.root;
  const stopBackup = startWorkspaceBackup(ws, notify);
  const stopProjectSync = startProjectGithubSync(ws, notify);
  const weather = startWeatherSync(notify);
  const stopOrganizer = subscribeOrganizer(ws, notify);
  void pullCalendars().catch(() => {});
  const reportError = () => {
    watchError = "自动保存暂时失败，请检查文件夹权限或使用 Agent 手动保存版本。";
    notify();
  };
  let messages: string[] = [];
  function scheduleSave(delay: number) {
    if (closed || saveQueued || snapshotsPaused) return;
    const due = performance.now() + delay;
    // 第一条未保存改动确定本轮最晚开始时间，连续编辑只能提前、不能延后。
    if (saveTimer && saveAt <= due) return;
    clearTimeout(saveTimer);
    saveAt = due;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      saveAt = Number.POSITIVE_INFINITY;
      saveQueued = true;
      if (activeInbox !== undefined || drainingInbox) {
        saveQueued = false;
        scheduleSave(versionDelay);
        return;
      }
      void saveExternal(true).catch(reportError);
    }, delay);
  }
  function saveExternal(changedOnly = false) {
    const ready = inboxVersions.length ? saveInboxVersions() : versionQueue;
    const result = ready
      .finally(() => {
        saveQueued = false;
      })
      .then(() => saveExternalNow(changedOnly));
    versionQueue = result.catch(() => {});
    return result;
  }
  async function withoutSnapshotTimer<T>(operation: () => Promise<T>) {
    snapshotsPaused = true;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    saveAt = Number.POSITIVE_INFINITY;
    try {
      return await operation();
    } finally {
      snapshotsPaused = false;
      scheduleSave(messages.length ? versionDelay : snapshotDelay);
    }
  }
  async function finishAskWrites(target?: string, movingStorage = false) {
    await options.ask?.prepareRelocation(target);
    try {
      // The SDK can append a record until prepareRelocation has stopped it. moveStorage
      // takes its own full source checkpoint after watching stops.
      if (movingStorage) await saveInboxVersions();
      else await saveExternal();
    } catch (error) {
      options.ask?.relocate(ws.root);
      throw error;
    }
  }
  async function relocateWorkspace(method: string, args: unknown[]) {
    try {
      await pauseWatching();
      await options.onWorkspaceChanging?.();
      if (method !== "moveStorage") return await request(method, args);
      const oldRoot = ws.root;
      const pending = messages.splice(0);
      try {
        return await request(method, args, undefined, [...new Set(pending)].join("；"));
      } catch (error) {
        if (ws.root === oldRoot) messages.unshift(...pending);
        throw error;
      }
    } finally {
      await resumeWatching();
      if (!closed) await options.onWorkspaceChanged?.();
    }
  }
  function changeWorkspace(method: string, args: unknown[]) {
    return exclusive(() =>
      withoutSnapshotTimer(async () => {
        workspaceGeneration++;
        await calendarQueue;
        const restoring = method === "restoreVersion";
        const moving = method === "moveStorage";
        if (restoring) await options.ask?.prepareRelocation();
        else {
          const target =
            method === "workspaceBackup" ? (args[1] as { root?: unknown } | undefined)?.root : undefined;
          await finishAskWrites(typeof target === "string" ? target : undefined, moving);
        }
        const external = restoring ? externalHealthPaths(ws) : undefined;
        try {
          await phones.stop();
          if (restoring) {
            await saveInboxVersions();
            // restore takes a safety snapshot. Named pending writes need their own commit.
            if (messages.length) await saveExternal();
            return await request(method, args);
          }
          return await relocateWorkspace(method, args);
        } finally {
          if (!closed) {
            options.ask?.relocate(ws.root);
            phones.start();
            if (external) {
              if (JSON.stringify(external) !== JSON.stringify(externalHealthPaths(ws))) startWatching();
              changedFile("工作区");
              scheduleInbox();
            }
          }
          if (!restoring) notify();
        }
      }),
    );
  }
  async function saveExternalNow(changedOnly = false) {
    const own = [...new Set(messages)];
    messages = [];
    let pending = true;
    let version: string | null;
    try {
      version = await snapshotNow(
        ws,
        (files, hasPendingFiles) => {
          // 显式原文要补存，但已经在版本里的原文不应无限重试。
          pending = files.length > 0 || (own.length > 0 && hasPendingFiles);
          if (!pending) return null;
          return own.length
            ? own.join("；")
            : `${syncStatus(ws).mode === "drive" ? "云端改动" : "文件夹有改动"}：${files
                .slice(0, 3)
                .map((file) => file.split("/").at(-1))
                .join("、")}等 ${files.length} 个文件`;
        },
        new Date(),
        { changedOnly },
      );
    } catch (error) {
      messages.unshift(...own);
      throw error;
    }
    if (!version && pending) {
      messages.unshift(...own);
      reportError();
      scheduleSave(snapshotDelay);
    } else watchError = "";
  }
  let inboxCount = 0;
  let activeInbox: number | undefined;
  let inboxAgain = false;
  function scheduleInbox() {
    if (activeInbox === workspaceGeneration) {
      inboxAgain = true;
      return;
    }
    if (inboxTimer) return;
    inboxTimer = setTimeout(() => {
      inboxTimer = undefined;
      if (closed) return;
      const generation = workspaceGeneration;
      activeInbox = generation;
      inboxCount = 0;
      inboxAgain = false;
      // Let an already-running full snapshot finish before it can see the first
      // inbox write. Ordinary captures remain independent of the background save.
      const previousVersion = versionQueue;
      const write = workspaceWriter();
      void processInbox(ws, {
        stableMs: options.inboxStableMs,
        write: async (operation) => {
          await previousVersion;
          return write(operation);
        },
        onProgress: (count) => {
          if (closed || generation !== workspaceGeneration || inboxCount === count) return;
          const starting = inboxCount === 0;
          inboxCount = count;
          for (const client of clients) client.write(`event: inbox\ndata: ${count}\n\n`);
          if (starting) notify();
        },
      })
        .then((result) => {
          if (closed || generation !== workspaceGeneration) return;
          if (result.processed.length || result.notes.length) notify();
          if (result.pending.length && !phoneConsumerStatus(ws).paused) inboxAgain = true;
        })
        .catch(() => {
          if (!closed && generation === workspaceGeneration) reportError();
        })
        .finally(() => {
          if (activeInbox !== generation) return;
          activeInbox = undefined;
          startInboxVersions();
          const displayed = inboxCount > 0;
          inboxCount = 0;
          if (closed || generation !== workspaceGeneration) return;
          if (displayed) notify();
          if (inboxAgain) scheduleInbox();
        });
    }, options.refreshDelayMs ?? 300);
  }
  function changedFile(file: string, invalidateHome = true) {
    files.invalidate();
    if (closed || ignoredWorkspaceChange(file)) return;
    invalidateHistoryFile(ws, file);
    invalidateLifeAtlas(ws, file);
    if (invalidateHome) home.invalidate();
    if (file === "inbox" || file.startsWith("inbox/agents") || file.startsWith("inbox/health"))
      scheduleInbox();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      home.refreshDerived();
      syncCalendar();
    }, options.refreshDelayMs ?? 300);
    scheduleSave(messages.length ? versionDelay : snapshotDelay);
  }
  let watcher: FSWatcher | undefined;
  let watchingPaused = false;
  let externalWatchers: FSWatcher[] = [];
  // 备份状态可能在工作区外（同步盘模式），命令行改了它，界面也要更新。
  const backupState = ws.resolve(".kaitu/workspace-backup.json", { internal: true });
  const backupChanged = () => {
    invalidateWorkspaceBackup(ws);
    notify();
  };
  watchFile(backupState, { persistent: false, interval: 2000 }, backupChanged);
  const stopPolling = () => {
    pollingAbort?.abort();
    pollingAbort = undefined;
    clearTimeout(polling);
    polling = undefined;
  };
  const startPolling = () => {
    if (closed || watchingPaused) return;
    watcher?.close();
    if (pollingAbort) return;
    // 部分受限系统不提供文件事件，保留相同的刷新和版本语义。
    const controller = new AbortController();
    pollingAbort = controller;
    // 监听失效到建立轮询基线之间也可能有改动，后台补查版本和收件箱。
    changedFile("工作区");
    scheduleInbox();
    const delay = Math.max(50, options.refreshDelayMs ?? 1000);
    let baseline = true;
    async function poll() {
      const started = performance.now();
      try {
        const next = await workspaceFileStampsAsync(ws, { signal: controller.signal });
        if (closed || controller.signal.aborted) return;
        if (baseline) {
          baseline = false;
          // Files may arrive during the first scan after the initial catch-up was queued.
          changedFile("工作区");
          scheduleInbox();
        } else {
          for (const file of new Set([...stamps.keys(), ...next.keys()])) {
            if (stamps.get(file) !== next.get(file)) changedFile(file);
          }
        }
        stamps = next;
      } catch {
        if (!controller.signal.aborted) reportError();
      } finally {
        // One scan at a time; a stopped watcher cannot schedule another scan.
        if (!closed && !controller.signal.aborted)
          polling = setTimeout(
            () => {
              pollPending = poll();
            },
            Math.max(delay, performance.now() - started),
          );
      }
    }
    pollPending = poll();
  };
  function stopWatching() {
    watchingPaused = true;
    watcher?.close();
    watcher = undefined;
    stopPolling();
    for (const external of externalWatchers) external.close();
    externalWatchers = [];
  }
  async function pauseWatching() {
    stopWatching();
    await stopPhone();
    await home.pause();
    await pauseNoteIndex(ws);
    await pollPending;
  }
  async function resumeWatching() {
    if (closed) {
      await disposeNoteIndex(ws);
      return;
    }
    if (!watchingPaused) return;
    try {
      startWatching();
      changedFile("工作区", false);
    } finally {
      resumeNoteIndex(ws);
      home.resume();
      stopPhone = startPhoneSnapshots(ws, () => reportError(), exclusive);
    }
  }
  function startWatching() {
    stopWatching();
    if (closed) return;
    watchingPaused = false;
    if (atlasRoot !== ws.root) {
      stopAtlas();
      stopAtlas = subscribeLifeAtlas(ws, notify);
      atlasRoot = ws.root;
    }
    try {
      const active = watch(ws.root, { recursive: true }, (_event, filename) => {
        if (watchingPaused) return;
        changedFile(filename?.toString().replaceAll("\\", "/") ?? "工作区");
      });
      watcher = active;
      active.on("error", () => {
        if (watcher === active) startPolling();
      });
    } catch {
      startPolling();
    }
    // 外部健康收件箱（iCloud Drive 等）：文件事件触发一轮拉取
    for (const dir of externalHealthPaths(ws)) {
      try {
        const external = watch(dir, () => scheduleInbox());
        external.on("error", () => external.close());
        externalWatchers.push(external);
      } catch {
        // 目录暂不存在（iCloud 未同步或未配置），启动拉取与后续事件会重试
      }
    }
    scheduleInbox();
  }
  startWatching();
  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(": heartbeat\n\n");
    for (const [id, upload] of uploads) {
      if (upload.expires < Date.now()) {
        discardUpload(ws, upload.file);
        uploads.delete(id);
      }
    }
  }, 15000);
  let port = requestedPort;
  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; frame-src 'self' http://127.0.0.1:*; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://tiles.openfreemap.org https://s3.amazonaws.com; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host ?? "")) return json(res, 403, { error: "拒绝非本机 Host" });
    if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "不支持的请求方法" });
    if (
      req.method === "POST" &&
      (req.headers["x-kaitu"] !== "1" ||
        !hosts.map((host) => `http://${host}`).includes(req.headers.origin ?? ""))
    ) {
      return json(res, 403, { error: "写操作必须来自本机工作台" });
    }
    let statusFile: string | undefined;
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (url.pathname.startsWith("/api/channels/") && req.method === "POST") {
        const input = await requestJson(req, MAX_JSON);
        if (!input || typeof input !== "object" || Array.isArray(input))
          throw new KaituError("参数必须是对象", "BAD_ARGS");
        try {
          const operation = url.pathname.slice("/api/channels/".length);
          return json(
            res,
            200,
            await (operation.startsWith("phone-") ? phones : collectors).request(
              operation,
              input as Record<string, unknown>,
            ),
          );
        } catch (error) {
          if (error instanceof KaituError) throw error;
          return json(res, 400, {
            error: pick(
              resolvePreferences(ws, options.systemLocale ?? req.headers["accept-language"]).locale ??
                "zh-CN",
              "采集设置未完成，请检查参数或稍后重试",
              "Couldn't save these data settings. Check them and try again.",
            ),
          });
        }
      }
      if (url.pathname.startsWith("/api/product/") && req.method === "POST") {
        const method = url.pathname.slice("/api/product/".length);
        const args = await requestJson(
          req,
          ["financeImportPreview", "onboardingImportPreview", "askSend", "resumeUpload"].includes(method)
            ? 49 * 1024 * 1024
            : 3 * 1024 * 1024,
        );
        if (!Array.isArray(args)) throw new KaituError("参数必须是数组", "BAD_ARGS");
        if (method === "completeNext") statusFile = relativeStatusFile(args[0]);
        if (method === "speech") {
          const action = String(args[0] ?? "status");
          if (!["status", "start", "stop", "cancel"].includes(action))
            throw new KaituError("无效语音操作", "BAD_ARGS");
          return json(
            res,
            200,
            options.speech
              ? await options.speech(action, String(args[1] ?? ""))
              : { state: "unavailable", text: "", available: false },
          );
        }
        if (method === "preferences" && options.systemLocale) args[0] = options.systemLocale;
        if (method === "privacyNotice")
          return json(res, 200, options.privacyNotice ? await options.privacyNotice() : null);
        if (method === "desktopUpdate")
          return json(
            res,
            200,
            options.desktopUpdate ? await options.desktopUpdate(String(args[0] ?? "status")) : null,
          );
        if (method === "plugins") {
          if (!options.plugins && args[0] === "explore") return json(res, 200, []);
          if (!options.plugins) throw new KaituError("插件只在开图 App 里可用", "BAD_ARGS");
          return json(
            res,
            200,
            (await options.plugins(
              String(args[0] ?? "list"),
              typeof args[1] === "string" ? args[1] : undefined,
            )) ?? null,
          );
        }
        if (method === "findWorkspaceFiles") return json(res, 200, await files.find(String(args[0] ?? "")));
        if (method === "openLifePortrait") {
          if (typeof args[0] !== "string" || typeof args[1] !== "string")
            throw new KaituError("请选择人生展览 / Select a life exhibition", "BAD_ARGS");
          const opened = await files.openPortrait(args[0], args[1]);
          if (!opened.opened) home.invalidate();
          return json(res, 200, opened);
        }
        if (method === "openWorkspacePath") {
          if (typeof args[0] !== "string" || !["open", "reveal"].includes(String(args[1] ?? "open")))
            throw new KaituError("请选择要打开的资料", "BAD_ARGS");
          return json(res, 200, await files.open(args[0], (args[1] ?? "open") as "open" | "reveal"));
        }
        if (method === "pickStorageFolder") {
          const folder = options.pickDirectory
            ? await options.pickDirectory()
            : await (await import("@deepseek-ai/dsh-host-directory-picker-native")).pickNativeDirectory(
                AbortSignal.timeout(10 * 60 * 1000),
              );
          return json(res, 200, folder);
        }
        if (["configureCalendarPush", "retryCalendarPush", "removeCalendarPush"].includes(method)) {
          const result = await calendarOperation(() => request(method, args));
          notify();
          return json(res, 200, result);
        }
        if (method === "addCalendarSubscription") {
          if (typeof args[0] !== "string" || typeof args[1] !== "string")
            throw new KaituError("缺少有效参数", "BAD_ARGS");
          const result = await addCalendarSubscription(ws, args[0], args[1], workspaceWriter());
          notify();
          return json(res, 200, result);
        }
        if (["projectBindGithub", "projectSync"].includes(method))
          return json(res, 200, await requestWriter.run(workspaceWriter(), () => request(method, args)));
        if (
          method === "onboardingMatterOrganize" ||
          (method === "workspaceBackup" && ["create", "connect"].includes(String(args[0])))
        ) {
          const result = await request(method, args, workspaceWriter());
          notify();
          return json(res, 200, result);
        }
        const backupRead =
          method === "workspaceBackup" &&
          ["status", "prompts", "gh-status", "inspect"].includes(String(args[0]));
        const relocate = method === "moveStorage" || (method === "workspaceBackup" && args[0] === "activate");
        let draftId: string | undefined;
        if (method === "openAi" && typeof args[0] === "string" && args[0].trim()) {
          if (args[0].length > 100000) throw new KaituError("请求内容过长", "BAD_ARGS");
          draftId = randomUUID();
          await exclusive(async () =>
            ws.writeJson(
              ".kaitu/cache/ai-draft.json",
              { id: draftId, text: args[0] },
              { internal: true, mode: 0o600 },
            ),
          );
        }
        if (method === "overview") {
          const body = await home.readFullOverview();
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(body);
        }
        if (method === "home") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          if (activeInbox === workspaceGeneration && inboxCount)
            return res.end(JSON.stringify({ ...home.read(), inboxCount }));
          return res.end(home.readSerialized());
        }
        const result =
          method === "openAi"
            ? await openAi()
            : method.startsWith("ask") || method === "projectGoalSuggest"
              ? await request(method, args)
              : relocate || method === "restoreVersion"
                ? await changeWorkspace(method, args)
                : productMutations.has(method) && !backupRead
                  ? await exclusive(() => request(method, args))
                  : await request(method, args);
        if (method === "selectPhoneConsumer" && !phoneConsumerStatus(ws).paused) scheduleInbox();
        if (method === "configureAutomation") await options.onAutomationChanged?.();
        if (productMutations.has(method) && !backupRead) notify();
        if (
          method === "openAi" &&
          draftId &&
          result &&
          typeof result === "object" &&
          "url" in result &&
          typeof result.url === "string"
        )
          return json(res, 200, { ...result, url: `${result.url}#kaitu-draft=${draftId}` });
        return json(res, 200, result ?? null);
      }
      if (req.method === "GET") {
        if (url.pathname === "/api/ask/teaching-frame" && options.ask) {
          const session = url.searchParams.get("session") ?? "";
          const call = url.searchParams.get("call") ?? "";
          const event = options.ask
            .events(session)
            .findLast(
              (event) =>
                event.type === "tool/result" &&
                (event.data.message as { toolCallId?: string; isError?: boolean })?.toolCallId === call &&
                !(event.data.message as { isError?: boolean })?.isError,
            );
          const html = event ? renderTeachingFrame(event.data.meta, call) : undefined;
          if (!html) return json(res, 404, { error: "找不到教学卡片" });
          // A separate HTTP document does not inherit the main page's script restriction.
          // Both response policy and iframe sandbox keep it away from workspace APIs/cookies.
          res.setHeader(
            "Content-Security-Policy",
            `${FRAME_CSP}; sandbox allow-scripts; frame-ancestors 'self'`,
          );
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          return res.end(html);
        }
        if (url.pathname === "/api/ask/events" && options.ask) {
          const id = url.searchParams.get("session") ?? "";
          const history = options.ask.events(id);
          const cursor = Number(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0);
          res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
          res.write(": connected\n\n");
          const send = (event: { id: number }) =>
            res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
          const unsubscribe = options.ask.subscribe(id, send);
          for (const event of history) if (event.id > cursor) send(event);
          const timer = setInterval(() => res.write(": heartbeat\n\n"), 15000);
          askClients.add(res);
          req.on("close", () => {
            unsubscribe();
            clearInterval(timer);
            askClients.delete(res);
          });
          return;
        }
        if (url.pathname.startsWith("/api/photos/")) {
          const photo = readPhoto(ws, decodeURIComponent(url.pathname.slice("/api/photos/".length)));
          res.writeHead(200, { "Content-Type": photo.contentType });
          return res.end(photo.bytes);
        }
        if (url.pathname === "/api/onboarding") return json(res, 200, onboardingStatus(ws));
        if (["/api/drive", "/api/sync"].includes(url.pathname)) return json(res, 200, syncStatus(ws));
        if (url.pathname === "/api/state") return json(res, 200, { ...readWorkbench(ws), watchError });
        if (url.pathname === "/api/history") return json(res, 200, await history(ws));
        if (url.pathname === "/api/events") {
          res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
          res.write(`event: inbox\ndata: ${activeInbox === workspaceGeneration ? inboxCount : 0}\n\n`);
          clients.add(res);
          req.on("close", () => clients.delete(res));
          return;
        }
        if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "接口不存在" });
        if (url.pathname === "/") {
          res.writeHead(200, { "Content-Type": MIME[".html"] });
          const locale = resolvePreferences(
            ws,
            options.systemLocale ?? req.headers["accept-language"],
          ).locale;
          let html = readFileSync(resolve(WEB_ROOT, "index.html"), "utf8");
          if (locale === "en")
            html = html
              .replace('<html lang="zh-CN"', '<html lang="en"')
              .replace("<title>人生开图</title>", "<title>Kaitu</title>");
          return res.end(options.plugins ? html.replace("<html ", "<html data-plugins ") : html);
        }
        const path = resolve(WEB_ROOT, `.${decodeURIComponent(url.pathname)}`);
        if (!path.startsWith(`${resolve(WEB_ROOT)}${sep}`) || !url.pathname.startsWith("/assets/")) {
          return json(res, 404, { error: "页面不存在" });
        }
        try {
          const content = readFileSync(path);
          res.writeHead(200, { "Content-Type": MIME[extname(path)] ?? "application/octet-stream" });
          return res.end(content);
        } catch {
          return json(res, 404, { error: "文件不存在" });
        }
      }
      if (url.pathname === "/api/photos/add") {
        const bytes = await body(req, MAX_PHOTO_BYTES);
        const result = await exclusive(() =>
          addPhotoBytes(ws, bytes, {
            pose: (url.searchParams.get("pose") ?? "other") as Pose,
            ts: url.searchParams.get("ts") ?? undefined,
            notes: url.searchParams.get("notes") ?? undefined,
            by: "user",
          }),
        );
        notify();
        return json(res, 200, result);
      }
      if (url.pathname === "/api/import/preview") {
        const source = url.searchParams.get("source") as ImportSource;
        const bytes = await body(req, MAX_UPLOAD_BYTES);
        const result = await exclusive(async () => {
          const name = url.searchParams.get("name") ?? "";
          const file = stageUpload(ws, source, name, bytes);
          try {
            const preview = await importUpload(ws, source, file, true, name);
            const token = randomUUID();
            uploads.set(token, {
              source,
              file,
              name,
              preview,
              digest: createHash("sha256").update(bytes).digest("hex"),
              expires: Date.now() + 30 * 60000,
            });
            return { token, preview };
          } catch (error) {
            discardUpload(ws, file);
            throw error;
          }
        });
        return json(res, 200, result);
      }
      const data = (await requestJson(req, MAX_JSON)) as Record<string, unknown>;
      const result = await exclusive(async () => {
        if (url.pathname === "/api/import/cancel") {
          const token = field(data, "token");
          const upload = uploads.get(token);
          if (upload) {
            discardUpload(ws, upload.file);
            uploads.delete(token);
          }
          return { ok: true };
        }
        switch (url.pathname) {
          case "/api/sync/enable":
          case "/api/sync/disable":
          case "/api/drive/enable":
          case "/api/drive/disable": {
            return withoutSnapshotTimer(async () => {
              workspaceGeneration++;
              await calendarQueue;
              await finishAskWrites();
              await phones.stop();
              const oldRoot = ws.root;
              try {
                await pauseWatching();
                await options.onWorkspaceChanging?.();
                if (!url.pathname.endsWith("enable"))
                  return await disableSync(ws, {
                    to: typeof data.to === "string" && data.to ? data.to : undefined,
                  });
                // 只有开启同步才要说明同步方式；关闭沿用原来的 {to}。
                const mode = url.pathname === "/api/drive/enable" ? "drive" : field(data, "mode");
                if (!["icloud", "drive", "nutstore"].includes(mode))
                  throw new KaituError("请选择 icloud、drive 或 nutstore", "BAD_ARGS");
                return await enableSync(ws, mode === "icloud" ? "icloud" : "drive", {
                  dir:
                    typeof data.dir === "string" && data.dir
                      ? data.dir
                      : typeof data.driveDir === "string" && data.driveDir
                        ? data.driveDir
                        : undefined,
                  name: typeof data.name === "string" ? data.name : undefined,
                  ...(mode === "nutstore" ? { provider: "nutstore" as const } : {}),
                });
              } finally {
                try {
                  await resumeWatching();
                  if (ws.root !== oldRoot) {
                    aiChild?.kill();
                    aiChild = undefined;
                    aiReady = undefined;
                  }
                  if (!closed) await options.onWorkspaceChanged?.();
                } finally {
                  if (!closed) {
                    options.ask?.relocate(ws.root);
                    phones.start();
                  }
                }
              }
            });
          }
          case "/api/projects/sync":
            return typeof data.slug === "string" ? syncProject(ws, data.slug) : syncProjects(ws);
          case "/api/photos/delete":
            return removePhoto(ws, field(data, "id"), { by: "user" });
          case "/api/proposal": {
            const result = await decideProposal(
              ws,
              field(data, "id"),
              field(data, "decision") as "confirmed" | "rejected",
            );
            return { ...result, calendarPush: calendarPush.settings() };
          }
          case "/api/tasks/done":
            return completeTask(ws, field(data, "id"), { by: "user" });
          case "/api/next":
            statusFile = relativeStatusFile(data.file);
            return completeNext(ws, field(data, "file"), field(data, "id"));
          case "/api/memory/delete":
            return removeMemory(ws, field(data, "file"), { by: "user" });
          case "/api/restore": {
            return withoutSnapshotTimer(async () => {
              workspaceGeneration++;
              await calendarQueue;
              await finishAskWrites();
              await phones.stop();
              try {
                await pauseWatching();
                return await restore(ws, field(data, "version"));
              } finally {
                try {
                  await resumeWatching();
                } finally {
                  if (!closed) {
                    options.ask?.relocate(ws.root);
                    phones.start();
                  }
                }
              }
            });
          }
          case "/api/import/confirm": {
            return withoutSnapshotTimer(async () => {
              await saveExternal();
              const token = field(data, "token");
              const upload = uploads.get(token);
              if (!upload || upload.expires < Date.now())
                throw new KaituError("预览已过期，请重新选择文件", "CONFLICT");
              try {
                return await withImportUpload(
                  ws,
                  upload.source,
                  upload.file,
                  upload.name,
                  upload.digest,
                  async (run) => {
                    const preview = await run(true);
                    if (JSON.stringify(preview) !== JSON.stringify(upload.preview))
                      throw new KaituError("文件夹已变化，请重新预览后确认", "CONFLICT");
                    const before = (await history(ws, { limit: 1 }))[0]?.oid;
                    return { result: await run(false), before };
                  },
                );
              } finally {
                uploads.delete(token);
                discardUpload(ws, upload.file);
              }
            });
          }
          default:
            throw new KaituError("接口不存在", "NOT_FOUND");
        }
      });
      if (url.pathname === "/api/proposal") syncCalendar();
      notify();
      json(res, 200, result);
    } catch (error) {
      const locale =
        resolvePreferences(ws, options.systemLocale ?? req.headers["accept-language"]).locale ?? "zh-CN";
      // 独立引擎来自另一个 bundle，使用共同的名称和错误码。
      const io = error as NodeJS.ErrnoException;
      const relocating = [
        "/api/product/moveStorage",
        "/api/drive/enable",
        "/api/drive/disable",
        "/api/sync/enable",
        "/api/sync/disable",
      ].includes(req.url ?? "");
      if (relocating && error instanceof AggregateError)
        return json(res, 409, {
          code: "RELOCATION_INCOMPLETE",
          error: pick(
            locale,
            "资料搬移未完成，也未能完全撤销。请保留原目录、目标目录和本机状态，不要覆盖，先核对备份。",
            "The move could not be fully undone. Keep the original folder, destination and local state; check your backup before overwriting anything.",
          ),
        });
      if (
        relocating &&
        (io.code === "EBUSY" || (io.syscall === "rename" && (io.code === "EPERM" || io.code === "EACCES")))
      )
        return json(res, 409, {
          code: "RELOCATION_BLOCKED",
          error: pick(
            locale,
            "无法移动资料文件夹。请关闭正在使用它的程序，并检查源目录和目标目录的写入权限。",
            "Kaitu could not move the folder. Close apps using it and check write access to the source and destination.",
          ),
        });
      const known =
        error instanceof KaituError || (error instanceof Error && error.name === "KaituError")
          ? (error as KaituError)
          : null;
      const code = known && /^[A-Z][A-Z0-9_]{0,63}$/.test(known.code) ? known.code : "BAD_REQUEST";
      const status =
        code === "CONFLICT" ? 409 : code === "TOO_LARGE" ? 413 : code === "NOT_FOUND" ? 404 : 400;
      json(res, status, {
        ...(req.url?.startsWith("/api/product/ask") ||
        req.url?.startsWith("/api/product/result") ||
        req.url === "/api/product/onboardingMatterOrganize"
          ? { code }
          : {}),
        error: known
          ? uiErrorMessage(known, locale, statusFile)
          : req.url?.startsWith("/api/product/ask")
            ? pick(
                locale,
                "AI 连接未完成，请检查连接设置后重试",
                "The AI connection could not complete. Check connection settings and retry.",
              )
            : pick(
                locale,
                "请求未完成，请检查文件格式后重试",
                "The request could not be completed. Check the input and retry.",
              ),
      });
    }
  });
  const close = async () => {
    if (aiChild?.pid) {
      if (process.platform === "win32") aiChild.kill();
      else {
        try {
          process.kill(-aiChild.pid, "SIGTERM");
        } catch {
          /* 自建进程组已退出。 */
        }
      }
    }
    closed = true;
    cancelGithubCliLogin();
    stopWatching();
    unwatchFile(backupState, backupChanged);
    clearTimeout(inboxTimer);
    inboxTimer = undefined;
    clearTimeout(refreshTimer);
    clearTimeout(saveTimer);
    clearInterval(heartbeat);
    for (const client of [...clients, ...askClients]) client.end();
    await phones.stop();
    await collectors.stop();
    stopAtlas();
    stopBackup();
    stopProjectSync();
    weather.stop();
    stopOrganizer();
    await stopPhone();
    clearInterval(calendarTimer);
    await options.ask?.close();
    files.dispose();
    const errors: unknown[] = [];
    try {
      await disposeNoteIndex(ws);
    } catch (error) {
      errors.push(error);
    }
    try {
      await exclusive(async () => {
        await calendarQueue;
        await saveExternal();
      });
    } catch (error) {
      errors.push(error);
    }
    try {
      await home.close({ refresh: true });
      for (const upload of uploads.values()) discardUpload(ws, upload.file);
    } catch (error) {
      errors.push(error);
    }
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 1) throw new AggregateError(errors, "UI shutdown failed");
    if (errors.length) throw errors[0];
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(requestedPort, "127.0.0.1", resolve);
    });
  } catch (error) {
    watcher?.close();
    unwatchFile(backupState, backupChanged);
    stopAtlas();
    await home.close();
    stopBackup();
    stopProjectSync();
    weather.stop();
    stopOrganizer();
    await stopPhone();
    clearInterval(calendarTimer);
    for (const external of externalWatchers) external.close();
    clearInterval(heartbeat);
    stopPolling();
    clearTimeout(inboxTimer);
    inboxTimer = undefined;
    clearTimeout(refreshTimer);
    clearTimeout(saveTimer);
    throw error;
  }
  collectors.start();
  phones.start();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无法取得监听端口");
  port = address.port;
  // 启动前已有的改动也走后台保存；与提交共用一次盘点，不另做全量查找。
  setImmediate(() => {
    if (closed) return;
    // createHomeCache already checked the persisted projection against the current originals.
    changedFile("工作区", false);
    scheduleInbox();
  });
  const url = `http://127.0.0.1:${port}`;
  if (options.open !== false) {
    const command =
      process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
    const child = spawn(command, [url], { detached: true, stdio: "ignore" });
    child.on("error", () => console.error(`请在浏览器打开 ${url}`));
    child.unref();
  }
  return { url, port, close };
}
