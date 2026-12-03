import { expect, it } from "vitest";
import {
  addRecord,
  adoptTask,
  cancelTask,
  deleteRecord,
  proposeTask,
  readHealthPage,
  readRecords,
  updateRecord,
} from "../src/index.js";
import { holdOverview } from "../src/overview.js";
import { dailyRecordTotals } from "../src/status.js";
import { localTimeToInstant } from "../src/time.js";
import { freshWorkspace, workout } from "./helpers.js";

it("训练投影保留月界、热力图边界和跨月修订，未来与删除记录不混入统计", async () => {
  for (const zone of ["Pacific/Kiritimati", "America/Los_Angeles"]) {
    const ws = await freshWorkspace(zone);
    holdOverview(ws);
    const instant = (wall: string) => localTimeToInstant(wall, zone);
    const add = (wall: string, name: string) =>
      addRecord(ws, "workout", { ...workout, exercise: name, ts: instant(wall).toISOString() });
    const now = instant("2026-03-01T12:00:00");
    add("2026-01-25T23:59:59", "热力图前一秒");
    add("2026-01-26T00:00:00", "热力图第一天");
    add("2026-02-01T00:00:00", "上月第一秒");
    add("2026-02-28T23:59:59", "上月最后一秒");
    add("2026-03-01T00:00:00", "本月第一秒");
    add("2026-03-01T23:59:59", "尚未发生");
    const movedIn = add("2026-01-25T12:00:00", "修正到上月");
    updateRecord(ws, "workout", movedIn.record.id, {
      ts: instant("2026-02-28T12:00:00").toISOString(),
      session_id: "another-session",
    });
    const movedOut = add("2026-02-01T12:00:00", "修正到更早");
    updateRecord(ws, "workout", movedOut.record.id, { ts: instant("2026-01-25T12:00:00").toISOString() });
    const removed = add("2026-03-01T01:00:00", "已删除");
    deleteRecord(ws, "workout", removed.record.id);

    const { training } = readHealthPage(ws, now);
    expect(training.previousMonth).toBe(3);
    expect(training.month).toBe(1);
    expect(training.week).toBe(3);
    expect(training.heatmap[0]).toMatchObject({ date: "2026-01-26", sessions: 1, repetitions: 36 });
    expect(training.heatmap.find((day) => day.date === "2026-02-28")).toMatchObject({
      sessions: 2,
      repetitions: 72,
    });
    expect(
      training.recent.flatMap((session) => session.exercises.map((exercise) => exercise.name)).sort(),
    ).toEqual(["上月最后一秒", "上月第一秒", "修正到上月", "本月第一秒"].sort());
  }
});

it("健康建议沿用 N1 采纳和拒绝，过期状态摘要不复活已处理的任务", async () => {
  const ws = await freshWorkspace();
  const adopt = await proposeTask(ws, { title: "合成训练建议", source: "health/STATUS.md" });
  const reject = await proposeTask(ws, { title: "合成休息建议" });
  const before = ws.readText("health/STATUS.md");
  ws.writeText(
    "health/STATUS.md",
    `---\nupdated: null\nnext:\n  - id: summary\n    ref: ${reject.record.id}\n    title: 过期摘要\n    status: proposed\n---\n\n保留原文\n`,
  );
  expect(
    readHealthPage(ws)
      .next.map((item) => item.taskId)
      .sort(),
  ).toEqual([adopt.record.id, reject.record.id].sort());
  await adoptTask(ws, adopt.record.id);
  await cancelTask(ws, reject.record.id);
  expect(readHealthPage(ws).next).toEqual([
    expect.objectContaining({ taskId: adopt.record.id, status: "todo" }),
  ]);
  expect(readRecords(ws, "task").find((row) => row.id === reject.record.id)).toMatchObject({
    status: "cancelled",
    rev: 2,
    by: "user",
  });
  expect(ws.readText("health/STATUS.md")).toContain("保留原文");
  ws.writeText("health/STATUS.md", before);
});

it("健康页保留热量误差、AI 来源及没有设备配速时的同项目平均配速", async () => {
  const ws = await freshWorkspace();
  holdOverview(ws);
  const ts = "2026-11-30T10:00:00+08:00";
  addRecord(ws, "meal", {
    ts,
    meal: "早",
    items: [{ name: "燕麦" }],
    kcal: 420,
    protein_g: 23,
    uncertainty: 45,
    source: "nut-ai",
  });
  const record = addRecord(
    ws,
    "workout",
    { ts, modality: "cardio", exercise: "慢跑", distance_km: 5, duration_min: 27 },
    { by: "agent" },
  );
  ws.writeJson(
    ".kaitu/inbox-records.json",
    { "run.records.jsonl": { agent: "合成教练", records: [{ type: "workout", id: record.record.id }] } },
    { internal: true },
  );
  const page = readHealthPage(ws, new Date("2026-11-30T12:00:00+08:00"));
  expect(page.nutrition.meals[0]).toMatchObject({ estimated: true, uncertainty: 45, aiEstimated: true });
  expect(page.training.recent[0]?.exercises[0]).toMatchObject({
    pace: 324,
    recorder: "云端 Agent · 合成教练",
  });
});

it("按当地日期累计，夏令时回拨的两笔、零值与估算来源分别保留", async () => {
  const ws = await freshWorkspace("America/New_York");
  holdOverview(ws);
  const meal = (ts: string, source: string, protein_g: number) =>
    addRecord(ws, "meal", { ts, meal: "早", items: [{ name: "测试" }], kcal: 50, source, protein_g }).record;
  const rows = [
    meal("2026-11-01T03:59:59Z", "manual", 99),
    meal("2026-11-01T05:30:00Z", "manual", 0),
    meal("2026-11-01T06:30:00Z", "ai-estimate", 7),
    meal("2026-11-02T07:00:00Z", "estimate", 0),
  ];
  const estimates = new Set<string>();
  const totals = dailyRecordTotals(rows, ws.timeZone(), "protein_g", "ts", 1, {
    from: "2026-11-01",
    estimates,
  });
  expect([...totals]).toEqual([
    ["2026-11-01", 7],
    ["2026-11-02", 0],
  ]);
  expect([...estimates]).toEqual(["2026-11-01", "2026-11-02"]);
  const page = readHealthPage(ws, new Date("2026-11-02T12:00:00Z"));
  expect(page.nutrition.meals.find((r) => r.id === rows[2]?.id)?.aiEstimated).toBe(true);
  expect(page.nutrition.meals.find((r) => r.id === rows[3]?.id)?.aiEstimated).toBeUndefined();
});
