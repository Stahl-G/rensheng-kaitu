import { expect, it } from "vitest";
import { addRecord, readOverviewPage, refreshOverview, stringifyFrontmatter } from "../src/index.js";
import { clonedWorkspace } from "./helpers.js";

it("换时区后总览按新规则显示提醒和交接，秋季重复的一小时保留各自的偏移", async () => {
  const ws = await clonedWorkspace("Asia/Singapore");
  const first = "2026-11-01T16:30:00.125+08:00";
  const second = "2026-11-01T17:30:00+08:00";
  const now = new Date(second);
  addRecord(
    ws,
    "task",
    { title: "合成提醒", status: "open", due: "2026-11-01", remind_at: first },
    { by: "user", now },
  );
  ws.writeText(
    "handoffs/20261101T1730-synthetic.md",
    stringifyFrontmatter({ agent: "synthetic", at: second }, ""),
  );
  refreshOverview(ws, now);
  expect(ws.readText("OVERVIEW.md")).toContain(first);

  ws.writeText("me/rules.md", ws.readText("me/rules.md").replace("Asia/Singapore", "America/Los_Angeles"));
  refreshOverview(ws, now);
  const overview = ws.readText("OVERVIEW.md");
  expect(overview).toContain("截止：2026-11-01 提醒：2026-11-01T01:30:00.125-07:00");
  expect(overview).toContain("synthetic · 2026-11-01T01:30:00-08:00");
});

it("跨月换时区时，训练和饮食按当地日汇总且来源仍指向实际记录文件", async () => {
  const ws = await clonedWorkspace("Asia/Singapore");
  const now = new Date("2026-11-01T06:59:00Z");
  const workout = addRecord(
    ws,
    "workout",
    { modality: "cardio", exercise: "跑步", duration_min: 5 },
    { now },
  );
  const meal = addRecord(
    ws,
    "meal",
    { items: [{ name: "合成餐" }], kcal: 100, protein_g: 10, source: "manual" },
    { now },
  );
  ws.writeText("me/rules.md", ws.readText("me/rules.md").replace("Asia/Singapore", "America/Los_Angeles"));

  const page = await readOverviewPage(ws, now);
  expect(page.today).toBe("2026-10-31");
  for (const [key, record, value] of [
    ["workouts", workout, 1],
    ["protein", meal, 10],
  ] as const) {
    const metric = page.metrics.find((item) => item.key === key);
    expect(metric?.daily.at(-1)).toMatchObject({ date: "2026-10-31", value });
    expect(metric?.sources.map((source) => source.file)).toEqual([record.file]);
    expect(ws.readText(record.file)).toContain(record.record.id);
  }
});
