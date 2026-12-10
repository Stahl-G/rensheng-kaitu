import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  type AgentConnectionId,
  KaituError,
  ONBOARDING,
  type Workspace,
  addMemory,
  addPhoto,
  agentCanRead,
  cancelOnboardingPreview,
  cancelTask,
  captureMemory,
  completeTask,
  confirmOnboardingSetup,
  createProject,
  disableDrive,
  draftOnboardingMatter,
  driveStatus,
  enableDrive,
  explorationCommandSchema,
  fileImportSources,
  history,
  importMemories,
  importSources,
  inboxNoteDone,
  inboxNotes,
  learningCheckinSchema,
  lifeMap,
  linkProject,
  listInvestments,
  listLearning,
  listMemories,
  listProjects,
  listTasks,
  logProject,
  memoryCaptureSchema,
  memoryInput,
  memoryType,
  onboardingMatterSuggestionSchema,
  onboardingSetupSchema,
  onboardingStatus,
  parseFrontmatter,
  pendingWorkspaceFiles,
  previewOnboardingMemory,
  previewOnboardingSetup,
  processInbox,
  projectDirectory,
  proposeAgentDocument,
  proposeTask,
  publicRecords,
  readAgentFile,
  readExperienceImports,
  readExploration,
  readLearning,
  readOnboardingMatter,
  readPhases,
  readProject,
  readRecords,
  recordOnboardingAiConnection,
  removeMemory,
  removePhoto,
  resolvePlace,
  saveLearningCheckin,
  saveOnboardingChoices,
  searchChats,
  searchMemories,
  setProject,
  snapshot,
  snapshotNow,
  startLearning,
  startLearningSchema,
  stringifyFrontmatter,
  syncProject,
  syncProjects,
  updateMemory,
  writeAgentRecord,
  writeAgentsMd,
  writeExploration,
  writeProjectView,
} from "@kaitu/core";
import { z } from "zod";
import type { Context, MutationQueue } from "./dsh.js";
import { archiveHandoffs, listFiles, writeFiles } from "./workspace-files.js";

const text = z.string().min(1);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// 用户指定的本机导入原件可在工作区外；只有专用解析器读原件，写入仍经 Workspace。
function inputPath(ws: Workspace, path: string): string {
  return isAbsolute(path) ? path : ws.resolve(path);
}
const fields = z.record(z.string(), z.unknown());
// 名字不写时取正文开头。
const memory = z.object({
  type: z.string().describe("preference、fact、context、person、decision"),
  name: z.string().optional(),
  text,
  source: z.string().optional(),
  sensitive: z.boolean().optional(),
});
const task = z
  .object({
    title: text,
    due: text.optional(),
    remind_at: text.optional(),
    project: text.optional(),
    investment: text.optional(),
    notes: text.optional(),
    source: text.optional(),
  })
  .strict();
const link = z
  .object({ path: text, role: z.enum(["manuscript", "repo", "folder"]), include: z.array(text).optional() })
  .strict();
const next = z
  .object({
    id: text,
    title: text,
    status: z.enum(["todo", "proposed", "done", "skipped"]),
    priority: z.enum(["high", "normal", "low"]).optional(),
    due: text.nullable().optional(),
    estimate: text.nullable().optional(),
  })
  .passthrough();

// The SDK supplies the calling Agent on each tool invocation, including nested calls.
interface WorkflowExecution {
  readonly signal: AbortSignal;
  readonly agent?: {
    readonly model: { current(): { readonly provider: string } | undefined };
    readonly ctx: { llm?: { listProviders(): { id: string; name: string }[] } };
  };
}

function connectionName({ agent }: WorkflowExecution): string {
  const route = agent?.model.current()?.provider;
  if (!route) return "AI";
  const name = agent?.ctx.llm
    ?.listProviders()
    .find((item) => item.id === route)
    ?.name.trim();
  return name && name !== route ? name : "AI";
}

export function registerWorkflowTools(
  ctx: Context,
  workspace: Workspace | (() => Workspace),
  queue: MutationQueue,
  connection: AgentConnectionId = "local-ask",
) {
  const getWorkspace = typeof workspace === "function" ? workspace : () => workspace;
  const visibleMemories = (ws: Workspace, rows: ReturnType<typeof listMemories>) =>
    rows.filter((row) => agentCanRead(ws, `memory/${row.file}`, connection));
  function register<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    run: (ws: Workspace, input: z.infer<T>, actor: string) => unknown | Promise<unknown>,
    readOnly: boolean | ((input: z.infer<T>) => boolean) = false,
  ) {
    ctx.tools.register({
      name,
      description,
      parameters: { ...z.toJSONSchema(schema), type: "object" } as Record<string, unknown>,
      output: {
        schema: { type: "object", additionalProperties: true },
        render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      },
      execute: (args, exec: WorkflowExecution) =>
        queue(async () => {
          try {
            exec.signal.throwIfAborted();
            const input = schema.parse(args);
            const ws = getWorkspace();
            if (!(typeof readOnly === "function" ? readOnly(input) : readOnly))
              recordOnboardingAiConnection(ws, "DSH");
            return { ok: true, result: await run(ws, input, connectionName(exec)) };
          } catch (error) {
            return {
              ok: false,
              ...(error instanceof KaituError && error.code === "CLOUD_UNAVAILABLE"
                ? { code: error.code }
                : {}),
              error: (error as Error).message,
            };
          }
        }),
    });
  }
  register(
    "kaitu_learning",
    '学习主题：list/read 读已存资料，start 保存主题与来源，save 追加用户实际表达的理解、疑问与下一步。读取参数 {"action":"read","topic":"主题ID"}。保存参数 {"action":"save","input":{"topic":"主题ID","understanding":"理解","questions":"疑问","next":"下一步","operationId":"唯一请求ID"}}；这五个字段全部放在 input 内，理解、疑问、下一步均为字符串，无内容用空字符串。不能把 AI 的讲解写成用户已学会。不要自动完成下一步；completedNextId 仅在用户明确完成时传，并传入读取时的 completedNextTitle；任务已变化先重新读取。每次 save 用一个 operationId；结果不确定时重试沿用该 ID，另一次学习用新 ID。',
    z.discriminatedUnion("action", [
      z.object({ action: z.literal("list") }).strict(),
      z.object({ action: z.literal("read"), topic: text }).strict(),
      z.object({ action: z.literal("start"), input: startLearningSchema }).strict(),
      z.object({ action: z.literal("save"), input: learningCheckinSchema }).strict(),
    ]),
    (ws, input) => {
      switch (input.action) {
        case "list":
          return listLearning(ws);
        case "read":
          return readLearning(ws, input.topic);
        case "start":
          return startLearning(ws, input.input);
        case "save":
          return saveLearningCheckin(ws, input.input);
      }
    },
  );
  register(
    "kaitu_onboarding",
    "首次使用：保存原文后的整理草稿、内容与清单、选择和记忆预览。草稿只进待核对，用户采纳才生成待办。",
    z.discriminatedUnion("action", [
      z.object({ action: z.literal("matter-read"), source: text }).strict(),
      z
        .object({ action: z.literal("matter-draft"), source: text, draft: onboardingMatterSuggestionSchema })
        .strict(),
      z.object({ action: z.literal("status") }).strict(),
      z
        .object({
          action: z.literal("choose"),
          choices: z
            .object({
              seen: z.boolean().optional(),
              starts: z.array(z.enum(ONBOARDING.starts.map((item) => item.id))).optional(),
              skipped: z
                .array(
                  z.enum(["memory", "ai", "plan", ...ONBOARDING.sources.map((item) => item.id)] as const),
                )
                .optional(),
              memoryAi: z.enum(ONBOARDING.ais.map((item) => item.id)).optional(),
              aiChoice: z.enum(ONBOARDING.aiChoices.map((item) => item.id)).optional(),
            })
            .strict(),
        })
        .strict(),
      z
        .object({ action: z.literal("preview"), text, ai: z.enum(ONBOARDING.ais.map((item) => item.id)) })
        .strict(),
      z.object({ action: z.literal("cancel"), token: text }).strict(),
      z.object({ action: z.literal("setup-preview"), input: onboardingSetupSchema }).strict(),
      z.object({ action: z.literal("setup-confirm"), token: text }).strict(),
    ]),
    (ws, input) => {
      switch (input.action) {
        case "matter-read":
          return readOnboardingMatter(ws, input.source);
        case "matter-draft":
          return draftOnboardingMatter(ws, input.source, input.draft);
        case "setup-preview":
          return previewOnboardingSetup(ws, input.input);
        case "setup-confirm":
          return confirmOnboardingSetup(ws, input.token);
        case "status":
          return onboardingStatus(ws);
        case "choose":
          return saveOnboardingChoices(ws, input.choices);
        case "preview":
          return previewOnboardingMemory(ws, input.text, input.ai);
        case "cancel":
          cancelOnboardingPreview(ws, input.token);
          return { ok: true };
      }
    },
    (input) => input.action === "preview" || input.action === "cancel",
  );
  register("kaitu_investment_list", "列出项目、学习主题与长期投入。", z.object({}).strict(), (ws) =>
    listInvestments(ws),
  );
  register("kaitu_phase_list", "读取阶段建议与用户回顾。", z.object({}).strict(), (ws) => readPhases(ws));
  register("kaitu_exploration_read", "读取方向、依据、尝试与认识变化。", z.object({}).strict(), (ws) =>
    readExploration(ws),
  );
  register(
    "kaitu_experience_imports",
    "读取足迹来源与导入状态，来源与批次控制由用户在界面处理。",
    z.object({}).strict(),
    (ws) => readExperienceImports(ws),
  );
  register(
    "kaitu_exploration_write",
    "记录方向建议、尝试与结果。修改带预期版本；AI 不能替用户决定方向状态。",
    z.object({ command: explorationCommandSchema }).strict(),
    (ws, { command }) => writeExploration(ws, command, "agent"),
  );
  register(
    "kaitu_records",
    "查询或修订记录。日期按工作区时区；删除超过十条须确认。",
    z.discriminatedUnion("operation", [
      z
        .object({ operation: z.literal("list"), type: text, from: date.optional(), to: date.optional() })
        .strict(),
      z
        .object({
          operation: z.literal("update"),
          type: text,
          id: text,
          fields,
          expected_revision: z.number().int().min(1).optional(),
        })
        .strict(),
      z.object({ operation: z.literal("delete"), type: text, id: text }).strict(),
    ]),
    (ws, input, actor) =>
      input.operation === "list"
        ? publicRecords(ws, input.type, readRecords(ws, input.type, input), connection)
        : writeAgentRecord(
            ws,
            input.operation,
            input.type,
            actor,
            input.operation === "update" ? input.fields : {},
            input.id,
            input.operation === "update" ? input.expected_revision : undefined,
          ),
  );
  register(
    "kaitu_restore",
    "提出恢复建议，不执行恢复。用户须在设置的版本历史里选择版本并点击确认恢复。",
    z.object({ version: text, path: text.optional() }).strict(),
    async (ws, { version, path }) => {
      const versions = (await history(ws)).filter((item) => item.oid.startsWith(version));
      if (versions.length !== 1) throw new Error("请从版本历史中选择唯一的版本");
      return {
        status: "requires_user_confirmation",
        version: versions[0],
        path: path ?? null,
        next: {
          zh: "请在设置 → 版本历史选择该版本，核对后点击确认恢复。界面恢复整个工作区。",
          en: "Select this version in Settings → Version history, review it and click Restore. This restores the whole workspace.",
        },
      };
    },
    true,
  );
  register(
    "kaitu_search_chats",
    "检索已导入的历史对话，返回来源路径。",
    z.object({ query: text, limit: z.number().int().min(1).max(100).optional() }).strict(),
    (ws, { query, limit }) => searchChats(ws, query, { limit }),
  );
  register(
    "kaitu_workspace",
    "读写开图文档、列目录、保存版本或归档交接。批量文件会一起校验；规则与目标须先确认。",
    z.discriminatedUnion("operation", [
      z.object({ operation: z.literal("read"), path: text }).strict(),
      z.object({ operation: z.literal("list"), path: z.string() }).strict(),
      z
        .object({
          operation: z.literal("write"),
          files: z.array(z.object({ path: text, content: z.string() }).strict()).min(1),
        })
        .strict(),
      z.object({ operation: z.literal("snapshot"), message: text }).strict(),
      z.object({ operation: z.literal("agents-md") }).strict(),
      z.object({ operation: z.literal("archive-handoffs"), files: z.array(text).min(1), date }).strict(),
    ]),
    async (ws, input, actor) => {
      switch (input.operation) {
        case "read":
          return { path: input.path, content: readAgentFile(ws, input.path, connection) };
        case "list":
          if (!agentCanRead(ws, input.path, connection)) throw new Error("这个连接不能读取该目录");
          return listFiles(ws, input.path).filter((entry) =>
            agentCanRead(ws, `${input.path}/${entry.name}`.replace(/^\//, ""), connection),
          );
        case "write":
          return writeFiles(ws, input.files, false);
        case "snapshot":
          return { version: await snapshot(ws, `${actor}：${input.message}`) };
        case "agents-md":
          writeAgentsMd(ws);
          return { version: await snapshot(ws, `${actor} 刷新了 Agent 入口`) };
        case "archive-handoffs":
          return archiveHandoffs(ws, input.files, input.date);
      }
    },
  );
  register(
    "kaitu_memory_capture",
    "自然事实、偏好、决定自动保存，不逐条确认；AI估算/建议必须标来源和不确定性。临时、引用、假设不入长期记忆。先消解实体/时间/单位/上下文，仍影响行为的冲突交conflict。更正用replaces/expected；重试复用idempotency_key；回执含回读和撤销file。",
    z.object(memoryCaptureSchema.shape).strict(),
    (ws, input) =>
      captureMemory(ws, input, {
        scheduleVersion: (message) => {
          void queue(async () => {
            const version = await snapshotNow(ws, message);
            if (!version && (await pendingWorkspaceFiles(ws)).length) throw new Error("版本尚未保存");
          }).catch((error) => console.error("记忆文件已保存，可单条撤销；版本保存失败", error));
        },
      }),
  );
  register(
    "kaitu_memory",
    "记忆增删查与批量导入预览。import 只预览；用户在搬记忆界面粘贴、核对后确认保存。敏感个人内容标 sensitive；自然表达用 kaitu_memory_capture 保留分类与原话。",
    z.discriminatedUnion("operation", [
      z.object({ operation: z.literal("list") }).strict(),
      z.object({ operation: z.literal("search"), query: text }).strict(),
      z.object({ operation: z.literal("add"), entry: memory }).strict(),
      z
        .object({
          operation: z.literal("update"),
          file: text,
          patch: memory.omit({ source: true }).partial(),
        })
        .strict(),
      z.object({ operation: z.literal("delete"), file: text }).strict(),
      z
        .object({
          operation: z.literal("import"),
          entries: z.array(memory),
          dryRun: z.literal(true).default(true),
        })
        .strict(),
    ]),
    (ws, input, actor) => {
      switch (input.operation) {
        case "list":
          return visibleMemories(ws, listMemories(ws));
        case "search":
          return visibleMemories(ws, searchMemories(ws, input.query));
        case "add":
          return addMemory(ws, memoryInput(input.entry), { by: "agent", actor });
        case "update": {
          const type = input.patch.type === undefined ? undefined : memoryType(input.patch.type);
          if (input.patch.type !== undefined && !type)
            throw new Error("记忆类型只能是 preference、fact、context、person、decision");
          return updateMemory(ws, input.file, { ...input.patch, type }, { actor });
        }
        case "delete":
          return removeMemory(ws, input.file, { actor });
        case "import":
          return importMemories(ws, input.entries.map(memoryInput), { dryRun: true });
      }
    },
    (input) => input.operation === "import",
  );
  register(
    "kaitu_tasks",
    "提议、查询、完成或取消待办；新建建议等待用户在今天页采纳。",
    z.discriminatedUnion("operation", [
      z
        .object({
          operation: z.literal("list"),
          status: z.enum(["proposed", "open", "done", "cancelled", "all"]).optional(),
          dueBefore: text.optional(),
        })
        .strict(),
      z.object({ operation: z.literal("add"), task }).strict(),
      z.object({ operation: z.enum(["done", "cancel"]), id: text }).strict(),
    ]),
    (ws, input, actor) =>
      input.operation === "list"
        ? listTasks(ws, input)
        : input.operation === "add"
          ? proposeTask(ws, input.task, actor)
          : input.operation === "done"
            ? completeTask(ws, input.id, { by: "agent", actor })
            : cancelTask(ws, input.id, { by: "agent", actor }),
  );
  register(
    "kaitu_inbox",
    "读取待整理笔记、完成后归档，或立即处理稳定的收件箱文件。",
    z.discriminatedUnion("operation", [
      z.object({ operation: z.enum(["notes", "process"]) }).strict(),
      z.object({ operation: z.literal("done"), path: text }).strict(),
    ]),
    (ws, input, actor) =>
      input.operation === "notes"
        ? inboxNotes(ws)
        : input.operation === "done"
          ? inboxNoteDone(ws, input.path, actor)
          : processInbox(ws),
  );
  register(
    "kaitu_import",
    `导入用户指定的本机文件（${fileImportSources.map((id) => importSources[id].name).join("、")}），path 可为绝对路径。只预览数量，不执行导入。用户须在设置 → 同步与备份 → 资料 → 导入文件选择对应类型，重新选择文件、核对并点击确认导入。`,
    z
      .object({
        source: z.enum(fileImportSources),
        path: text,
        dryRun: z.literal(true).default(true),
        calendar: text.optional(),
        from: date.optional(),
        to: date.optional(),
      })
      .strict(),
    (ws, { source, path, ...options }) =>
      importSources[source].run(ws, inputPath(ws, path), { ...options, dryRun: true }),
    true,
  );
  register(
    "kaitu_photos",
    "保存用户指定的本机体态照片原件、列出照片或删除照片及记录。path 可为绝对路径。",
    z.discriminatedUnion("operation", [
      z.object({ operation: z.literal("list") }).strict(),
      z
        .object({
          operation: z.literal("add"),
          path: text,
          pose: z.enum(["front", "side", "back", "other"]),
          ts: text.optional(),
          notes: text.optional(),
        })
        .strict(),
      z.object({ operation: z.literal("delete"), id: text }).strict(),
    ]),
    (ws, input, actor) =>
      input.operation === "list"
        ? readRecords(ws, "photo")
        : input.operation === "delete"
          ? removePhoto(ws, input.id, { by: "agent", actor })
          : addPhoto(ws, inputPath(ws, input.path), { ...input, by: "agent" }),
  );
  register(
    "kaitu_life_map",
    "查询人生地图或按城市名检索离线地点候选。",
    z.object({ name: text.optional(), country: text.optional() }).strict(),
    (ws, { name, country }) => (name ? resolvePlace(name, country) : lifeMap(ws)),
  );
  register(
    "project_view_write",
    "写入项目自定义 view.json，按 schema 校验。",
    z.object({ slug: text, view: z.unknown() }).strict(),
    (ws, { slug, view }) => writeProjectView(ws, slug, view),
  );
  register(
    "kaitu_projects",
    "项目建档、链接、进度同步和文档读写。链接目录只读。",
    z.discriminatedUnion("operation", [
      z.object({ operation: z.literal("list") }).strict(),
      z
        .object({
          operation: z.literal("new"),
          title: text,
          kind: z.enum(["work", "learning", "personal"]),
        })
        .strict(),
      z.object({ operation: z.literal("show"), slug: text }).strict(),
      z.object({ operation: z.literal("sync"), slug: text.optional() }).strict(),
      z.object({ operation: z.literal("link"), slug: text, link }).strict(),
      z
        .object({
          operation: z.literal("set"),
          slug: text,
          patch: z
            .object({
              stage: z.enum(["idea", "active", "paused", "done"]).optional(),
              next: z.array(next).optional(),
              progress: z
                .object({ label: text, current: z.number(), target: z.number(), unit: text.optional() })
                .nullable()
                .optional(),
              blocked: z.array(z.unknown()).optional(),
            })
            .strict(),
        })
        .strict(),
      z.object({ operation: z.literal("log"), slug: text, text, date: date.optional() }).strict(),
      z.object({ operation: z.literal("project-read"), slug: text, path: text }).strict(),
      z
        .object({
          operation: z.literal("project-write"),
          slug: text,
          path: z.enum(["notes.md", "log.md"]),
          content: z.string(),
        })
        .strict(),
      z
        .object({
          operation: z.literal("linked-read"),
          slug: text,
          linkIndex: z.number().int().min(0),
          path: text,
        })
        .strict(),
    ]),
    async (ws, input, actor) => {
      switch (input.operation) {
        case "list":
          return listProjects(ws);
        case "new":
          return createProject(ws, input);
        case "show":
          return readProject(ws, input.slug);
        case "sync":
          return input.slug ? syncProject(ws, input.slug) : syncProjects(ws);
        case "link":
          return linkProject(ws, input.slug, input.link);
        case "set": {
          const project = readProject(ws, input.slug);
          const content = proposeAgentDocument(
            `${project.dir}/STATUS.md`,
            stringifyFrontmatter({ ...project.data, ...input.patch }, project.body),
            stringifyFrontmatter(project.data, project.body),
          );
          return setProject(ws, input.slug, parseFrontmatter(content).data);
        }
        case "log":
          return logProject(ws, input.slug, input.text, { date: input.date, by: "agent" });
        case "project-read": {
          if (!["STATUS.md", "notes.md", "log.md", "view.json"].includes(input.path))
            throw new Error("只读取项目状态、笔记、日志和视图");
          return { content: ws.readText(`${projectDirectory(ws, input.slug)}/${input.path}`) };
        }
        case "project-write": {
          ws.writeText(`${projectDirectory(ws, input.slug)}/${input.path}`, input.content, {
            internal: true,
          });
          return { version: await snapshot(ws, `${actor} 更新了项目文档`) };
        }
        case "linked-read": {
          const item = readProject(ws, input.slug).data.links[input.linkIndex];
          if (!item) throw new Error("链接不存在");
          const root = realpathSync(
            item.path.startsWith("~/") ? join(homedir(), item.path.slice(2)) : item.path,
          );
          const path = realpathSync(resolve(root, input.path));
          const rel = relative(root, path);
          if (
            rel.startsWith("..") ||
            rel.split(/[\\/]/).some((part) => part.startsWith(".")) ||
            !/\.md$/i.test(path)
          )
            throw new Error("只读链接目录内 Markdown");
          return { content: readFileSync(path, "utf8") };
        }
      }
    },
  );
  register(
    "kaitu_drive",
    "查看同步状态；用户选择开启或关闭后迁移工作区。不会安装或授权云端服务。",
    z.discriminatedUnion("operation", [
      z.object({ operation: z.literal("status") }).strict(),
      z
        .object({ operation: z.literal("enable"), driveDir: text.optional(), confirmed: z.boolean() })
        .strict(),
      z.object({ operation: z.literal("disable"), to: text.optional(), confirmed: z.boolean() }).strict(),
    ]),
    (ws, input) => {
      if (input.operation === "status") return driveStatus(ws);
      if (!input.confirmed) throw new Error("迁移工作区须先获得用户确认");
      return input.operation === "enable"
        ? enableDrive(ws, { driveDir: input.driveDir })
        : disableDrive(ws, { to: input.to });
    },
  );
}
