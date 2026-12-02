import { rmSync } from "node:fs";
import {
  adoptOnboardingMatter,
  applyResultAction,
  createProject,
  lifeMap,
  readCalendar,
  readDirectionMap,
  readExploration,
  readHome,
  readHomeSources,
  readLibrary,
  readMe,
  readNews,
  readOverviewPage,
  readProjectPage,
  readProjectsPage,
  resultDraft,
  saveOnboardingMatter,
  setProject,
  writeExploration,
} from "@kaitu/core";
import { createElement, useState } from "react";
import { type ReactTestRenderer, act, create } from "react-test-renderer";
import { afterEach, expect, test, vi } from "vitest";
import { clonedWorkspace } from "../../core/test/helpers.js";
import { DirectionMap } from "../src/client/DirectionMap.js";
import { DirectionsPage } from "../src/client/DirectionsPage.js";
import { ExplorePluginFrame } from "../src/client/ExplorePluginFrame.js";
import { OverviewPage, type OverviewPageProps } from "../src/client/OverviewPage.js";
import { PlansCard } from "../src/client/Plans.js";
import { ProjectsPage } from "../src/client/ProjectsPage.js";
import { TodayBoard } from "../src/client/TodayBoard.js";
import { LifeHome } from "../src/client/TodayPage.js";

vi.mock("../src/client/PaperMap.js", () => ({ PaperMap: () => null }));
afterEach(() => vi.unstubAllGlobals());

async function setup(extra: Partial<OverviewPageProps> = {}) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", {
    body: { hasAttribute: () => false },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getElementById: () => null,
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  const ws = await clonedWorkspace();
  const project = await createProject(ws, {
    title: "合成导航项目",
    slug: "navigation-project",
    kind: "personal",
  });
  await setProject(ws, project.slug, { next: [{ id: "next", title: "查看项目原文", status: "todo" }] });
  const matter = await saveOnboardingMatter(ws, "合成导航目标");
  await adoptOnboardingMatter(ws, matter.source, {
    goal: "合成导航目标",
    current: "已有原文",
    next: "写一段",
  });
  const direction = await writeExploration(ws, {
    operation: "create_direction",
    data: { title: "合成导航方向", motivation: "检验来源跳转", hypothesis: "能找到对应记录" },
  });
  const props = {
    hosted: true,
    resultDraft: async (root, value, expected) => resultDraft(ws, root, value, expected),
    loadPreferences: async () => ({ locale: "zh-CN", followSystem: false, exploreEntries: ["directions"] }),
    load: async () => readOverviewPage(ws),
    loadHome: async () => ({ data: readHome(await readHomeSources(ws)), loading: false, error: null }),
    loadCalendar: async () => readCalendar(ws),
    loadLifeMap: async () => lifeMap(ws),
    loadNews: async () => readNews(ws),
    loadMe: async () => readMe(ws),
    loadOnboarding: async () => ({ showGuide: false, hasUserData: true }),
    loadCalendarPush: async () => ({}),
    loadProjects: async () => readProjectsPage(ws),
    loadProject: async (slug: string) => readProjectPage(ws, slug),
    loadLibrary: async (query: Parameters<typeof readLibrary>[1]) => readLibrary(ws, query),
    loadExploration: async () => readExploration(ws),
    loadDirectionMap: async () => readDirectionMap(ws),
    generateDirectionMap: async () => readDirectionMap(ws),
    dismissDirectionLink: async () => readDirectionMap(ws),
    renderAsk: () => null,
    ...extra,
  } as unknown as OverviewPageProps;
  let app!: ReactTestRenderer;
  await act(async () => {
    app = create(createElement(OverviewPage, props));
  });
  await vi.waitFor(() => expect(app.root.findByType(LifeHome).props.home?.data).toBeTruthy());
  return { ws, app, project, direction, props };
}
async function click(app: ReactTestRenderer, text: string) {
  const button = app.root
    .findAllByType("button")
    .find(
      (node) =>
        node.children.filter((child) => typeof child === "string").join("") === text ||
        node.findAllByType("strong").some((child) => child.children.includes(text)) ||
        node.findAllByType("span").some((child) => child.children.includes(text)),
    );
  if (!button) throw new Error(`Missing action: ${text}`);
  await act(async () => {
    button.props.onClick();
  });
}
async function navigate(app: ReactTestRenderer, label: string) {
  const nav = app.root.findByProps({ "aria-label": "主要导航" });
  const button = nav
    .findAllByType("button")
    .find((node) => node.findAllByType("span").some((child) => child.children.includes(label)));
  await act(async () => {
    button?.props.onClick();
  });
}

test.each([
  ["en-GB", "Main navigation"],
  ["zh-TW", "主要导航"],
])("unreadable preferences follow %s without saving", async (language, label) => {
  vi.stubGlobal("navigator", { languages: [language] });
  const loadPreferences = vi.fn().mockRejectedValue(new Error("Synthetic preference read failed"));
  const savePreferences = vi.fn();
  const { ws, app } = await setup({ loadPreferences, savePreferences });
  try {
    expect(loadPreferences).toHaveBeenCalledWith(language);
    expect(app.root.findByType("nav").props["aria-label"]).toBe(label);
    expect(savePreferences).not.toHaveBeenCalled();
  } finally {
    await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("Today opens the chosen project ahead of unrelated plans and returns to Today", async () => {
  const { ws, app, project } = await setup();
  try {
    await act(async () => {
      app.root.findByProps({ "aria-label": "打开合成导航项目" }).props.onClick();
    });
    await vi.waitFor(() =>
      expect(
        app.root
          .findByType(ProjectsPage)
          .findAllByType("h2")
          .some((node) => node.children.includes("合成导航项目")),
      ).toBe(true),
    );
    expect(app.root.findAllByType(PlansCard)).toHaveLength(0);
    expect(app.root.findByType(ProjectsPage).props.initialProject).toBe(project.slug);
    await click(app, "← 今天");
    expect(app.root.findAllByType(LifeHome)).toHaveLength(1);
    expect((await readOverviewPage(ws)).plans.goals[0]?.title).toBe("合成导航目标");
    await navigate(app, "资料");
    await click(app, "在做的事");
    await click(app, "合成导航项目 →");
    await vi.waitFor(() =>
      expect(app.root.findByType(ProjectsPage).findAllByType("h2").length).toBeGreaterThan(0),
    );
    await click(app, "← 全部项目");
    expect(
      app.root
        .findByType(ProjectsPage)
        .findAllByType("button")
        .some(
          (node) => node.children.filter((child) => typeof child === "string").join("") === "合成导航项目 →",
        ),
    ).toBe(true);
  } finally {
    await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("map record actions open the matching saved goal, project and direction", async () => {
  const { ws, app, project, direction } = await setup();
  try {
    await navigate(app, "开图");
    await click(app, "方向");
    const goal = (await readOverviewPage(ws)).plans.goals[0];
    if (!goal) throw new Error("Goal missing");
    await vi.waitFor(() => {
      const card = app.root.findByType(DirectionMap).findByProps({ "data-node": `goal:${goal.id}` });
      expect(card.findAllByType("button").map((button) => button.children)).toContainEqual(["完成"]);
      expect(card.findAllByType("button").map((button) => button.children)).toContainEqual(["改期"]);
    });
    expect(app.root.findAllByType(PlansCard)).toHaveLength(0);
    await click(app, "合成导航目标");
    expect(app.root.findByType(PlansCard).findByProps({ id: `plan-${goal.id}` })).toBeTruthy();
    expect(app.root.findByType(PlansCard).props.plans.projects).toBeGreaterThan(0);
    await click(app, "← 方向");
    await vi.waitFor(() => expect(app.root.findAllByType(DirectionMap)).toHaveLength(1));
    await click(app, "合成导航项目");
    await vi.waitFor(() =>
      expect(
        app.root
          .findByType(ProjectsPage)
          .findAllByType("h2")
          .some((node) => node.children.includes("合成导航项目")),
      ).toBe(true),
    );
    expect(app.root.findByType(ProjectsPage).props.initialProject).toBe(project.slug);
    await click(app, "← 方向");
    await click(app, "合成导航方向");
    expect(app.root.findByType(DirectionsPage).props.initialDirection).toBe(direction.id);
    await vi.waitFor(() =>
      expect(
        app.root
          .findByType(DirectionsPage)
          .findAllByType("h2")
          .some((node) => node.children.includes("合成导航方向")),
      ).toBe(true),
    );
    expect(readExploration(ws).directions.find((row) => row.id === direction.id)?.title).toBe("合成导航方向");
    await click(app, "← 方向");
    await click(app, "合成导航方向");
    expect(app.root.findByType(DirectionsPage).props.initialDirection).toBe(direction.id);
  } finally {
    await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("plugin handoff returns to the same frame and retains an edited Ask draft", async () => {
  const id = "plugin:synthetic";
  let mounts = 0;
  function Draft() {
    const [text, setText] = useState(() => {
      mounts++;
      return "合成对话草稿";
    });
    return createElement("textarea", {
      value: text,
      onChange: (event: { target: { value: string } }) => setText(event.target.value),
    });
  }
  const { ws, app } = await setup({
    loadPreferences: async () => ({
      locale: "zh-CN",
      followSystem: false,
      exploreEntries: [id],
      explorePlugins: [id],
    }),
    plugins: async (action) =>
      action === "explore"
        ? [{ id, title: ["合成插件", "Synthetic"], description: ["", ""], icon: "◇" }]
        : "http://127.0.0.1:34567/",
    renderAsk: () => createElement(Draft),
  } as Partial<OverviewPageProps>);
  try {
    await navigate(app, "开图");
    await click(app, "合成插件");
    const frame = app.root.findByType(ExplorePluginFrame);
    await act(async () => {
      expect(frame.props.onDraft("合成材料")).toBe(true);
    });
    const textarea = app.root.findByType(Draft).findByType("textarea");
    await act(async () => {
      textarea.props.onChange({ target: { value: "还没有发送的补充问题" } });
    });
    await click(app, "← 返回合成插件");
    expect(app.root.findByType(Draft).parent?.props.hidden).toBe(true);
    expect(app.root.findByType(ExplorePluginFrame)).toBe(frame);
    expect(frame.props.active).toBe(true);
    await navigate(app, "问问");
    expect(app.root.findByType(Draft).findByType("textarea").props.value).toBe("还没有发送的补充问题");
    expect(mounts).toBe(1);
  } finally {
    await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("global shortcuts follow the selected step but never take native text undo or restore an expired completion", async () => {
  const resultAction = vi.fn<NonNullable<OverviewPageProps["resultAction"]>>();
  const renderAsk = vi.fn(() => null);
  const { ws, app } = await setup({
    resultAction,
    captureOnce: vi.fn(),
    renderAsk,
  });
  resultAction.mockImplementation(async (_root, request) => applyResultAction(ws, request));
  const focus = vi.fn();
  const scrollIntoView = vi.fn();
  vi.spyOn(document, "getElementById").mockReturnValue({ focus, scrollIntoView } as unknown as HTMLElement);
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
  const key = (value: string, extra: Record<string, unknown> = {}, target?: object) => {
    const event = new Event("keydown", { cancelable: true });
    Object.assign(event, { key: value, metaKey: true, ...extra });
    if (target) Object.defineProperty(event, "target", { value: target });
    window.dispatchEvent(event);
    return event;
  };
  try {
    const steps = app.root.findByType(LifeHome).props.home.data.steps;
    const selected = steps[1];
    expect(selected).toBeTruthy();
    await click(app, selected.title);
    await act(async () => {
      key("j");
    });
    expect(renderAsk.mock.calls.at(-1)?.[0]).toContain(selected.title);
    expect(renderAsk.mock.calls.at(-1)?.[9]).toBeUndefined();
    await act(async () => {
      key("n");
    });
    expect(app.root.findAllByProps({ role: "complementary" })).toHaveLength(0);
    expect(renderAsk.mock.calls.at(-1)?.[5]).toBe(false);
    await navigate(app, "资料");
    await act(async () => {
      key("j");
    });
    expect(app.root.findByProps({ role: "complementary" }).props.hidden).toBe(false);
    await act(async () => app.root.findByProps({ "aria-label": "关闭问问" }).props.onClick());
    await act(async () => {
      expect(key("n").defaultPrevented).toBe(true);
    });
    expect(app.root.findAllByType(LifeHome)).toHaveLength(1);
    expect(document.getElementById).toHaveBeenLastCalledWith("today-ask");
    expect(focus).toHaveBeenCalled();
    expect(scrollIntoView).toHaveBeenCalled();
    await act(async () => app.root.findByType(LifeHome).props.setAskText("Unsaved quick note"));
    await navigate(app, "资料");
    await act(async () => {
      key("n");
    });
    expect(app.root.findByType(LifeHome).props.askText).toBe("Unsaved quick note");
    const board = () => app.root.findByType(TodayBoard);
    await act(async () =>
      board()
        .findByType("input")
        .props.onChange({ target: { value: "Actual result" } }),
    );
    await act(async () => board().findByType("form").props.onSubmit({ preventDefault: vi.fn() }));
    const session = app.root.findByType(LifeHome).props.session;
    await act(async () => {
      await vi.waitFor(() => expect(session.read().receipt?.step.id).toBe(selected.id));
    });
    expect(readHome(await readHomeSources(ws)).steps?.some((step) => step.key === selected.key)).toBe(false);
    await navigate(app, "资料");
    expect(app.root.findAllByType(TodayBoard)).toHaveLength(0);
    for (const target of [
      { closest: () => ({ tagName: "INPUT" }) },
      { closest: () => ({ tagName: "TEXTAREA" }) },
      { isContentEditable: true },
      { closest: () => ({ contentEditable: "plaintext-only" }) },
    ]) {
      expect(key("z", {}, target).defaultPrevented).toBe(false);
    }
    for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { repeat: true }])
      expect(key("z", extra).defaultPrevented).toBe(false);
    expect(resultAction).toHaveBeenCalledOnce();
    await act(async () => {
      expect(key("z").defaultPrevented).toBe(false);
      key("z");
    });
    expect(resultAction).toHaveBeenCalledOnce();
    expect(session.read().receipt).toBeUndefined();
    expect(readHome(await readHomeSources(ws)).steps?.some((step) => step.key === selected.key)).toBe(false);
    await navigate(app, "今天");
    expect(
      board()
        .findAllByType("button")
        .some((button) => button.children.includes("撤销")),
    ).toBe(false);
  } finally {
    await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("a workspace event and a goal save refresh the latest plan even after leaving the map", async () => {
  const listeners = new Set<() => void>();
  const { ws, app, props } = await setup({
    subscribe: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  });
  try {
    await navigate(app, "开图");
    await click(app, "方向");
    const before = await readOverviewPage(ws);
    const read = Promise.withResolvers<typeof before>();
    const afterWrite = Promise.withResolvers<typeof before>();
    const latest = {
      ...before,
      plans: {
        ...before.plans,
        goals: before.plans.goals.map((goal) => ({ ...goal, title: "合成同步目标" })),
      },
    };
    const load = vi
      .fn<OverviewPageProps["load"]>()
      .mockReturnValueOnce(read.promise)
      .mockReturnValueOnce(afterWrite.promise)
      .mockResolvedValue(latest);
    await act(async () => app.update(createElement(OverviewPage, { ...props, load })));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    let saved!: Promise<void>;
    await act(async () => {
      for (const notify of listeners) notify();
      saved = app.root.findByType(DirectionMap).props.planActions.refresh();
    });
    expect(load).toHaveBeenCalledTimes(1);
    await navigate(app, "今天");
    await act(async () => read.resolve(before));
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => {
      afterWrite.resolve(latest);
      await saved;
    });
    expect(app.root.findByType(LifeHome).props.data.plans.goals[0].title).toBe("合成同步目标");
  } finally {
    await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});
