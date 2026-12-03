import type { AgentConnection } from "./exposure.js";
import { estimated } from "./health-dashboard.js";
import type { StoredRecord } from "./records.js";
import { localDate, parseTs, shiftDate } from "./time.js";
import { type WorkbenchData, readWorkbench } from "./workbench.js";
import type { Workspace } from "./workspace.js";

/** 同一天同一 session_id 算一次训练。 */
export function workoutSessions(rows: StoredRecord[], timeZone: string): StoredRecord[][] {
  const groups = new Map<string, StoredRecord[]>();
  const dates = new Map<string, string>();
  for (const row of rows) {
    const date = dates.get(row.ts) ?? localDate(parseTs(row.ts), timeZone);
    dates.set(row.ts, date);
    const key = `${date}:${row.session_id ?? row.id}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function dailyRecordTotals(
  rows: StoredRecord[],
  timeZone: string,
  field: string,
  dateField = "ts",
  divisor = 1,
  { from, estimates }: { from?: string; estimates?: Set<string> } = {},
) {
  const totals = new Map<string, number>();
  const earliest = from ? Date.parse(`${from}T00:00:00Z`) - 14 * 3600000 : Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    const value = row[field];
    if (typeof value !== "number" && !estimates) continue;
    const timestamp = String(row[dateField]);
    if (from && Date.parse(timestamp) < earliest) continue;
    const date = localDate(parseTs(timestamp), timeZone);
    if (from && date < from) continue;
    if (typeof value === "number") totals.set(date, (totals.get(date) ?? 0) + value / divisor);
    if (estimates && estimated(row)) estimates.add(date);
  }
  return totals;
}

const STATUS_RECORD_TYPES = new Set(["task", "workout", "sleep", "meal", "metric"]);

export function readStatus(ws: Workspace, now = new Date(), remote: boolean | AgentConnection = false) {
  const data = readWorkbench(ws, now, remote, true, STATUS_RECORD_TYPES);
  return summarizeStatus(data);
}

export function summarizeStatus(data: WorkbenchData) {
  const from = shiftDate(data.today, -6);
  const localDays = new Map<string, string>();
  const day = (ts: unknown) => {
    const key = String(ts);
    let date = localDays.get(key);
    if (date === undefined) {
      date = localDate(parseTs(key), data.timeZone);
      localDays.set(key, date);
    }
    return date;
  };
  // 当地日期与 UTC 日期最多差 14 小时（UTC−12 到 UTC+14）：窗口外的记录不用逐条换算当地日期。
  const earliest = Date.parse(`${from}T00:00:00Z`) - 14 * 3600000;
  const latest = Date.parse(`${data.today}T00:00:00Z`) + 86400000 + 12 * 3600000;
  const recent = (type: string, field = "ts") =>
    (data.records[type] ?? []).filter((row) => {
      const at = Date.parse(String(row[field]));
      if (!(at >= earliest && at < latest)) return false;
      const date = day(row[field]);
      return date >= from && date <= data.today;
    });
  const notAfterToday = (ts: unknown) => {
    const at = Date.parse(String(ts));
    if (at < Date.parse(`${data.today}T00:00:00Z`) - 14 * 3600000) return true;
    return at < latest && day(ts) <= data.today;
  };
  const averageDaily = (type: string, field: string, dateField = "ts", divisor = 1) => {
    const totals = dailyRecordTotals(recent(type, dateField), data.timeZone, field, dateField, divisor);
    return totals.size ? [...totals.values()].reduce((a, b) => a + b, 0) / totals.size : null;
  };
  const blocks = data.now.data.date === data.today ? data.now.data.blocks : [];
  return {
    today: data.today,
    inboxNotes: data.inboxNotes,
    tasks: data.tasks,
    now: {
      date: data.now.data.date,
      blocks,
      pending: blocks.filter((b) => b.kind === "proposal" && b.status === "pending").length,
    },
    // 模块名以 module.json 为准；STATUS.md 里旧的 module 字段不覆盖它。
    modules: data.statuses.map(({ file, module, data }) => ({ ...data, file, module })),
    projects: data.projects,
    recent7: {
      from,
      to: data.today,
      workouts: workoutSessions(recent("workout"), data.timeZone).length,
      averageSleepHours: averageDaily("sleep", "duration_min", "end", 60),
      averageProteinG: averageDaily("meal", "protein_g"),
      latestWeight:
        (data.records.metric ?? []).filter((r) => r.kind === "weight" && notAfterToday(r.ts)).at(-1) ?? null,
    },
    warnings: data.warnings,
  };
}
