import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readIssue } from "./errors.js";
import { KaituError } from "./errors.js";
import { deepFreeze } from "./frozen.js";
import {
  type RecordTypeRef,
  findRecordType,
  recordFileFor,
  recordFilePattern,
  resolveRecordPath,
} from "./modules.js";
import { mergeNewsRecord } from "./news.js";
import { normalizeRecordInput } from "./record-input.js";
import { formatErrors, schemas } from "./schema.js";
import { validSleepStages } from "./sleep-stages.js";
import { isoInZone, localMonth, parseTs } from "./time.js";
import { ulid } from "./ulid.js";
import type { Workspace } from "./workspace.js";

export type By = "user" | "agent" | `import:${string}`;

export interface StoredRecord {
  id: string;
  ts: string;
  by: By;
  rev?: number;
  deleted?: true;
  [key: string]: unknown;
}

export interface WriteOptions {
  by?: By;
  now?: Date;
  expected_revision?: number;
}

export interface WriteResult {
  type: string;
  module: string;
  file: string;
  record: StoredRecord;
}

const RESERVED = ["id", "by", "rev", "deleted"] as const;

function validateRecord(
  ws: Workspace,
  ref: RecordTypeRef,
  record: StoredRecord,
  previous?: StoredRecord,
  expectedRevision?: number,
  validator?: ReturnType<typeof validatorFor>,
): void {
  if (
    ref.type === "task" &&
    record.by !== "user" &&
    !record.deleted &&
    ((!previous && record.status !== "proposed") ||
      (previous?.status === "proposed" && record.status !== "proposed") ||
      (previous && previous.status !== "open" && record.status === "open"))
  )
    throw new KaituError("待办建议只能由用户采纳", "USER_DECISION");
  if (ref.type === "event" && record.by === "agent")
    throw new KaituError("日程只能作为建议提交，等待用户在今天页确认", "USER_DECISION");
  if (ref.type === "phase") {
    if ((previous || (record.rev ?? 1) > 1) && (!previous || expectedRevision !== (previous.rev ?? 1)))
      throw new KaituError("阶段已经更新，请携带当前预期修订号", "CONFLICT");
    if (
      record.by !== "user" &&
      (record.deleted ||
        record.status !== "suggested" ||
        record.reflection !== undefined ||
        (previous && (previous.by !== "agent" || previous.status !== "suggested")))
    )
      throw new KaituError("Agent 只能维护自己提议的阶段文字，确认与回顾由用户决定", "USER_DECISION");
  }
  if (ref.type === "experience_source" && record.by !== "user")
    throw new KaituError("足迹来源设置由用户决定", "USER_DECISION");
  if (
    ref.type === "direction" &&
    record.by !== "user" &&
    !record.deleted &&
    ((record.rev ?? 1) !== 1 || record.status !== "suggested" || record.favorite !== false)
  ) {
    throw new KaituError("AI 只能新增方向建议，方向状态由用户决定", "USER_DECISION");
  }
  const reg = schemas();
  const fn = record.deleted ? reg.builtin("tombstone.schema.json") : (validator ?? validatorFor(ws, ref));
  if (!fn(record)) {
    const issues = formatErrors(fn.errors)
      .map((i) => `${i.path} ${i.message}`)
      .join("；");
    throw new KaituError(`「${ref.type}」记录不合法：${issues}`, "INVALID_RECORD");
  }
  // 自定义 schema 不一定引用公共字段，这里统一再校验一次
  if (
    ref.type === "sleep" &&
    !record.deleted &&
    record.stages !== undefined &&
    !validSleepStages(record.stages, record.start, record.end)
  )
    throw new KaituError("睡眠阶段须在记录起止时间内且结束晚于开始", "INVALID_RECORD");
  const base = reg.builtin("record-base.schema.json");
  if (!base(record))
    throw new KaituError(
      `记录公共字段不合法：${JSON.stringify(formatErrors(base.errors))}`,
      "INVALID_RECORD",
    );
}

function validatorFor(ws: Workspace, ref: RecordTypeRef) {
  if (existsSync(join(ws.root, ref.module.dir, ref.def.schema)))
    resolveRecordPath(ws, ref, `${ref.module.dir}/${ref.def.schema}`);
  return schemas().forModule(ref.module.def.id, join(ws.root, ref.module.dir), ref.def.schema);
}

/** 新闻没写发布方时用网址的域名，如 www.theverge.com → theverge.com。 */
function publisher(url: unknown): string | undefined {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}

function stripReserved(data: Record<string, unknown>): Record<string, unknown> {
  const out = { ...data };
  for (const k of RESERVED) delete out[k];
  return out;
}

function write(
  ws: Workspace,
  ref: RecordTypeRef,
  record: StoredRecord,
  tz: string,
  previous?: StoredRecord,
  expectedRevision?: number,
): WriteResult {
  validateRecord(ws, ref, record, previous, expectedRevision);
  const file = recordFileFor(ref, localMonth(parseTs(record.ts), tz));
  resolveRecordPath(ws, ref, file);
  ws.appendLine(file, JSON.stringify(record));
  return {
    type: ref.type,
    module: ref.module.dir,
    file,
    record,
  };
}

/** 追加一条新记录：生成 id、ts（未提供时）与 by，校验后写入 ts 所在本地月份的文件。 */
export function addRecord(
  ws: Workspace,
  type: string,
  data: Record<string, unknown>,
  opts: WriteOptions = {},
  types?: readonly RecordTypeRef[],
): WriteResult {
  return addRecords(ws, type, [data], opts, types)[0] as WriteResult;
}

export function addRecords(
  ws: Workspace,
  type: string,
  data: Record<string, unknown>[],
  opts: WriteOptions & { dryRun?: boolean } = {},
  types?: readonly RecordTypeRef[],
): WriteResult[] {
  const ref = findRecordType(ws, type, types);
  const tz = ws.timeZone();
  const news = type === "news_item" || type === "trend";
  if (news && !opts.dryRun) ws.assertDownloaded(recordFilePattern(ref).dir);
  const existing = news ? readRecords(ws, type, {}, [ref]) : [];
  const pending: WriteResult[] = [];
  const validator = validatorFor(ws, ref);
  const results = data.map((raw) => {
    const item = normalizeRecordInput(validator.schema, raw, tz, opts.now ?? new Date());
    const ts = typeof item.ts === "string" ? item.ts : isoInZone(opts.now ?? new Date(), tz);
    const instant = parseTs(ts);
    const { ts: _ts, ...rest } = stripReserved(item);
    let record: StoredRecord = {
      id: ulid(),
      ts,
      by: opts.by ?? "agent",
      ...rest,
      ...(type === "task" && opts.by !== "user" ? { status: "proposed" } : {}),
      ...(news && rest.via === undefined ? { via: "agent" } : {}),
      ...(type === "news_item"
        ? { kind: rest.kind ?? "article", status: "new", source: rest.source ?? publisher(rest.url) }
        : {}),
    };
    validateRecord(ws, ref, record, undefined, undefined, validator);
    if (news) {
      record = mergeNewsRecord(type, record, existing, tz);
      validateRecord(ws, ref, record, undefined, undefined, validator);
    }
    const changed = !existing.includes(record);
    const file = recordFileFor(ref, localMonth(record.ts === ts ? instant : parseTs(record.ts), tz));
    const result = {
      type,
      module: ref.module.dir,
      file,
      record,
    };
    if (changed) {
      pending.push(result);
      if (news) {
        const index = existing.findIndex((row) => row.id === record.id);
        if (index < 0) existing.push(record);
        else existing[index] = record;
      }
    }
    return result;
  });
  if (!opts.dryRun) {
    const files = new Map<string, string[]>();
    for (const result of pending) {
      const { file } = result;
      resolveRecordPath(ws, ref, file);
      const lines = files.get(file) ?? [];
      lines.push(JSON.stringify(result.record));
      files.set(file, lines);
    }
    for (const [file, lines] of files) ws.appendLine(file, lines.join("\n"));
  }

  return results;
}

/** 修改：追加同 id、rev+1 的完整新版本。 */
export function updateRecord(
  ws: Workspace,
  type: string,
  id: string,
  patch: Record<string, unknown>,
  opts: WriteOptions = {},
): WriteResult {
  const ref = findRecordType(ws, type);
  ws.assertDownloaded(recordFilePattern(ref).dir);
  const current = latestById(ws, ref).get(id);
  if (!current || current.deleted) throw new KaituError(`找不到「${type}」记录 ${id}`, "NOT_FOUND");
  if (opts.expected_revision !== undefined && (current.rev ?? 1) !== opts.expected_revision)
    throw new KaituError("记录已更新，请刷新 / Record changed; refresh", "CONFLICT");
  // 修改只补时区，不补字段、不丢空值。
  const normalized = normalizeRecordInput(validatorFor(ws, ref).schema, patch, ws.timeZone(), new Date(), {
    patch: true,
  });
  const merged: StoredRecord = {
    ...current,
    ...stripReserved(normalized),
    id,
    by: opts.by ?? "agent",
    rev: (current.rev ?? 1) + 1,
  };
  parseTs(merged.ts);
  return write(ws, ref, merged, ws.timeZone(), current, opts.expected_revision);
}

/** 删除：追加删除标记。标记写在删除时刻所在月份的文件里，读取时按 rev 全局取最新。 */
export function deleteRecord(ws: Workspace, type: string, id: string, opts: WriteOptions = {}): WriteResult {
  const ref = findRecordType(ws, type);
  ws.assertDownloaded(recordFilePattern(ref).dir);
  const current = latestById(ws, ref).get(id);
  if (!current || current.deleted) throw new KaituError(`找不到「${type}」记录 ${id}`, "NOT_FOUND");
  const tz = ws.timeZone();
  const tomb: StoredRecord = {
    id,
    ts: isoInZone(opts.now ?? new Date(), tz),
    by: opts.by ?? "agent",
    rev: (current.rev ?? 1) + 1,
    deleted: true,
  };
  return write(ws, ref, tomb, tz, current, opts.expected_revision);
}

export interface RecordLine {
  file: string;
  line: number;
  raw: string;
}

/** 该类型的全部数据行（按文件月份升序）。 */
export function recordLines(ws: Workspace, ref: RecordTypeRef): RecordLine[] {
  const { dir, match } = recordFilePattern(ref);
  const abs = resolveRecordPath(ws, ref, dir);
  if (!existsSync(abs)) return [];
  const out: RecordLine[] = [];
  for (const f of readdirSync(abs)
    .filter((n) => match.test(n))
    .sort()) {
    const file = `${dir}/${f}`;
    resolveRecordPath(ws, ref, file);
    ws.scanText(file)
      ?.split("\n")
      .forEach((raw, i) => {
        if (raw.trim()) out.push({ file, line: i + 1, raw });
      });
  }
  return out;
}

/** 读取已有追加历史，包含修正前的原始记录与删除标记。 */
export function readRecordRevisions(ws: Workspace, type: string, opts: ReadOptions = {}): StoredRecord[] {
  return revisionFiles(ws, findRecordType(ws, type), opts.onError).flat();
}

// 记录月份由写入时的工作区时区决定；保留实际来源，供换时区后的页面引用。
const sourceFiles = new WeakMap<StoredRecord, string>();

export function storedRecordFile(record: StoredRecord): string | undefined {
  return sourceFiles.get(record);
}

/** 一个数据文件里的全部行：文件没变时不再读取、解析和校验。行对象已冻结，可以共用。 */
function fileRevisions(
  ws: Workspace,
  file: string,
  ref: RecordTypeRef,
  onError?: (error: KaituError) => void,
): readonly StoredRecord[] {
  const parsed = ws.scanParsed(file, `records:${ref.type}`, (text) => {
    const rows: StoredRecord[] = [];
    const errors: string[] = [];
    text.split("\n").forEach((raw, i) => {
      if (!raw.trim()) return;
      try {
        const row = JSON.parse(raw) as StoredRecord;
        if (!schemas().builtin("record-base.schema.json")(row)) throw new Error("Invalid record");
        sourceFiles.set(row, file);
        rows.push(row);
      } catch {
        errors.push(`${file}:${i + 1}`);
      }
    });
    return deepFreeze({ rows, errors });
  }) ?? { rows: [], errors: [] };
  for (const location of parsed.errors) {
    const error = new KaituError(
      `${location} 记录格式不合法`,
      "CORRUPT",
      readIssue("invalid_record", location, `${location} 记录格式不合法`),
    );
    if (!onError) throw error;
    onError(error);
  }
  return parsed.rows;
}

function revisionFiles(
  ws: Workspace,
  ref: RecordTypeRef,
  onError?: (error: KaituError) => void,
): (readonly StoredRecord[])[] {
  const { dir, match } = recordFilePattern(ref);
  const abs = resolveRecordPath(ws, ref, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((n) => match.test(n))
    .sort()
    .map((f) => {
      const file = `${dir}/${f}`;
      resolveRecordPath(ws, ref, file);
      return fileRevisions(ws, file, ref, onError);
    });
}

/** 按 id 折叠：rev 大者胜；rev 相同时后出现者胜。 */
function latestById(
  ws: Workspace,
  ref: RecordTypeRef,
  onError?: (error: KaituError) => void,
): Map<string, StoredRecord> {
  return latestRows(revisionFiles(ws, ref, onError));
}

function latestRows(files: (readonly StoredRecord[])[]): Map<string, StoredRecord> {
  const latest = new Map<string, StoredRecord>();
  for (const rows of files)
    for (const rec of rows) {
      const prev = latest.get(rec.id);
      if (!prev || (rec.rev ?? 1) >= (prev.rev ?? 1)) latest.set(rec.id, rec);
    }
  return latest;
}

export interface ReadOptions {
  /** 只读投影逐行报告坏记录；写入所用的默认读取仍拒绝不完整历史。 */
  onError?: (error: KaituError) => void;
  /** 本地日期 YYYY-MM-DD（含） */
  from?: string;
  /** 本地日期 YYYY-MM-DD（含） */
  to?: string;
}

// Every read resolves the type, lists the current files and checks their stamps and line errors.
// Only reuse the sort/fold when every immutable parsed input is identical and in the same order.
type RecordProjections = Map<string, { files: (readonly StoredRecord[])[]; rows: StoredRecord[] }>;
const projections = new WeakMap<Workspace, { root: string; types: RecordProjections }>();

/** A caller reading several types may share the type list resolved at that read's entry. */
export function readRecords(
  ws: Workspace,
  type: string,
  opts: ReadOptions = {},
  types?: readonly RecordTypeRef[],
): StoredRecord[] {
  const ref = findRecordType(ws, type, types);
  const tz = ws.timeZone();
  const day = (r: StoredRecord) => isoInZone(parseTs(r.ts), tz).slice(0, 10);
  const files = revisionFiles(ws, ref, opts.onError);
  let cache: RecordProjections | undefined;
  if (!opts.from && !opts.to) {
    const previous = projections.get(ws);
    cache = previous?.root === ws.root ? previous.types : new Map();
    if (previous?.types !== cache) projections.set(ws, { root: ws.root, types: cache });
    const hit = cache.get(type);
    if (hit && hit.files.length === files.length && files.every((rows, i) => hit.files[i] === rows))
      return hit.rows.slice();
  }
  const rows = [...latestRows(files).values()]
    .filter((r) => !r.deleted)
    .filter((r) => (!opts.from || day(r) >= opts.from) && (!opts.to || day(r) <= opts.to))
    .map((record) => ({ record, at: parseTs(record.ts).getTime() }))
    .sort((a, b) => a.at - b.at || a.record.id.localeCompare(b.record.id))
    .map((item) => item.record);
  if (cache) cache.set(type, { files, rows });
  return cache ? rows.slice() : rows;
}

/** 已准备好 id 的跨类型批次：先统一校验，再追加。供需要互相关联 id 的导入使用。 */
function preparedRecords(ws: Workspace, entries: { type: string; record: StoredRecord }[]) {
  const tasks = entries.some((entry) => entry.type === "task")
    ? new Map(readRecords(ws, "task").map((record) => [record.id, record]))
    : undefined;
  const phases = entries.some((entry) => entry.type === "phase")
    ? new Map(readRecords(ws, "phase").map((record) => [record.id, record]))
    : undefined;
  return entries.map(({ type, record }) => {
    const ref = findRecordType(ws, type);
    parseTs(record.ts);
    validateRecord(
      ws,
      ref,
      record,
      type === "phase" ? phases?.get(record.id) : type === "task" ? tasks?.get(record.id) : undefined,
    );
    const file = recordFileFor(ref, localMonth(parseTs(record.ts), ws.timeZone()));
    resolveRecordPath(ws, ref, file);
    return { file, record, ref };
  });
}

export function validatePreparedRecords(
  ws: Workspace,
  entries: { type: string; record: StoredRecord }[],
): void {
  preparedRecords(ws, entries);
}

export function appendPreparedRecords(
  ws: Workspace,
  entries: { type: string; record: StoredRecord }[],
): void {
  const plans = preparedRecords(ws, entries);
  const files = new Map<string, string[]>();
  for (const { file, record, ref } of plans) {
    resolveRecordPath(ws, ref, file);
    const lines = files.get(file) ?? [];
    lines.push(JSON.stringify(record));
    files.set(file, lines);
  }
  for (const [file, lines] of files) ws.appendLine(file, lines.join("\n"));
}

/** Restore a prior stored revision by appending, never rewriting history. No transport-specific state. */
export function prepareRecordRestoration(
  ws: Workspace,
  type: string,
  id: string,
  expectedRevision: number,
  priorRevision: number,
  by: By = "agent",
): StoredRecord {
  const rows = readRecordRevisions(ws, type).filter((row) => row.id === id);
  const revisions = new Map<number, StoredRecord>();
  for (const row of rows) {
    const duplicate = revisions.get(row.rev ?? 1);
    if (duplicate && !isDeepStrictEqual(duplicate, row))
      throw new KaituError(
        "同一修订有不同内容，请先核对 / Conflicting contents at the same revision",
        "CONFLICT",
      );
    revisions.set(row.rev ?? 1, row);
  }
  const current = rows.reduce<StoredRecord | undefined>(
    (latest, row) => (!latest || (row.rev ?? 1) >= (latest.rev ?? 1) ? row : latest),
    undefined,
  );
  const prior = rows.find((row) => (row.rev ?? 1) === priorRevision);
  if (
    !current ||
    current.deleted ||
    (current.rev ?? 1) !== expectedRevision ||
    !prior ||
    prior.deleted ||
    priorRevision >= expectedRevision
  )
    throw new KaituError("记录已更新或原修订不存在 / Record changed or revision missing", "CONFLICT");
  const restored = { ...prior, by, rev: expectedRevision + 1 };
  validatePreparedRecords(ws, [{ type, record: restored }]);
  return restored;
}
