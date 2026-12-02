import { readdirSync } from "node:fs";
import { normalizeDocument } from "./doc-input.js";
import { KaituError, type ReadWarning, readIssue, readWarning } from "./errors.js";
import { parseFrontmatter } from "./frontmatter.js";
import { buildHealthDashboard, estimated } from "./health-dashboard.js";
import { historyNeedsRetry } from "./history.js";
import { normalizeLocale, pick, readPreferences } from "./locale.js";
import { listRecordTypes } from "./modules.js";
import type { Pose } from "./photos.js";
import { type StoredRecord, readRecords } from "./records.js";
import { schemas } from "./schema.js";
import { workoutSessions } from "./status.js";
import type { Task } from "./tasks.js";
import { templateOutdated } from "./template-version.js";
import { localDate, parseTs, shiftDate } from "./time.js";
import type { Goal, ModuleStatus, NextItem, Rules } from "./workbench.js";
import type { Workspace } from "./workspace.js";

function readHealthInputs(ws: Workspace, now: Date) {
  const warnings: ReadWarning[] = [];
  const timeZone = ws.timeZone();
  if (historyNeedsRetry(ws))
    warnings.push(
      pick(
        normalizeLocale(readPreferences().locale),
        "资料已保存；版本记录暂未完成，请稍后重试。",
        "Your files are saved; version history could not be saved. Please retry later.",
      ),
    );
  if (templateOutdated(ws)) warnings.push("内置模板有更新，运行 kaitu upgrade。");
  function read<T>(location: string, fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch (error) {
      if (["OUT_OF_SCOPE", "EACCES", "EPERM"].includes(String((error as NodeJS.ErrnoException)?.code)))
        throw error;
      warnings.push(readIssue("invalid_document", location, `${location} 暂时无法读取`));
      return fallback;
    }
  }
  function document<T>(file: string, schema: string, fallback: T): T {
    if (!ws.exists(file)) return fallback;
    return read(
      file,
      () =>
        ws.scanParsed(file, `health:${schema}`, (text) => {
          const data = normalizeDocument(schema, parseFrontmatter(text).data);
          if (!schemas().builtin(schema)(data)) throw new KaituError("文档格式不合法", "INVALID_DOCUMENT");
          return data as T;
        }) ?? fallback,
      fallback,
    );
  }
  const types = listRecordTypes(ws);
  const used = new Set([
    "task",
    "workout",
    "meal",
    "sleep",
    "activity",
    "metric",
    "photo",
    "mood",
    "symptom",
    "heart_notification",
  ]);
  const records: Record<string, StoredRecord[]> = {};
  for (const { type } of types) {
    if (used.has(type))
      records[type] = read(
        type,
        () => readRecords(ws, type, { onError: (error) => warnings.push(readWarning(error)) }, types),
        [],
      );
  }
  const status = document<ModuleStatus>("health/STATUS.md", "status.schema.json", { updated: null });
  const rules = document<Rules>("me/rules.md", "rules.schema.json", { timezone: timeZone });
  const goals = read(
    "me/goals.json",
    () => (ws.exists("me/goals.json") ? ws.readJson<Goal[]>("me/goals.json") : []),
    [],
  );
  warnings.push(...ws.pendingDownloads().map((file) => `还没从云盘下载：${file}`));
  return { warnings, timeZone, today: localDate(now, timeZone), records, status, rules, goals };
}

function part(row: StoredRecord): string | null {
  if (typeof row.body_part === "string") return row.body_part;
  if (row.modality === "cardio") return null;
  const name = String(row.exercise);
  return (
    ([
      ["腿部", /深蹲|腿举|腿屈伸|腿弯举|弓步|squat|lunge|leg press/i],
      ["胸部", /卧推|俯卧撑|夹胸|飞鸟|bench press|push.?up|chest/i],
      ["背部", /硬拉|划船|引体|下拉|deadlift|row|pull.?up|pulldown/i],
      ["肩部", /推肩|肩推|侧平举|shoulder|overhead press|lateral raise/i],
      ["手臂", /弯举|臂屈伸|二头|三头|curl|triceps|biceps/i],
      ["核心", /卷腹|平板支撑|腹肌|crunch|plank/i],
    ].find(([, pattern]) => (pattern as RegExp).test(name))?.[0] as string | undefined) ?? null
  );
}

function cloudWorkouts(ws: Workspace, warnings: ReadWarning[], workouts: StoredRecord[]) {
  const attributed = new Map<string, string>();
  const pending = new Set(workouts.filter((row) => row.by !== "user").map((row) => row.id));
  const receipts = ".kaitu/inbox-records.json";
  if (pending.size && ws.exists(receipts)) {
    const agents = ws.scanParsed(receipts, "health-workout-agents", (text) => {
      const found = new Map<string, string>();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return found;
      }
      if (!parsed || typeof parsed !== "object") return found;
      for (const receipt of Object.values(parsed)) {
        if (
          typeof receipt?.agent !== "string" ||
          !receipt.agent ||
          receipt.agent.includes("、") ||
          !Array.isArray(receipt.records)
        )
          continue;
        for (const item of receipt.records)
          if (item?.type === "workout" && typeof item.id === "string") found.set(item.id, receipt.agent);
      }
      return found;
    });
    for (const id of pending) {
      const agent = agents?.get(id);
      if (agent) {
        attributed.set(id, agent);
        pending.delete(id);
      }
    }
  }
  const rows: Record<string, unknown>[] = [];
  function walk(dir: string) {
    if (!ws.exists(dir)) return;
    for (const entry of readdirSync(ws.resolve(dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && entry.name.endsWith(".records.jsonl")) {
        const records = ws
          .readText(file)
          .split(/\r?\n/)
          .flatMap((line, i) => {
            if (!line.trim()) return [];
            try {
              return [JSON.parse(line)];
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
              warnings.push(
                readIssue("invalid_record", `${file}:${i + 1}`, `${file}:${i + 1} 记录格式不合法`),
              );
              return [];
            }
          });
        const agent = records.find((r) => typeof r?.agent === "string")?.agent;
        rows.push(
          ...records.filter((r) => r?.type === "workout").map((r) => ({ ...r, agent: r.agent ?? agent })),
        );
      }
    }
  }
  if (pending.size) walk("inbox/processed");
  return { attributed, rows };
}

type CompleteHealthPage = ReturnType<typeof buildHealthPage>;
type TrainingSession = CompleteHealthPage["training"]["recent"][number];
type Exercise = TrainingSession["exercises"][number];
type Measurements = Pick<Exercise, "kcal" | "avgHr" | "pace">;

/** Additive fields remain optional for older providers; this reader always populates them. */
export type HealthPageData = Omit<CompleteHealthPage, "dashboard" | "training"> & {
  dashboard?: CompleteHealthPage["dashboard"];
  training: Omit<CompleteHealthPage["training"], "recent"> & {
    recent: (Omit<TrainingSession, "exercises"> & {
      exercises: (Omit<Exercise, keyof Measurements> & Partial<Measurements>)[];
    })[];
  };
};

export function readHealthPage(ws: Workspace, now = new Date()): HealthPageData {
  return buildHealthPage(ws, now);
}

function buildHealthPage(ws: Workspace, now: Date) {
  const data = readHealthInputs(ws, now);
  const statusNext = data.status.next ?? [];
  const tasks = (data.records.task ?? []) as Task[];
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const references = new Set(statusNext.map((item) => item.ref ?? item.id));
  const linked = (item: NextItem) => byId.get(item.ref ?? item.id);
  const healthTasks = tasks.filter(
    (task) => task.source === "health" || task.source?.startsWith("health/") || references.has(task.id),
  );
  // A status summary may lag behind N1. Read the task's current revision for actionable suggestions.
  const next: (NextItem & { taskId?: string })[] = [
    ...statusNext.filter((item) => !linked(item) && ["todo", "proposed"].includes(item.status)),
    ...healthTasks
      .filter((task) => ["open", "proposed"].includes(task.status))
      .map((task) => ({
        id: task.id,
        taskId: task.id,
        title: task.title,
        due: task.due,
        status: task.status === "proposed" ? ("proposed" as const) : ("todo" as const),
      })),
  ];
  const day = (ts: unknown) => localDate(parseTs(String(ts)), data.timeZone);
  const records = (type: string, field = "ts") =>
    (data.records[type] ?? []).filter((row) => Date.parse(String(row[field])) <= now.getTime());
  const meals = records("meal").filter((row) => {
    if (Array.isArray(row.items) && row.items.every((item) => item && typeof item.name === "string"))
      return true;
    data.warnings.push(readIssue("meal_items", row.id, `饮食记录 ${row.id} 无法显示食物列表`));
    return false;
  });
  const dates = (count: number) =>
    Array.from({ length: count }, (_, i) => shiftDate(data.today, i + 1 - count));
  const from = shiftDate(data.today, -29);
  const month = data.today.slice(0, 7);
  const previousMonth = shiftDate(`${month}-01`, -1).slice(0, 7);
  const monday = shiftDate(data.today, -(new Date(`${data.today}T12:00:00Z`).getUTCDay() + 6) % 7);
  // 训练页只投影上月、本月、近 30 天及热力图。先折叠完整记录修订，再筛掉这些视图用不到的历史训练，
  // 避免为多年前的每一组训练换算时区、分组并构造 exercises。UTC 粗筛留足所有时区的偏移。
  const trainingFrom = [from, `${previousMonth}-01`, shiftDate(monday, -28)].sort()[0] as string;
  const trainingEarliest = Date.parse(`${trainingFrom}T00:00:00Z`) - 14 * 3600000;
  const workouts = records("workout").filter(
    (row) => Date.parse(row.ts) >= trainingEarliest && day(row.ts) >= trainingFrom,
  );
  const cloud = cloudWorkouts(ws, data.warnings, workouts);
  const recorder = (row: StoredRecord) => {
    if (row.by === "user") return "你";
    const agent = cloud.attributed.get(row.id);
    if (agent) return `云端 Agent · ${agent}`;
    const archived = cloud.rows.find(
      (r) =>
        r.exercise === row.exercise && (r.session_id ? r.session_id === row.session_id : r.ts === row.ts),
    );
    if (archived) return `云端 Agent · ${String(archived.agent ?? "未记录名称")}`;
    if (typeof row.agent === "string") return `云端 Agent · ${row.agent}`;
    if (/cloud/i.test(String(row.source))) return `云端 Agent · ${String(row.source)}`;
    if (row.by === "agent") return "本机 Agent";
    return row.by === "import:apple-health" ? "Apple 健康导入" : "导入记录";
  };
  const sessions = workoutSessions(workouts, data.timeZone).map((rows) => {
    const first = rows[0] as StoredRecord;
    const durations = rows.flatMap((r) => (typeof r.duration_min === "number" ? [r.duration_min] : []));
    const reps = rows
      .filter((r) => r.modality !== "cardio")
      .reduce((n, r) => n + Number(r.sets) * Number(r.reps), 0);
    return {
      id: String(first.session_id ?? first.id),
      ts: first.ts,
      date: day(first.ts),
      parts: [...new Set(rows.map(part).filter((p): p is string => p !== null))],
      duration: durations.length ? Math.max(...durations) : null,
      repetitions: reps,
      exercises: rows.map((r) => ({
        id: r.id,
        name: String(r.exercise),
        cardio: r.modality === "cardio",
        sets: typeof r.sets === "number" ? r.sets : null,
        reps: typeof r.reps === "number" ? r.reps : null,
        weight: typeof r.weight_kg === "number" ? r.weight_kg : null,
        distance: typeof r.distance_km === "number" ? r.distance_km : null,
        duration: typeof r.duration_min === "number" ? r.duration_min : null,
        kcal: typeof r.kcal === "number" ? r.kcal : null,
        avgHr: typeof r.avg_hr === "number" ? r.avg_hr : null,
        pace:
          typeof r.avg_pace_s_per_km === "number"
            ? r.avg_pace_s_per_km
            : r.modality === "cardio" &&
                typeof r.duration_min === "number" &&
                typeof r.distance_km === "number" &&
                r.distance_km > 0
              ? (r.duration_min * 60) / r.distance_km
              : null,
        recorder: recorder(r),
        estimated: estimated(r),
      })),
    };
  });
  const thisMonth = sessions.filter((s) => s.date.startsWith(month));
  const lastMonth = sessions.filter((s) => s.date.startsWith(previousMonth));
  const thisWeek = sessions.filter((s) => s.date >= monday);
  const parts = new Map<string, number>();
  for (const session of thisMonth)
    for (const name of session.parts) parts.set(name, (parts.get(name) ?? 0) + 1);
  const topPart = [...parts].sort((a, b) => b[1] - a[1])[0];
  const lifts = new Map<string, { date: string; weight: number }[]>();
  for (const session of thisMonth) {
    for (const exercise of session.exercises) {
      if (exercise.cardio || exercise.weight === null) continue;
      const rows = lifts.get(exercise.name) ?? [];
      rows.push({ date: session.date, weight: exercise.weight });
      lifts.set(exercise.name, rows);
    }
  }
  const lift = [...lifts].sort((a, b) => b[1].length - a[1].length)[0];
  const weights = lift?.[1] ?? [];
  const initial = weights.length
    ? Math.max(...weights.filter((w) => w.date === weights[0]?.date).map((w) => w.weight))
    : null;
  const max = weights.length ? Math.max(...weights.map((w) => w.weight)) : null;
  const daily = (type: string, field: string, count: number, dateField = "ts", divisor = 1) => {
    const rows = type === "meal" ? meals : records(type, dateField);
    const window = dates(count);
    const totals = new Map<string, number>();
    const estimates = new Set<string>();
    const earliest = Date.parse(`${window[0]}T00:00:00Z`) - 14 * 3600000;
    for (const row of rows) {
      if (Date.parse(String(row[dateField])) < earliest) continue;
      const date = day(row[dateField]);
      const value = row[field];
      if (typeof value === "number") totals.set(date, (totals.get(date) ?? 0) + value / divisor);
      if (estimated(row)) estimates.add(date);
    }
    return window.map((date) => ({ date, value: totals.get(date) ?? null, estimated: estimates.has(date) }));
  };
  const activity = records("activity");
  const metrics = new Map<string, StoredRecord[]>();
  for (const row of records("metric").filter((r) => day(r.ts) >= from)) {
    const key = `${row.kind}:${row.unit}`;
    const rows = metrics.get(key) ?? [];
    rows.push(row);
    metrics.set(key, rows);
  }
  const dashboard = buildHealthDashboard(data.records, data.today, data.timeZone, now, data.warnings);
  return {
    ...(data.warnings.length ? { warnings: data.warnings } : {}),
    today: data.today,
    dashboard,
    timeZone: data.timeZone,
    training: {
      week: thisWeek.length ? thisWeek.length : null,
      month: thisMonth.length ? thisMonth.length : null,
      previousMonth: lastMonth.length ? lastMonth.length : null,
      rule: data.rules.training ?? null,
      topPart: topPart ? { name: topPart[0], count: topPart[1] } : null,
      lift: lift
        ? {
            name: lift[0],
            max,
            initial,
            change:
              new Set(weights.map((w) => w.date)).size > 1 && max !== null && initial !== null
                ? max - initial
                : null,
          }
        : null,
      heatmap: Array.from({ length: 35 }, (_, i) => {
        const date = shiftDate(monday, i - 28);
        const hits = sessions.filter((s) => s.date === date);
        return {
          date,
          future: date > data.today,
          sessions: hits.length ? hits.length : null,
          repetitions: hits.length ? hits.reduce((n, s) => n + s.repetitions, 0) : null,
          minutes: hits.some((s) => s.duration !== null)
            ? hits.reduce((n, s) => n + (s.duration ?? 0), 0)
            : null,
        };
      }),
      recent: sessions.filter((s) => s.date >= from).reverse(),
    },
    nutrition: {
      calories: daily("meal", "kcal", 7),
      protein: daily("meal", "protein_g", 7),
      target: data.rules.nutrition?.protein_g ?? null,
      meals: meals
        .filter((r) => day(r.ts) >= from)
        .reverse()
        .map((r) => ({
          id: r.id,
          ts: r.ts,
          meal: String(r.meal),
          items: (r.items as { name: string }[]).map((item) => item.name).join("、"),
          kcal: typeof r.kcal === "number" ? r.kcal : null,
          protein: typeof r.protein_g === "number" ? r.protein_g : null,
          ...(typeof r.uncertainty === "number" && r.uncertainty > 0 ? { uncertainty: r.uncertainty } : {}),
          ...(/nut.?ai|ai.?estim|ai.?估算/i.test(String(r.source)) ? { aiEstimated: true } : {}),
          estimated: estimated(r),
        })),
    },
    sleep: daily("sleep", "duration_min", 14, "end", 60),
    steps: dates(14).map((date) => {
      const rows = activity.filter((r) => r.date === date && typeof r.steps === "number");
      return {
        date,
        value: rows.length ? Math.max(...rows.map((r) => Number(r.steps))) : null,
        estimated: rows.some(estimated),
      };
    }),
    metrics: [...metrics].map(([key, rows]) => ({
      key,
      kind: String(rows[0]?.kind),
      unit: String(rows[0]?.unit),
      points: rows.map((r) => ({
        id: r.id,
        ts: r.ts,
        date: day(r.ts),
        value: r.value as string | number,
        estimated: estimated(r),
      })),
    })),
    photos: records("photo")
      .reverse()
      .map((r) => ({
        id: r.id,
        date: day(r.ts),
        ts: r.ts,
        pose: r.pose as Pose,
        notes: typeof r.notes === "string" ? r.notes : null,
      })),
    goals: data.goals.filter((g) => g.area === "health"),
    next,
  };
}
