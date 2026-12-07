import { readFileSync } from "node:fs";
import { join } from "node:path";
import { templateDir } from "./assets.js";
import { KaituError } from "./errors.js";
import { snapshot } from "./history.js";
import { type ModuleDef, listRecordTypes, moduleAtDirectory } from "./modules.js";
import { type StoredRecord, type WriteOptions, addRecord, readRecords, updateRecord } from "./records.js";
import { localDate, parseTs } from "./time.js";
import type { Workspace } from "./workspace.js";

export type TaskStatus = "proposed" | "open" | "done" | "cancelled";
export interface Task extends StoredRecord {
  title: string;
  status: TaskStatus;
  due?: string;
  remind_at?: string;
  project?: string;
  investment?: string;
  notes?: string;
  source?: string;
}
export interface TaskInput {
  title: string;
  due?: string;
  remind_at?: string;
  project?: string;
  investment?: string;
  notes?: string;
  source?: string;
}
type TaskWriteOptions = WriteOptions & { actor?: string };

function dueDay(due: string, timeZone: string): string {
  return due.length === 10 ? due : localDate(parseTs(due), timeZone);
}

export function listTasks(
  ws: Workspace,
  options: { status?: TaskStatus | "all"; dueBefore?: string; onError?: (error: KaituError) => void } = {},
): Task[] {
  const status = options.status ?? "open";
  const bound = options.dueBefore;
  const zone = ws.timeZone();
  return (readRecords(ws, "task", { onError: options.onError }) as Task[]).filter((task) => {
    if (status !== "all" && task.status !== status) return false;
    if (!bound) return true;
    if (!task.due) return false;
    if (bound.length === 10) return dueDay(task.due, zone) <= bound;
    const instant = parseTs(bound);
    return task.due.length === 10
      ? task.due < localDate(instant, zone)
      : parseTs(task.due).getTime() <= instant.getTime();
  });
}

/** A date-only deadline lasts through the workspace's local day; a timed one expires at its offset-aware instant. */
export function deadlinePassed(due: string | null | undefined, localToday: string, now: Date): boolean {
  return !!due && (due.length === 10 ? due < localToday : parseTs(due) < now);
}

/** Open steps share one ordering on the home page and in the overview. */
export function nextStepOrder(today: string, timeZone: string, now: Date) {
  type Step = { due?: string | null; priority?: string };
  const deadlines = new Map<string, { overdue: boolean; day: string; instant: number }>();
  const undated = { overdue: false, day: "9999-12-31", instant: Number.POSITIVE_INFINITY };
  function deadline(due: Step["due"]) {
    if (!due) return undated;
    const cached = deadlines.get(due);
    if (cached) return cached;
    const dateOnly = due.length === 10;
    const instant = dateOnly ? Number.POSITIVE_INFINITY : Date.parse(due);
    if (Number.isNaN(instant)) return undated;
    const value = {
      overdue: dateOnly ? due < today : instant < now.getTime(),
      day: dateOnly ? due : localDate(new Date(instant), timeZone),
      instant,
    };
    deadlines.set(due, value);
    return value;
  }
  const priority = (step: Step) => (step.priority === "high" ? 0 : step.priority === "low" ? 2 : 1);
  return (a: Step, b: Step) => {
    const first = deadline(a.due);
    const second = deadline(b.due);
    return (
      Number(second.overdue) - Number(first.overdue) ||
      priority(a) - priority(b) ||
      first.day.localeCompare(second.day) ||
      (first.instant === second.instant ? 0 : first.instant - second.instant)
    );
  };
}

export function tasksForToday(rows: StoredRecord[], timeZone: string, now = new Date()) {
  const today = localDate(now, timeZone);
  return (rows as Task[])
    .filter((task) => task.status === "open")
    .map((task) => ({
      ...task,
      dueToday: !!task.due && dueDay(task.due, timeZone) === today,
      overdue: deadlinePassed(task.due, today, now),
      remindToday: !!task.remind_at && localDate(parseTs(task.remind_at), timeZone) === today,
    }))
    .filter((task) => task.dueToday || task.overdue || task.remindToday);
}

export async function addTask(ws: Workspace, input: TaskInput, options: TaskWriteOptions = {}) {
  const result = addRecord(
    ws,
    "task",
    { ...input, status: "open" },
    { ...options, by: options.by ?? "user" },
  );
  const action = result.record.status === "proposed" ? "提出了待办建议" : "记下了待办";
  const version = await snapshot(ws, `${options.actor ?? "你"}${action}：${result.record.title}`);
  return { ...result, version };
}

/** 插件与 Agent 共用的建议入口；调用方不能自行指定用户身份。 */
export function proposeTask(ws: Workspace, input: TaskInput, actor = "Agent") {
  return addTask(ws, input, { by: "agent", actor });
}

/** 只由用户界面或已接收的手机采纳操作调用；重复点击不追加修订。 */
export async function adoptTask(ws: Workspace, id: string, expected_rev?: number) {
  const task = listTasks(ws, { status: "all" }).find((task) => task.id === id);
  if (!task) throw new KaituError("待办建议不存在", "NOT_FOUND");
  if (expected_rev !== undefined && (task.rev ?? 1) !== expected_rev)
    throw new KaituError("待办已更新，请刷新 / Task changed; refresh", "CONFLICT");
  if (task.status === "open" && expected_rev === undefined) return { record: task, version: null };
  if (task.status !== "proposed") throw new KaituError("待办已处理，请刷新", "CONFLICT");
  const result = updateRecord(
    ws,
    "task",
    id,
    { status: "open" },
    { by: "user", expected_revision: expected_rev ?? task.rev ?? 1 },
  );
  return { ...result, version: await snapshot(ws, `你采纳了待办：${task.title}`) };
}

async function setTaskStatus(ws: Workspace, id: string, status: TaskStatus, options: TaskWriteOptions) {
  const task = listTasks(ws, { status: "all" }).find((task) => task.id === id);
  if (!task || (task.status !== "open" && !(status === "cancelled" && task.status === "proposed")))
    throw new KaituError("待办已处理，请刷新 / Task already handled; refresh", "CONFLICT");
  const result = updateRecord(
    ws,
    "task",
    id,
    { status },
    { ...options, by: options.by ?? "user", expected_revision: options.expected_revision ?? task.rev ?? 1 },
  );
  const action = status === "done" ? "完成" : "取消";
  const version = await snapshot(ws, `${options.actor ?? "你"}${action}了待办：${result.record.title}`);
  return { ...result, version };
}

export function completeTask(ws: Workspace, id: string, options: TaskWriteOptions = {}) {
  return setTaskStatus(ws, id, "done", options);
}

export function cancelTask(ws: Workspace, id: string, options: TaskWriteOptions = {}) {
  return setTaskStatus(ws, id, "cancelled", options);
}

export function ensureTaskModule(ws: Workspace): void {
  if (!ws.exists("me/module.json")) return;
  if (!ws.conflictCopy("me")) {
    try {
      const records = moduleAtDirectory(ws, "me")?.def.records;
      if (records && Object.hasOwn(records, "task")) return;
    } catch {
      // 如模块清单一样跳过暂不可读或不合法的定义，由旧工作区维护流程处理。
    }
  }
  if (listRecordTypes(ws).some((ref) => ref.type === "task")) return;
  const module = ws.readJson<ModuleDef>("me/module.json");
  const template: ModuleDef = JSON.parse(readFileSync(join(templateDir(), "me/module.json"), "utf8"));
  const task = template.records?.task;
  if (!task) throw new Error("内置模板缺少 task 定义");
  module.records = { ...module.records, task };
  ws.writeJson("me/module.json", module);
}
