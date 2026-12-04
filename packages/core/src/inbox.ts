import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import {
  type Dirent,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { proposeBlock, writeDigest } from "./agent-tools.js";
import { KaituError } from "./errors.js";
import { hasFrontmatter, parseFrontmatter, stringifyFrontmatter } from "./frontmatter.js";
import { parseHealthInWorker } from "./health-import.js";
import { batchSnapshot, invalidateHistoryFile, withSnapshotWrites } from "./history.js";
import { importBatch } from "./importers/batch.js";
import { INBOX_FORMATS } from "./inbox-formats.js";
import { availableInboxPath, findInboxNote, moveInboxFile, noteAgent, noteMetadata } from "./inbox-notes.js";
import { type MemoryInput, importMemories, memoryInput, memoryType, normalizedMemory } from "./memory.js";
import { ensurePhoneConsumer, observePhoneConsumer, phoneConsumerStatus } from "./organizer.js";
import { batchOverview } from "./overview.js";
import { applyPhoneActions, phoneInboxName } from "./phone-actions.js";
import { writePhoneReceipts } from "./phone-receipts.js";
import { type ExperienceInput, addExperiences } from "./places.js";
import { recordReference, recordRejectionHelp } from "./record-reference.js";
import { addRecords, deleteRecord } from "./records.js";
import { isoInZone, localDate, localTimeToInstant } from "./time.js";
import type { Workspace, WorkspaceWrite } from "./workspace.js";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new KaituError("必须是 JSON 对象", "BAD_INBOX");
  return value as Record<string, unknown>;
}
const sourceAgent = noteAgent;
/** 只留认得的字段，多余的忽略，不因为多写了一个字段整条退回。 */
function only(data: Record<string, unknown>, fields: string[]) {
  return Object.fromEntries(Object.entries(data).filter(([key]) => fields.includes(key)));
}

type InboxContent =
  | { kind: "records"; rows: (Record<string, unknown> | null)[] }
  | { kind: "memory"; rows: unknown[] }
  | { kind: "proposal"; row: Record<string, unknown> }
  | { kind: "note" };

/**
 * 认文件名约定的后缀；没有约定后缀的 .json / .jsonl 看内容：
 * 带 type 的对象当记录，带正文的偏好、事实等当记忆，有起止时间的当日程建议，其余收成待整理笔记。
 */
function inboxContent(file: string, text: string): InboxContent {
  const parseLines = () =>
    text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => {
        try {
          const value = JSON.parse(line);
          return value && typeof value === "object" && !Array.isArray(value) ? value : null;
        } catch {
          return null;
        }
      });
  if (file.endsWith(".jsonl")) return { kind: "records", rows: parseLines() };
  if (!file.endsWith(".json") || file.endsWith(".health.json")) return { kind: "note" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    // 也可能是没改后缀的 JSONL。
    const rows = parseLines();
    if (rows.length > 1 && rows.every(Boolean)) return { kind: "records", rows };
    if (file.endsWith(".memory.json") || file.endsWith(".proposal.json"))
      throw new KaituError(`JSON 格式错误：${(error as Error).message}`, "BAD_INBOX");
    return { kind: "note" };
  }
  const object =
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (file.endsWith(".memory.json") || Array.isArray(object?.memories))
    return {
      kind: "memory",
      rows: Array.isArray(value) ? value : Array.isArray(object?.memories) ? object.memories : [value],
    };
  if (file.endsWith(".proposal.json")) return { kind: "proposal", row: object ?? {} };
  const list = Array.isArray(value) ? value : Array.isArray(object?.records) ? object.records : [value];
  const rows = list.filter(
    (row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row),
  );
  if (!rows.length || rows.length !== list.length) return { kind: "note" };
  if (rows.every((row) => memoryType(row.type) && row.text)) return { kind: "memory", rows };
  // 有标题和起止时间、没写类型或写明是日程建议的，按日程建议收，不当成记录类型去查。
  if (
    object?.title &&
    object.start &&
    object.end &&
    (object.type === undefined || /^(proposal|suggestion|日程建议|建议)$/i.test(String(object.type)))
  )
    return { kind: "proposal", row: object };
  if (rows.every((row) => typeof row.type === "string")) return { kind: "records", rows };
  return { kind: "note" };
}

/** 记录文件的替换回执，以及 seen/ 命名空间下的原文重送回执。 */
const RECEIPTS = ".kaitu/inbox-records.json";
type Receipt = { agent: string; records: { type: string; id: string }[]; superseded?: true };
/** 收件箱锁内只有这一处写回执；落盘成功后才向下一份文件提供新状态。 */
function inboxReceipts(ws: Workspace) {
  let current: Record<string, Receipt> | undefined;
  return {
    read() {
      current ??= ws.exists(RECEIPTS) ? ws.readJson<Record<string, Receipt>>(RECEIPTS) : {};
      return current;
    },
    write(next: Record<string, Receipt>) {
      ws.writeJson(RECEIPTS, next, { internal: true });
      current = next;
    },
  };
}
const inboxHash = (file: string, text: string) =>
  createHash("sha256")
    .update(`${basename(file)}\0${text}`)
    .digest("hex");

async function prepare(ws: Workspace, file: string, text: string, ledger: ReturnType<typeof inboxReceipts>) {
  if (file.endsWith(".digest.md")) {
    if (text.startsWith("---") && !hasFrontmatter(text))
      throw new KaituError("简报 frontmatter 尚未写完", "INCOMPLETE_INBOX");
    const { data } = parseFrontmatter(text);
    const valid = (value: unknown) =>
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value;
    // 没写日期时取文件名里的日期，再没有就是今天；写了却读不出时转待整理，不归到别的日子。
    const given =
      data.date === undefined || data.date === null || data.date === ""
        ? undefined
        : String(data.date)
            .trim()
            .replace(
              /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/,
              (_, y, m, d) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`,
            );
    if (given !== undefined && !valid(given))
      throw new KaituError(`简报的 date 读不出：${String(data.date)}，请写成 YYYY-MM-DD`, "BAD_INBOX");
    const named = /(\d{4}-\d{2}-\d{2})/.exec(basename(file))?.[1];
    const date = given ?? (valid(named) ? (named as string) : localDate(new Date(), ws.timeZone()));
    const actor = `Agent（Drive 收件箱：${sourceAgent(data.agent)}）`;
    return {
      message: `${actor}写入了 ${date} 的动态简报`,
      apply: () => writeDigest(ws, date, text, actor, sourceAgent(data.agent)),
    };
  }
  const content = inboxContent(file, text);
  if (content.kind === "records") {
    // 第一行可以是 {"replaces": "之前的文件名"}：先撤掉那份文件记下的记录，再记这份；只有这一行就是撤回。
    const header = content.rows[0];
    const replaces =
      header && typeof header.replaces === "string" && header.type === undefined ? header.replaces : null;
    const rows = replaces ? content.rows.slice(1) : content.rows;
    const errors: string[] = [];
    if (!rows.length && !replaces) errors.push(`记录文件为空\n\n${recordRejectionHelp(ws, undefined)}`);
    const groups = new Map<string, Record<string, unknown>[]>();
    const fileAgent = rows.find((row) => row && typeof row.agent === "string" && row.agent.trim())?.agent;
    for (const [index, row] of rows.entries()) {
      const { type: rawType, agent, id: _id, by: _by, rev: _rev, origin, ...data } = row ?? {};
      const type = rawType;
      try {
        if (!row) throw new KaituError("必须是合法 JSON 对象", "BAD_INBOX");
        if (typeof type !== "string") throw new KaituError("缺少 type（记录类型）", "BAD_INBOX");
        // 带了 id、by、rev 就当新记录收下；要改或删就整份替换之前的文件。
        if ("deleted" in data)
          throw new KaituError(
            '要删除或修改，请放一份新文件，第一行写 {"replaces": "之前的文件名"}，后面写改好的记录；只写这一行就是撤回',
            "BAD_INBOX",
          );
        if (typeof data.ts === "number" && Number.isFinite(data.ts))
          data.ts = isoInZone(new Date(data.ts > 1e12 ? data.ts : data.ts * 1000), ws.timeZone());
        const reference = recordReference(ws, type);
        const fields = [...reference.required, ...reference.optional].map((field) => field.name);
        const news = type === "news_item" || type === "trend";
        // 新闻的 source 是发布方，不是 Agent；没写时由开图按网址补。via 没写就记成交来的 Agent。
        if (fields.includes("source") && data.source === undefined && !news) {
          const source = agent ?? fileAgent;
          data.source = typeof source === "string" && source.trim() ? source.trim() : "cloud-agent";
        }
        if (news && data.via === undefined) data.via = agent ?? fileAgent ?? "agent";
        if (data.ts !== undefined && typeof data.ts !== "string")
          throw new KaituError("ts 必须是带时区偏移的字符串", "BAD_INBOX");
        if (data.ts === undefined && data.date !== undefined) {
          data.ts = isoInZone(localTimeToInstant(`${data.date}T12:00:00`, ws.timeZone()), ws.timeZone());
        }
        const { date: _date, ...withoutDate } = data;
        const record = fields.includes("date") ? data : withoutDate;
        if (["experience_source", "experience_batch"].includes(type))
          throw new KaituError("收件箱只提交经历，来源与批次由开图管理", "BAD_INBOX");
        const by =
          type !== "task" && phoneInboxName.test(basename(file)) && origin === "user" ? "user" : "agent";
        if (type === "experience")
          await addExperiences(ws, [record as unknown as ExperienceInput], "agent", { dryRun: true });
        else addRecords(ws, type, [record], { dryRun: true, by });
        const key = `${type}|${by}`;
        const group = groups.get(key) ?? [];
        group.push(record);
        groups.set(key, group);
      } catch (error) {
        errors.push(`第 ${index + 1} 条：${(error as Error).message}\n\n${recordRejectionHelp(ws, type)}`);
      }
    }
    const agents =
      [...new Set(rows.map((row) => sourceAgent(row?.agent ?? fileAgent)))].join("、") ||
      sourceAgent(header?.agent);
    const receipts = ledger.read();
    const previous = replaces ? receipts[basename(replaces)] : undefined;
    const refused = !replaces
      ? null
      : !previous || previous.superseded
        ? `找不到要替换的 ${replaces}：只能替换开图已经记下的收件箱记录文件，写文件名即可`
        : previous.agent !== agents
          ? `${replaces} 是 ${previous.agent} 交来的，只能由它自己修改或撤回`
          : null;
    // 替换不成立时整份不生效，原文转待整理笔记；手机记录有一条不合格也整份不生效，手机按回执重发。
    const phone = phoneInboxName.test(basename(file));
    if (refused || (phone && errors.length))
      return { errors: refused ? [refused] : errors, agent: agents, message: "", apply: async () => {} };
    const added = [...groups.values()].flat().length;
    return {
      errors,
      agent: agents,
      message: replaces
        ? `Agent（Drive 收件箱：${agents}）${added ? `修改了 ${replaces}，现在 ${added} 条记录` : `撤回了 ${replaces}`}`
        : `Agent（Drive 收件箱：${agents}）新增了 ${added} 条记录`,
      apply: async () => {
        for (const item of previous?.records ?? []) {
          try {
            deleteRecord(ws, item.type, item.id, { by: "agent" });
          } catch (error) {
            // 已经被删掉的跳过，其余照常替换。
            if ((error as KaituError).code !== "NOT_FOUND") throw error;
          }
        }
        const records: Receipt["records"] = [];
        for (const [key, rows] of groups) {
          const [type, by] = key.split("|") as [string, "user" | "agent"];
          if (type === "experience") await addExperiences(ws, rows as unknown as ExperienceInput[], by);
          else
            for (const result of addRecords(ws, type, rows, { by }))
              records.push({ type, id: result.record.id });
        }
        const next = { ...receipts, [basename(file)]: { agent: agents, records } };
        if (replaces) {
          const replaced = basename(replaces);
          // 旧手机提交只留本机去重凭据，不能再作为 replaces 目标。
          // 单独标记，避免把合法的空撤回回执也误判为已被替换。
          if (phoneInboxName.test(replaced))
            next[replaced] = { agent: agents, records: [], superseded: true };
          else delete next[replaced];
        }
        ledger.write(next);
      },
    };
  }
  if (content.kind === "memory") {
    const raw = content.rows;
    if (!raw.length) throw new KaituError("记忆文件是空的", "BAD_INBOX");
    const inputs: MemoryInput[] = [];
    const agents: string[] = [];
    const errors: string[] = [];
    let pending = false;
    for (const [index, value] of raw.entries()) {
      try {
        const row = object(value);
        agents.push(sourceAgent(row.agent));
        const input = memoryInput(row);
        await importMemories(ws, [input], { dryRun: true });
        if (row.replaces !== undefined) {
          if (typeof row.replaces !== "string")
            throw new KaituError("replaces 必须是记忆文件名", "BAD_INBOX");
          const old = normalizedMemory(ws, row.replaces);
          if (!old) throw new KaituError("找不到要替换的记忆", "NOT_FOUND");
          if (old.ended) {
            const next = old.replaced_by ? normalizedMemory(ws, old.replaced_by) : undefined;
            if (
              next &&
              next.type === input.type &&
              next.name === input.name &&
              next.text === input.text &&
              next.source === input.source &&
              !!next.sensitive === !!input.sensitive
            )
              continue;
            throw new KaituError("这条记忆已归档，请重新核对", "CONFLICT");
          }
          pending = true;
          continue;
        }
        inputs.push(input);
      } catch (error) {
        errors.push(`第 ${index + 1} 条：${(error as Error).message}\n\n${INBOX_FORMATS}`);
      }
    }
    const agent = [...new Set(agents)].join("、") || sourceAgent(undefined);
    const actor = `Agent（Drive 收件箱：${agent}）`;
    return {
      errors,
      pending,
      agent,
      message: `${actor}导入了 ${inputs.length} 条记忆`,
      apply: () => importMemories(ws, inputs, { actor }),
    };
  }
  if (content.kind === "proposal") {
    const raw = content.row;
    const row = only(raw, ["title", "start", "end", "module", "agent", "ref"]);
    if (
      !["title", "start", "end"].every((key) => typeof row[key] === "string") ||
      (row.module !== undefined && typeof row.module !== "string") ||
      (row.ref !== undefined && typeof row.ref !== "string")
    )
      throw new KaituError("日程建议需要 title、start、end（如 18:00）", "BAD_INBOX");
    const { agent, ...input } = row;
    const actor = `Agent（Drive 收件箱：${sourceAgent(agent)}）`;
    // proposeBlock 在写入前校验完整 NOW 文档。
    return {
      message: `${actor}提出了日程建议：${row.title}`,
      apply: () => {
        // Legacy undated proposals mean today. A date is only a guard, never a
        // reason to move a historical/future suggestion into today's plan.
        const now = new Date();
        const today = localDate(now, ws.timeZone());
        const dates: unknown[] = [
          ...(raw.date !== undefined ? [raw.date] : []),
          ...Array.from(String(row.title).matchAll(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g), (match) => match[0]),
        ];
        if (dates.some((date) => date !== today))
          throw new KaituError("建议日期不是今天或无法核对；已保留原文，请核对日期后重新提交", "BAD_INBOX");
        return proposeBlock(
          ws,
          input as unknown as Parameters<typeof proposeBlock>[1],
          actor,
          now,
          `inbox-${inboxHash(file, text)}`,
        );
      },
    };
  }
  // 其余文字（.md、.txt、读不出结构的 JSON）当待整理笔记收下，不算出错。
  return undefined;
}

function stamp(ws: Workspace, file: string, stat = statSync(ws.resolve(file))) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}
function saveNote(ws: Workspace, file: string, errors: string[] = [], agent?: string, attach = false) {
  const size = statSync(ws.resolve(file)).size;
  const bytes = attach ? Buffer.alloc(0) : ws.readBytes(file);
  const directory = `inbox/notes/${localDate(new Date(), ws.timeZone())}`;
  // .md 笔记原样收下（.note.md 是旧写法，也认）；简报读不出时才包成待整理笔记。
  if (
    file.endsWith(".md") &&
    !file.endsWith(".digest.md") &&
    !errors.length &&
    isUtf8(bytes) &&
    !bytes.includes(0)
  ) {
    if (/^channel-[a-f0-9]{64}\.note\.md$/.test(basename(file)) || phoneInboxName.test(basename(file))) {
      const existing = findInboxNote(ws, basename(file));
      if (existing) {
        rmSync(ws.resolve(file));
        invalidateHistoryFile(ws, file);
        return existing;
      }
      const date = noteMetadata(bytes.toString("utf8")).date;
      if (
        typeof date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date
      ) {
        const target = `inbox/notes/${date}/${basename(file)}`;
        mkdirSync(dirname(ws.resolve(target)), { recursive: true });
        renameSync(ws.resolve(file), ws.resolve(target));
        invalidateHistoryFile(ws, file);
        invalidateHistoryFile(ws, target);
        return target;
      }
    }
    return moveInboxFile(ws, file, directory);
  }
  const text = !attach && isUtf8(bytes) && !bytes.includes(0) ? bytes.toString("utf8") : null;
  const attachment = text === null ? moveInboxFile(ws, file, `${directory}/files`) : undefined;
  const target = availableInboxPath(ws, directory, `${basename(file)}.md`);
  ws.writeText(
    target,
    stringifyFrontmatter(
      {
        agent: sourceAgent(agent ?? (text === null ? undefined : noteMetadata(text).agent)),
        original: basename(file),
        ...(attachment ? { attachment } : {}),
      },
      [
        "# 待整理笔记",
        errors.join("\n\n"),
        text === null ? `文件：${basename(file)}\n大小：${size} 字节\n原件：${attachment}` : text,
      ].join("\n\n"),
    ),
  );
  if (text !== null) {
    rmSync(ws.resolve(file));
    invalidateHistoryFile(ws, file);
  }
  return target;
}

/// 外部健康收件箱来源（.kaitu/config.json 的 health_inbox_external，绝对路径数组）。
/// KaituSync 的「iCloud Drive 文件夹」收件方式写入的位置；文件拉入工作区后原件移除。
export function externalHealthPaths(ws: Workspace): string[] {
  try {
    const config = ws.readJson(".kaitu/config.json") as { health_inbox_external?: unknown };
    const list = Array.isArray(config.health_inbox_external) ? config.health_inbox_external : [];
    return list.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  } catch {
    return [];
  }
}

function pullExternalHealthInbox(ws: Workspace) {
  for (const dir of externalHealthPaths(ws)) {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".health.json")) continue;
      const source = join(dir, entry.name);
      try {
        JSON.parse(readFileSync(source, "utf8"));
        mkdirSync(ws.resolve("inbox/health"), { recursive: true });
        const target = ws.resolve(`inbox/health/${entry.name}`);
        if (!existsSync(target)) copyFileSync(source, target);
        rmSync(source);
      } catch {
        // 同步盘可能仍在写入或下载未完成，留待下一轮
      }
    }
  }
}

type InboxResult = { processed: string[]; notes: string[]; pending: string[] };

function* incomingFiles(ws: Workspace) {
  for (const dir of ["inbox/agents", "inbox/health"]) {
    if (!ws.exists(dir)) continue;
    for (const entry of readdirSync(ws.resolve(dir), { withFileTypes: true })) {
      // 隐藏文件（.DS_Store、占位用的 .gitkeep）不是交来的资料。
      if (!entry.isFile() || entry.name.endsWith(".tmp") || entry.name.startsWith(".")) continue;
      yield `${dir}/${entry.name}`;
    }
  }
}

const INBOX_STATE = ".kaitu/inbox-state.json";
type InboxState = { lastProcessed?: string; conflicts?: string[] };

function readInboxState(ws: Workspace): InboxState {
  if (!ws.exists(INBOX_STATE)) return {};
  try {
    const state = ws.readJson<InboxState>(INBOX_STATE);
    return state && typeof state === "object" && !Array.isArray(state) ? state : {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

function stabilityDelay(newestChange: number, stableMs?: number) {
  return stableMs ?? Math.min(1500, Math.max(0, newestChange + 1500 - Date.now()));
}

export async function processInbox(
  ws: Workspace,
  options: {
    stableMs?: number;
    write?: WorkspaceWrite;
    onProgress?: (count: number) => void;
  } = {},
): Promise<InboxResult> {
  if (!options.write) return processStableInbox(ws, options.stableMs);

  // 工作台在队列外只记指纹；加锁、写入、存版本均由同一个工作区写队列执行。
  const witness = new Map<string, string>();
  let newestChange = 0;
  for (const file of incomingFiles(ws)) {
    const stat = statSync(ws.resolve(file), { throwIfNoEntry: false });
    if (!stat) continue;
    newestChange = Math.max(newestChange, stat.mtimeMs, stat.ctimeMs);
    witness.set(file, stamp(ws, file, stat));
  }
  if (witness.size) {
    if (!phoneConsumerStatus(ws).paused) options.onProgress?.(witness.size);
    await setTimeout(stabilityDelay(newestChange, options.stableMs));
  }
  const ready = new Map<string, string>();
  const result = await options.write(() => processStableInbox(ws, options.stableMs, witness, ready));
  let remaining = ready.size;
  if (remaining !== witness.size) options.onProgress?.(remaining);
  for (const entry of ready) {
    // 让 HTTP 写请求有机会进入队列；每份重新取得收件箱锁并复核指纹。
    await setTimeout(0);
    // 健康导出只读不写，在队列外解析；写入前仍复核指纹。
    const health =
      entry[0].startsWith("inbox/health/") && !ws.isUnavailable(entry[0]) && !phoneConsumerStatus(ws).paused
        ? new Map([[entry[0], await readHealthInbox(ws, entry[0])]])
        : undefined;
    await options.write(async () => {
      if (phoneConsumerStatus(ws).paused) {
        result.pending.push(entry[0]);
        return;
      }
      const received = result.processed.length + result.notes.length;
      const acquired = await withInboxLock(ws, async () => {
        await applyObserved(ws, new Map([entry]), result, health);
      });
      if (!acquired) result.pending.push(entry[0]);
      if (result.processed.length + result.notes.length > received) options.onProgress?.(--remaining);
    });
  }
  if (result.processed.length || result.notes.length)
    await options.write(async () => {
      await withInboxLock(ws, async () => {
        ws.writeJson(
          INBOX_STATE,
          { ...readInboxState(ws), lastProcessed: new Date().toISOString() },
          { internal: true },
        );
        ensurePhoneConsumer(ws);
      });
    });
  return result;
}

async function processStableInbox(
  ws: Workspace,
  stableMs?: number,
  witness?: ReadonlyMap<string, string>,
  ready?: Map<string, string>,
) {
  const result = { processed: [] as string[], notes: [] as string[], pending: [] as string[] };
  observePhoneConsumer(ws, ws.exists("phone/today.json") ? ws.readText("phone/today.json") : undefined);
  if (phoneConsumerStatus(ws).paused) {
    for (const file of incomingFiles(ws)) result.pending.push(file);
    return result;
  }
  pullExternalHealthInbox(ws);
  if (!["inbox/agents", "inbox/health", "inbox/rejected"].some((dir) => ws.exists(dir))) return result;
  try {
    await withInboxLock(ws, async () => {
      if (ws.exists("inbox/rejected")) {
        for (const entry of readdirSync(ws.resolve("inbox/rejected"), { withFileTypes: true })) {
          if (!entry.isFile() || entry.name.endsWith(".error.txt")) continue;
          const file = `inbox/rejected/${entry.name}`;
          const receipt = `${file}.error.txt`;
          await batchSnapshot(ws, "Agent 迁入了旧收件箱待整理笔记", async () => {
            result.notes.push(saveNote(ws, file, ws.exists(receipt) ? [ws.readText(receipt)] : []));
            if (ws.exists(receipt)) rmSync(ws.resolve(receipt));
          });
        }
        for (const entry of readdirSync(ws.resolve("inbox/rejected"), { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          await batchSnapshot(ws, "Agent 迁入了旧收件箱待整理笔记", async () => {
            result.notes.push(saveNote(ws, `inbox/rejected/${entry.name}`));
          });
        }
        if (!readdirSync(ws.resolve("inbox/rejected")).length)
          rmSync(ws.resolve("inbox/rejected"), { recursive: true });
      }
      const unavailable = ws.unavailableFiles("inbox");
      const observed = new Map<string, string>();
      let newestChange = 0;
      const state = readInboxState(ws);
      const previousConflicts = new Set(
        Array.isArray(state.conflicts) ? state.conflicts.filter((file) => typeof file === "string") : [],
      );
      const conflicts = new Set<string>();
      for (const file of incomingFiles(ws)) {
        if (previousConflicts.has(file)) {
          conflicts.add(file);
          continue;
        }
        if (ws.shouldSkipSyncFile(file)) {
          if (ws.conflictCopy(file)) conflicts.add(file);
          continue;
        }
        if (unavailable.some((path) => file === path || file.startsWith(`${path}/`))) {
          result.pending.push(file);
          continue;
        }
        if (file.startsWith("inbox/agents/") && ws.scanText(file) === undefined) continue;
        const stat = statSync(ws.resolve(file));
        newestChange = Math.max(newestChange, stat.mtimeMs, stat.ctimeMs);
        const current = stamp(ws, file, stat);
        if (witness && witness.get(file) !== current) {
          result.pending.push(file);
          continue;
        }
        observed.set(file, current);
      }
      // 先记住确实伴随原件出现的副本，再移走原件；普通编号文件只按本轮实际关联判定。
      for (const file of previousConflicts) {
        if (unavailable.some((path) => file === path || file.startsWith(`${path}/`))) conflicts.add(file);
      }
      if (
        previousConflicts.size !== conflicts.size ||
        [...conflicts].some((file) => !previousConflicts.has(file))
      ) {
        state.conflicts = conflicts.size ? [...conflicts] : undefined;
        ws.writeJson(INBOX_STATE, state, { internal: true });
      }
      if (ready) {
        for (const [file, fingerprint] of observed) ready.set(file, fingerprint);
        return;
      }
      if (!observed.size) return;
      // 已静置满观察窗口的文件直接复核指纹；新文件只等剩下的时间。
      if (!witness) await setTimeout(stabilityDelay(newestChange, stableMs));
      await applyObserved(ws, observed, result);
      ws.writeJson(INBOX_STATE, { ...state, lastProcessed: new Date().toISOString() }, { internal: true });
    });
  } finally {
    if (result.processed.length || result.notes.length) ensurePhoneConsumer(ws);
  }
  return result;
}

async function withInboxLock(ws: Workspace, operation: () => Promise<void>) {
  const lock = ws.resolve(".kaitu/cache/inbox.lock", { internal: true });
  mkdirSync(dirname(lock), { recursive: true });
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false;
      rmSync(lock, { force: true });
    }
  }
  let fd: number;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    writeFileSync(fd, String(process.pid));
    await operation();
    return true;
  } finally {
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}

function snapshotInboxFile(
  ws: Workspace,
  file: string,
  message: string | (() => string),
  operation: () => Promise<void>,
) {
  return withSnapshotWrites(ws, () =>
    batchSnapshot(
      ws,
      () => `${typeof message === "function" ? message() : message}：${basename(file)}`,
      operation,
    ),
  );
}

type HealthRead = {
  parsed?: Awaited<ReturnType<typeof parseHealthInWorker>>;
  errors: string[];
  shortcut: boolean;
};

async function readHealthInbox(ws: Workspace, file: string): Promise<HealthRead> {
  // 快捷指令导出的任何 .json，以及任何名字的 Apple 健康 .zip / .xml。
  const shortcut = /\.json$/i.test(file);
  try {
    if (!shortcut && !/\.(zip|xml)$/i.test(file))
      throw new KaituError("健康收件箱接受 Apple 健康导出的 .zip / .xml，或快捷指令的 .json", "BAD_INBOX");
    const parsed = await parseHealthInWorker(ws.resolve(file), ws.timeZone(), shortcut);
    return { parsed, errors: [], shortcut };
  } catch (error) {
    return { errors: [(error as Error).message], shortcut };
  }
}

async function applyObserved(
  ws: Workspace,
  observed: ReadonlyMap<string, string>,
  result: InboxResult,
  health?: ReadonlyMap<string, HealthRead>,
) {
  const ledger = inboxReceipts(ws);
  // 每份文件的 CLI 快照都会重建现状，批内不再为同一份文件额外重建一次。
  await batchOverview(ws, async () => {
    for (const [file, before] of observed) {
      if (!ws.exists(file)) continue;
      if (stamp(ws, file) !== before) {
        result.pending.push(file);
        continue;
      }
      if (file.startsWith("inbox/health/")) {
        if (ws.isUnavailable(file)) {
          result.pending.push(file);
          continue;
        }
        const { parsed, errors, shortcut } = health?.get(file) ?? (await readHealthInbox(ws, file));
        if (!ws.exists(file) || stamp(ws, file) !== before) {
          result.pending.push(file);
          continue;
        }
        let count = 0;
        await snapshotInboxFile(
          ws,
          file,
          () =>
            errors.length
              ? "Apple 健康文件转为待整理笔记"
              : `从 Apple 健康同步了 ${count} 条记录${shortcut ? "（快捷指令）" : ""}`,
          async () => {
            if (parsed) {
              try {
                const imported = await importBatch(ws, "apple-health", parsed.candidates, {
                  ignored: parsed.ignored,
                  skipInvalid: shortcut,
                });
                count = imported.added + imported.updated;
              } catch (error) {
                errors.push((error as Error).message);
              }
            }
            if (errors.length) result.notes.push(saveNote(ws, file, errors, "Apple 健康", true));
            else {
              moveInboxFile(ws, file, `inbox/processed/${localDate(new Date(), ws.timeZone())}`);
              result.processed.push(file);
            }
          },
        );
        continue;
      }
      const text = ws.readText(file);
      const phone = phoneInboxName.test(basename(file));
      if (phone && file.endsWith(".actions.jsonl")) {
        await snapshotInboxFile(ws, file, "你在 iPhone 上处理了待办", async () => {
          await applyPhoneActions(ws, file, text);
          moveInboxFile(ws, file, `inbox/processed/${localDate(new Date(), ws.timeZone())}`);
          result.processed.push(file);
        });
        continue;
      }
      // 手机每次提交都新建文件；同步盘重送同名文件时复用已有入账结果。
      // 用持久账本而非十四天的展示回执，重启及回执过期后仍不能重复入账。
      const seen = phone ? undefined : `seen/${inboxHash(file, text)}`;
      if (
        (phone && file.endsWith(".records.jsonl") && ledger.read()[basename(file)]) ||
        (seen && ledger.read()[seen])
      ) {
        moveInboxFile(ws, file, `inbox/processed/${localDate(new Date(), ws.timeZone())}`);
        result.processed.push(file);
        writePhoneReceipts(ws, [
          { ref: basename(file), kind: "file", status: "duplicate", at: new Date().toISOString() },
        ]);
        continue;
      }
      let prepared: Awaited<ReturnType<typeof prepare>> | undefined;
      let errors: string[] = [];
      if (!file.endsWith(".md") || file.endsWith(".digest.md")) {
        try {
          prepared = await prepare(ws, file, text, ledger);
          errors = prepared?.errors ?? [];
        } catch (error) {
          errors = [`${(error as Error).message}\n\n${INBOX_FORMATS}`];
        }
      }
      if (stamp(ws, file) !== before) {
        result.pending.push(file);
        continue;
      }
      if (prepared && "pending" in prepared && prepared.pending) {
        result.pending.push(file);
        continue;
      }
      let metadata = noteMetadata(text);
      try {
        const raw = JSON.parse(text);
        metadata = Array.isArray(raw) ? (raw.find((row) => row?.agent) ?? metadata) : (raw ?? metadata);
      } catch {}
      const agent = prepared && "agent" in prepared ? prepared.agent : metadata.agent;
      await snapshotInboxFile(
        ws,
        file,
        () =>
          errors.length || !prepared
            ? `Agent（Drive 收件箱：${sourceAgent(agent)}）留了一条待整理笔记`
            : prepared.message,
        async () => {
          let applied = !prepared;
          if (prepared) {
            try {
              await prepared.apply();
              applied = true;
            } catch (error) {
              errors.push(`${(error as Error).message}\n\n${INBOX_FORMATS}`);
            }
          }
          const note = errors.length || !prepared;
          if (note) result.notes.push(saveNote(ws, file, errors, sourceAgent(agent)));
          if (seen && (applied || (note && file.endsWith(".proposal.json")))) {
            ledger.write({ ...ledger.read(), [seen]: { agent: sourceAgent(agent), records: [] } });
          }
          if (!note) {
            moveInboxFile(ws, file, `inbox/processed/${localDate(new Date(), ws.timeZone())}`);
            result.processed.push(file);
          }
        },
      );
      if (phoneInboxName.test(basename(file)))
        writePhoneReceipts(ws, [
          {
            ref: basename(file),
            kind: "file",
            status: errors.length ? "rejected" : "applied",
            ...(errors.length ? { message: errors.join("\n") } : {}),
            at: new Date().toISOString(),
          },
        ]);
    }
  });
}
