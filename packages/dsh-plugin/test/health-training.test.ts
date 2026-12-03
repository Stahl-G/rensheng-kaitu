import { addRecord, readHealthPage } from "@kaitu/core";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, test, vi } from "vitest";
import { clonedWorkspace, freshWorkspace, workout } from "../../core/test/helpers.js";
import { HealthPage } from "../src/client/HealthPage.js";
import { LocaleContext } from "../src/client/i18n.js";

test("sparse health data hides training charts while other records and later workouts remain available", async () => {
  const ws = await freshWorkspace("UTC");
  const now = new Date("2026-11-01T12:00:00Z");
  const ts = "2026-11-01T08:00:00Z";
  addRecord(ws, "metric", { ts, kind: "weight", value: 71, unit: "kg", source: "manual" });
  addRecord(ws, "activity", { ts, date: "2026-11-01", steps: 0, source: "estimate" });
  const loadHealth = async () => readHealthPage(ws, now);
  const props = {
    loadHealth,
    loadHealthPhoto: vi.fn(),
    onPrompt: vi.fn(),
    adoptTask: vi.fn(),
    cancelTask: vi.fn(),
  };
  let app!: ReturnType<typeof create>;
  const sections = () => app.root.findAllByType("section").map((item) => item.props["aria-label"]);
  const select = async (tab: string) =>
    act(async () =>
      app.root
        .findAllByProps({ role: "tab" })
        .find((item) => item.children.includes(tab))
        ?.props.onClick(),
    );
  try {
    await act(async () => {
      app = create(createElement(HealthPage, props));
    });
    expect(sections()).not.toContain("训练");
    expect(sections()).not.toContain("近 5 周训练量");
    expect(sections()).not.toContain("最近的训练");
    expect(JSON.stringify(app.toJSON())).toContain("≈0");
    await select("身体数据");
    expect(JSON.stringify(app.toJSON())).toContain("71");
    await select("体态照片");
    expect(app.root.findAllByProps({ role: "tab", "aria-selected": true })[0]?.children).toContain(
      "体态照片",
    );

    addRecord(ws, "meal", {
      ts,
      meal: "午",
      items: [{ name: "合成午餐" }],
      kcal: 0,
      protein_g: 0,
      source: "manual",
    });
    addRecord(ws, "workout", { ...workout, ts, exercise: "合成徒手训练", weight_kg: 0 });
    await act(async () =>
      app.update(createElement(HealthPage, { ...props, loadHealth: async () => loadHealth() })),
    );
    await select("饮食");
    expect(JSON.stringify(app.toJSON())).toContain("合成午餐");
    await select("训练");
    expect(sections()).toContain("训练");
    expect(sections()).toContain("近 5 周训练量");
    expect(sections()).toContain("最近的训练");
    const text = JSON.stringify(app.toJSON());
    expect(text).toContain("合成徒手训练");
    expect(text).toContain("0 kg");
  } finally {
    await act(async () => app?.unmount());
  }
});

test.each([0, 2000])(
  "older step records (%i) keep the fourteen-day detail chart accessible",
  async (steps) => {
    const ws = await freshWorkspace("UTC");
    const now = new Date("2026-11-16T12:00:00Z");
    addRecord(ws, "activity", {
      ts: "2026-11-06T08:00:00Z",
      date: "2026-11-06",
      steps,
      source: "manual",
    });
    const data = readHealthPage(ws, now);
    expect(data.dashboard?.activity.every((day) => day.steps === null)).toBe(true);
    expect(data.steps.find((day) => day.date === "2026-11-06")?.value).toBe(steps);
    let app!: ReturnType<typeof create>;
    try {
      await act(async () => {
        app = create(
          createElement(HealthPage, {
            loadHealth: async () => data,
            loadHealthPhoto: vi.fn(),
            onPrompt: vi.fn(),
            adoptTask: vi.fn(),
            cancelTask: vi.fn(),
          }),
        );
      });
      const tab = app.root
        .findAllByProps({ role: "tab" })
        .find((item) => item.children.includes("睡眠与活动"));
      expect(tab).toBeDefined();
      await act(async () => tab?.props.onClick());
      expect(app.root.findAllByType("section").map((item) => item.props["aria-label"])).toContain(
        "近 14 天步数",
      );
    } finally {
      await act(async () => app?.unmount());
    }
  },
);

test("a second photo date opens a comparison while keeping the local-photo notice", async () => {
  const data = readHealthPage(await clonedWorkspace("UTC"));
  const photo = {
    id: "photo-1",
    date: "2026-11-01",
    ts: "2026-11-01T12:00:00Z",
    pose: "front" as const,
    notes: null,
  };
  const props = {
    loadHealth: async () => ({ ...data, photos: [photo] }),
    loadHealthPhoto: vi.fn(async () => "data:image/png;base64,AA=="),
    onPrompt: vi.fn(),
    adoptTask: vi.fn(),
    cancelTask: vi.fn(),
    selectedTab: "体态照片",
  };
  let app!: ReturnType<typeof create>;
  try {
    await act(async () => {
      app = create(createElement(HealthPage, props));
    });
    expect(app.root.findAllByType("img")).toHaveLength(1);
    expect(app.root.findAllByType("select")).toHaveLength(0);
    const disclosure = app.root.findByType("details");
    expect(disclosure.props.open).toBe(true);
    expect(disclosure.findByType("summary").findByType("time").props.dateTime).toBe(photo.date);
    expect(JSON.stringify(app.toJSON())).toContain("只读取本机照片");
    await act(async () =>
      app.update(
        createElement(HealthPage, {
          ...props,
          loadHealth: async () => ({
            ...data,
            photos: [{ ...photo, id: "photo-2", date: "2026-11-02", ts: "2026-11-02T12:00:00Z" }, photo],
          }),
        }),
      ),
    );
    expect(app.root.findAllByType("select").map((item) => item.props.value)).toEqual([
      "2026-11-01",
      "2026-11-02",
    ]);
    expect(app.root.findAllByType("img")).toHaveLength(2);
  } finally {
    await act(async () => app?.unmount());
  }
});

test("an unconfirmed decline reloads the latest suggestion before another decision", async () => {
  const data = readHealthPage(await clonedWorkspace("UTC"));
  const suggestion = { id: "health-test", taskId: "health-test", title: "Walk", status: "proposed" as const };
  const cancelTask = vi.fn().mockRejectedValueOnce(new Error("fixture failure")).mockResolvedValue(undefined);
  const loadHealth = vi
    .fn()
    .mockResolvedValueOnce({ ...data, next: [suggestion] })
    .mockResolvedValueOnce({ ...data, next: [suggestion] })
    .mockResolvedValue(data);
  const adoptTask = vi.fn();
  let app!: ReturnType<typeof create>;
  const button = (label: string) =>
    app.root.findAllByType("button").find((item) => item.children.includes(label));
  try {
    await act(async () => {
      app = create(
        createElement(HealthPage, {
          loadHealth,
          loadHealthPhoto: vi.fn(),
          onPrompt: vi.fn(),
          adoptTask,
          cancelTask,
        }),
      );
    });
    await act(async () => button("不用了")?.props.onClick());
    expect(app.root.findByProps({ role: "alert" }).children).toContain("建议的处理结果未确认");
    await act(async () => button("刷新建议")?.props.onClick());
    expect(cancelTask).toHaveBeenCalledTimes(1);
    await act(async () => button("不用了")?.props.onClick());
    expect(cancelTask.mock.calls).toEqual([["health-test"], ["health-test"]]);
    expect(adoptTask).not.toHaveBeenCalled();
    expect(app.root.findByType("output").children).toContain("已拒绝");
  } finally {
    await act(async () => app?.unmount());
  }
});

test("the English meal shows its local time, explicit uncertainty and AI source", async () => {
  const ws = await clonedWorkspace("Asia/Shanghai");
  const ts = "2026-12-02T03:27:00Z";
  addRecord(ws, "meal", {
    ts,
    meal: "午",
    items: [{ name: "Oats" }],
    kcal: 420,
    protein_g: 23,
    uncertainty: 45,
    source: "nut-ai",
  });
  const data = readHealthPage(ws, new Date("2026-12-02T12:00:00Z"));
  let app!: ReturnType<typeof create>;
  try {
    await act(async () => {
      app = create(
        createElement(
          LocaleContext.Provider,
          { value: "en" },
          createElement(HealthPage, {
            loadHealth: async () => data,
            loadHealthPhoto: vi.fn(),
            onPrompt: vi.fn(),
            adoptTask: vi.fn(),
            cancelTask: vi.fn(),
          }),
        ),
      );
    });
    await act(async () =>
      app.root
        .findAllByProps({ role: "tab" })
        .find((tab) => tab.children.includes("Meals"))
        ?.props.onClick(),
    );
    const text = JSON.stringify(app.toJSON());
    expect(text).toContain("Dec 2, 11:27 AM");
    expect(text).toContain('"420 kcal ± 45 kcal · AI estimate"');
  } finally {
    await act(async () => app?.unmount());
  }
});
