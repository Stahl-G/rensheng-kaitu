import { isAbsolute } from "node:path";
import {
  type AgentConnectionId,
  type ExperienceInput,
  KaituError,
  Workspace,
  addExperiences,
  addRecord,
  defaultRoot,
  history,
  isExplorationType,
  listRecordTypes,
  readStatus,
  recordOnboardingAiConnection,
  recordReference,
  snapshot,
  validateWorkspace,
  workspaceAgentGuide,
} from "@kaitu/core";
import type { Context, MutationQueue } from "./dsh.js";
import { registerLearningAids } from "./learning-tools.js";
import { skillToolGuide } from "./skills.js";
import { registerWorkflowTools } from "./workflow-tools.js";

export const name = "kaitu";
export const inject = ["tools", "systemPrompt"];

export interface Config {
  connection?: AgentConnectionId;
  workspace?: string;
  enableAutomation?: boolean;
  /** false：后台工作交给开图 App（同一工作区不跑两遍），插件只提供页面和工具。 */
  automation?: boolean;
  /** true：开图 App 自己的 profile，侧栏和首页换成开图标志。装进 DSH 当插件时不换。 */
  brand?: boolean;
}

const instructions = [
  "这是用户的开图工作区。需要字段时调用 kaitu_status 并传 type，只取该类型的规范。",
  "能合理估算的（饮食份量、热量、营养）按常见份量直接估算写入，误差写进 uncertainty，记录后一句话说明假设，不追问；时间缺省为现在。只有无法估算且会让记录失去意义时才问一次。session_id 这类编号自己生成。只用开图工具写记录，回复要短。",
  "日常记录直接写；外部日历、批量导入、规则与目标变更须确认。地点经历可批量提交。",
  "地点经历用 kaitu_add_experience，只给城市名和国家代码，不给坐标；计划中的行程用 planned。",
  "以工具结果确认写入；version 为空时不要声称已保存版本。",
].join("\n");

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("参数必须是对象");
  return value as Record<string, unknown>;
}

function parameters(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}

/** SDK 注册时不打开资料；主程序已经负责工作区准备，实际工具调用时仅打开它。 */
export function applyDeferred(
  ctx: Context,
  config: Config & { hostSavesRecordVersions?: boolean } = {},
): MutationQueue {
  return apply(
    ctx,
    config,
    () => new Workspace(config.workspace ?? defaultRoot(), { maintain: false }),
    config.hostSavesRecordVersions === true,
  );
}

export function apply(
  ctx: Context,
  config: Config = {},
  workspace?: Workspace | (() => Workspace),
  hostSavesRecordVersions = false,
): MutationQueue {
  if (config.workspace !== undefined && !isAbsolute(config.workspace)) {
    throw new Error("workspace 必须是绝对路径");
  }
  let opened: Workspace | undefined;
  const getWorkspace = () => {
    const ws =
      opened ??
      (typeof workspace === "function"
        ? workspace()
        : (workspace ?? new Workspace(config.workspace ?? defaultRoot())));
    if (ws.isUnavailable(".kaitu/config.json"))
      throw new KaituError("工作区配置尚未从云盘下载", "CLOUD_UNAVAILABLE");
    if (!ws.exists(".kaitu/config.json")) {
      if (ws.isUnavailable("WORKSPACE-MOVED.md"))
        throw new KaituError("工作区迁移说明尚未从云盘下载", "CLOUD_UNAVAILABLE");
      throw new Error(`${ws.root} 还不是开图工作区，先运行 kaitu init`);
    }
    opened = ws;
    return ws;
  };
  ctx.systemPrompt?.section({
    name: "kaitu:workspace",
    order: 3000,
    text: `${workspaceAgentGuide()}\n${instructions}\n${skillToolGuide}`,
    interpolate: false,
  });

  // 同一插件的调用排队，避免并行写入时争抢版本库。
  let pending: Promise<unknown> = Promise.resolve();
  const queue: MutationQueue = (run) => {
    const result = pending.then(run);
    pending = result.catch(() => {});
    return result;
  };
  registerWorkflowTools(ctx, getWorkspace, queue, config.connection ?? "local-ask");
  registerLearningAids(ctx);
  function register(
    toolName: string,
    description: string,
    schema: ReturnType<typeof parameters>,
    run: (ws: Workspace, args: Record<string, unknown>) => unknown | Promise<unknown>,
  ) {
    ctx.tools.register({
      name: toolName,
      description,
      parameters: schema,
      output: {
        schema: { type: "object", additionalProperties: true },
        render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      },
      execute(args, exec) {
        const result = pending.then(async () => {
          try {
            exec.signal.throwIfAborted();
            const input = object(args);
            for (const key of Object.keys(input)) {
              if (!Object.hasOwn(schema.properties, key)) throw new Error(`未知参数：${key}`);
            }
            const ws = getWorkspace();
            recordOnboardingAiConnection(ws, "DSH");
            return JSON.parse(JSON.stringify(await run(ws, input)));
          } catch (error) {
            return {
              ok: false,
              ...(error instanceof KaituError && error.code === "CLOUD_UNAVAILABLE"
                ? { code: error.code }
                : {}),
              error: error instanceof Error ? error.message : String(error),
            };
          }
        });
        pending = result;
        return result;
      },
    });
  }

  register(
    "kaitu_status",
    `查看工作区、今天现状与可用记录类型；传 type 查看字段规范。${ctx.systemPrompt ? "" : instructions}`,
    parameters({ type: { type: "string", minLength: 1, description: "要查看字段规范的记录类型，可省略" } }),
    (ws, args) => {
      if (args.type !== undefined && (typeof args.type !== "string" || !args.type.trim())) {
        throw new Error("type 必须是非空字符串");
      }
      if (typeof args.type === "string")
        return {
          ok: true,
          workspace: ws.root,
          timeZone: ws.timeZone(),
          recordTypes: [args.type],
          reference: recordReference(ws, args.type),
        };
      return {
        ok: true,
        workspace: ws.root,
        timeZone: ws.timeZone(),
        summary: readStatus(ws, new Date(), config.connection ?? "local-ask"),
        recordTypes: listRecordTypes(ws).map(({ type }) => type),
      };
    },
  );
  register(
    "kaitu_add_record",
    "按字段规范新增一条记录并保存版本。先 kaitu_status 查看规范；能估算的字段直接估算，不追问。",
    parameters(
      {
        type: { type: "string", minLength: 1, description: "记录类型，如 workout" },
        fields: {
          type: "object",
          additionalProperties: true,
          description: "该类型的字段；ts 可省略或填带偏移时间，id/by/rev 由开图生成",
        },
      },
      ["type", "fields"],
    ),
    async (ws, args) => {
      if (typeof args.type !== "string" || !args.type.trim()) throw new Error("type 必须是非空字符串");
      if (["experience_source", "experience_batch"].includes(String(args.type)))
        throw new Error("来源与导入控制由用户在界面处理");
      if (isExplorationType(args.type)) throw new Error("方向与实验使用 kaitu_exploration_write");
      if (args.type === "experience")
        return {
          ok: true,
          ...(await addExperiences(ws, [object(args.fields) as unknown as ExperienceInput], "agent")),
        };
      const result = addRecord(ws, args.type, object(args.fields), { by: "agent" });
      const saved = { ok: true, id: result.record.id, file: result.file };
      // The UI watches these originals and flushes them before switching roots or closing.
      // Its SDK subprocess must not open a second writer on the same Git index.
      if (hostSavesRecordVersions) return { ...saved, version: null, versionPending: true };
      try {
        const version = await snapshot(ws, `DeepSeek 对话写入：${args.type}`);
        return { ...saved, version };
      } catch (error) {
        return { ...saved, version: null, versionError: (error as Error).message };
      }
    },
  );
  register(
    "kaitu_add_experience",
    "批量记录城市经历。place 只给 name 和 country 国家代码，不要给坐标；计划中的行程用 planned。",
    parameters(
      {
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["place", "event_type", "fact_status", "time_precision", "source"],
            additionalProperties: false,
            properties: {
              place: parameters({ name: { type: "string" }, country: { type: "string" } }, ["name"]),
              event_type: { enum: ["lived", "worked", "studied", "travel", "visit", "other"] },
              fact_status: { enum: ["observed", "user_reported", "inferred", "planned", "suggested"] },
              time_precision: { enum: ["year", "month", "day", "unknown"] },
              start: { type: "string" },
              end: { type: "string" },
              title: { type: "string" },
              notes: { type: "string" },
              source: { type: "string" },
            },
          },
        },
      },
      ["items"],
    ),
    async (ws, args) => ({
      ok: true,
      ...(await addExperiences(ws, args.items as ExperienceInput[], "agent")),
    }),
  );
  register("kaitu_validate", "校验当前工作区，返回问题原文。", parameters({}), (ws) => {
    const issues = validateWorkspace(ws);
    return { ok: issues.length === 0, issues };
  });
  register(
    "kaitu_history",
    "查看最近 N 个版本，默认 10，最多 50。",
    parameters({ limit: { type: "integer", minimum: 1, maximum: 50 } }),
    async (ws, args) => {
      const limit = args.limit === undefined ? 10 : args.limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new Error("limit 必须是 1 至 50 的整数");
      }
      return { ok: true, versions: await history(ws, { limit }) };
    },
  );
  return queue;
}
