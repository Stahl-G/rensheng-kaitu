import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  adoptOnboardingMatter,
  applyResultAction,
  changeOnboardingNext,
  driveStatus,
  initWorkspace,
  onboardingStatus,
  readHome,
  readHomeSources,
  readOnboardingMatter,
  readOverviewPage,
  resultDraft,
  saveOnboardingChoices,
  saveOnboardingMatter,
  workspaceBackupRequest,
} from "@kaitu/core";
import { type ComponentProps, createElement, useState } from "react";
import { act, create } from "react-test-renderer";
import { expect, test, vi } from "vitest";
import { freshWorkspace, tmp } from "../../core/test/helpers.js";
import { OnboardingMatter } from "../src/client/OnboardingMatter.js";
import { OnboardingPage, STORAGE_STEP } from "../src/client/OnboardingPage.js";
import { PlansCard } from "../src/client/Plans.js";
import { PROVIDERS, StorageChoice } from "../src/client/StorageChoice.js";
import { LifeHome } from "../src/client/TodayPage.js";
import { createTodayBoardSession } from "../src/client/result-session.js";

test("输入框回车直接把目标带入手动采纳，并可完成及回读结果", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const ws = await freshWorkspace();
  const goal = "完成一篇合成短文";
  const next = "写下第一段";
  const done = vi.fn();
  const organize = vi.fn(async (source: string) => readOnboardingMatter(ws, source));
  const refresh = async () => {};
  const services = {
    saveOnboardingMatter: vi.fn((text: string) => saveOnboardingMatter(ws, text)),
    organizeOnboardingMatter: organize,
    adoptOnboardingMatter: (source: string, draft: Parameters<typeof adoptOnboardingMatter>[2]) =>
      adoptOnboardingMatter(ws, source, draft),
    changeOnboardingNext: (id: string, rev: number, action: string, value: string) =>
      changeOnboardingNext(ws, id, rev, action, value),
  };
  const Flow = () => {
    const [step, setStep] = useState(0);
    const [status, setStatus] = useState(onboardingStatus(ws));
    return createElement(OnboardingPage, {
      ...services,
      status,
      step,
      setStep,
      onStatus: setStatus,
      builtin: true,
      chooseOnboarding: (input) => saveOnboardingChoices(ws, input),
      loadSettings: async () => ({ storage: { root: ws.root, provider: "local" }, backup: {} }),
      refresh,
      onComplete: done,
      onPrompt: vi.fn(),
      openSource: vi.fn(),
    } as ComponentProps<typeof OnboardingPage>);
  };
  let app!: ReturnType<typeof create>;
  try {
    await act(async () => {
      app = create(createElement(Flow));
    });
    await act(async () =>
      app.root.findByProps({ id: "onboarding-goal" }).props.onChange({ target: { value: goal } }),
    );
    await act(async () => app.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    await vi.waitFor(() =>
      expect(app.root.findByProps({ id: "onboarding-original" }).props.value).toBe(goal),
    );
    expect(app.root.findAllByType(StorageChoice)).toHaveLength(0);
    expect(onboardingStatus(ws).choices?.storage).toBe(false);
    expect(app.root.findByType(OnboardingPage).props.step).toBe(1);
    const click = async (label: string) => {
      const button = app.root.findAllByType("button").find((item) => item.children.includes(label));
      if (!button) throw new Error(`找不到按钮：${label}`);
      await act(async () => button.props.onClick());
    };
    await click("保存并整理");
    expect(services.saveOnboardingMatter).toHaveBeenCalledOnce();
    await act(async () => {
      await services.saveOnboardingMatter.mock.results[0].value;
    });
    expect(organize).toHaveBeenCalledOnce();
    await act(async () => {
      await organize.mock.results[0].value;
    });
    const fields = app.root.findByType(OnboardingMatter).findAllByType("textarea");
    expect(fields[0].props.disabled).toBe(false);
    expect(fields[0].props.value).toBe(goal);
    await act(async () => fields[2]?.props.onChange({ target: { value: next } }));
    await click("采纳这个下一步");
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    const overview = await readOverviewPage(ws);
    expect(overview.plans.goals).toHaveLength(1);
    expect(overview.plans.goals[0]).toMatchObject({ title: goal, next: { title: next } });
    await act(async () => app.unmount());
    const resultSession = createTodayBoardSession(ws.root, undefined, async (root, value, expected) =>
      resultDraft(ws, root, value, expected),
    );
    await resultSession.ready;
    await act(async () => {
      app = create(
        createElement(PlansCard, {
          resultSession,
          resultAction: async (_root, request) => applyResultAction(ws, request),
          plans: overview.plans,
          ...services,
          changeNext: services.changeOnboardingNext,
          addGoalNext: vi.fn(),
          refresh,
          open: vi.fn(),
        }),
      );
    });
    await click("完成");
    await act(async () => app.root.findByType("input").props.onChange({ target: { value: "第一段已写好" } }));
    await act(async () => app.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    await vi.waitFor(async () =>
      expect((await readOverviewPage(ws)).plans.goals[0]?.lastResult).toBe("第一段已写好"),
    );
    expect((await readOverviewPage(ws)).plans.goals[0]?.next).toBeNull();
  } finally {
    if (app) await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
    vi.unstubAllGlobals();
  }
});

test("空首页可主动开始，已有目标直达其ID，老用户不出现新手开始操作", async () => {
  const ws = await freshWorkspace();
  let app!: ReturnType<typeof create>;
  try {
    const data = await readOverviewPage(ws);
    const home = { data: readHome(await readHomeSources(ws)), loading: false, error: null };
    const begin = vi.fn();
    const openGoal = vi.fn();
    const handover = vi.fn();
    const props = {
      data,
      home,
      firstVisit: true,
      begin,
      openGoal,
      handover,
      askText: "",
      setAskText: vi.fn(),
      loadProjects: async () => [],
      library: vi.fn(),
      loadLibrary: vi.fn(),
      openProject: vi.fn(),
    } as unknown as ComponentProps<typeof LifeHome>;
    await act(async () => {
      app = create(createElement(LifeHome, props));
    });
    const start = app.root.findAllByType("button").find((button) => button.children.includes("设定目标"));
    expect(start).toBeDefined();
    expect(app.root.findAllByProps({ id: "life-handover-start" })).toHaveLength(0);
    await act(async () => start?.props.onClick());
    expect(begin).toHaveBeenCalledOnce();
    await act(async () => app.update(createElement(LifeHome, { ...props, firstVisit: false })));
    expect(app.root.findAllByType("button").some((button) => button.children.includes("设定目标"))).toBe(
      false,
    );
    const saved = await saveOnboardingMatter(ws, "合成目标");
    await adoptOnboardingMatter(ws, saved.source, { goal: "合成目标", current: "", next: "合成下一步" });
    const updated = { ...home, data: readHome(await readHomeSources(ws)) };
    const target = updated.data.threads.find((thread) => thread.kind === "goal");
    expect(target).toBeDefined();
    await act(async () =>
      app.update(createElement(LifeHome, { ...props, home: updated, firstVisit: false })),
    );
    await act(async () => app.root.findByProps({ "aria-label": "打开合成目标" }).props.onClick());
    expect(openGoal).toHaveBeenCalledWith(target?.id);
    const entries = app.root.findAllByProps({ id: "life-handover-start" });
    expect(entries).toHaveLength(1);
    await act(async () => entries[0]?.props.onClick());
    expect(handover).toHaveBeenCalledOnce();
    expect(props.library).not.toHaveBeenCalled();
    await act(async () =>
      app.update(
        createElement(LifeHome, {
          ...props,
          firstVisit: true,
          home: { data: null, loading: false, error: "首页读取中断" },
        }),
      ),
    );
    expect(app.root.findByProps({ role: "alert" }).children).toContain("首页读取中断");
    const recovery = app.root.findAllByType("button").find((button) => button.children.includes("打开资料"));
    expect(recovery).toBeDefined();
    expect(JSON.stringify(app.toJSON())).not.toMatch(/暂无下一步|设定目标/);
    await act(async () => recovery?.props.onClick());
    expect(props.library).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledOnce();
  } finally {
    if (app) await act(async () => app.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("首次开头不迁移资料，话题原文与已选过的位置都保留", async () => {
  const ws = await freshWorkspace();
  const loadSettings = vi.fn();
  const moveStorage = vi.fn();
  const options = { stateRoot: tmp() };
  const Flow = () => {
    const [step, setStep] = useState(0);
    const [status, setStatus] = useState(() => onboardingStatus(ws, options));
    return createElement(OnboardingPage, {
      status,
      step,
      setStep,
      onStatus: setStatus,
      builtin: false,
      loadSettings,
      moveStorage,
      chooseOnboarding: (input) => saveOnboardingChoices(ws, input, options),
      refresh: async () => {},
      openSource: vi.fn(),
      onComplete: vi.fn(),
      onPrompt: vi.fn(),
    } as ComponentProps<typeof OnboardingPage>);
  };
  let app: ReturnType<typeof create> | undefined;
  try {
    for (const expected of [false, true]) {
      if (expected) await saveOnboardingChoices(ws, { storage: true }, options);
      await act(async () => {
        app = create(createElement(Flow));
      });
      const label = expected ? "还没想好，我想直接说一段" : "学习";
      const start = app?.root.findAllByType("button").find((button) => button.children.includes(label));
      expect(start).toBeDefined();
      await act(async () => start?.props.onClick());
      await vi.waitFor(() =>
        expect(app?.root.findByProps({ id: "onboarding-original" }).props.value).toBe(
          expected ? "" : "我想理一理学习：",
        ),
      );
      expect(onboardingStatus(ws, options).choices?.storage).toBe(expected);
      expect(moveStorage).not.toHaveBeenCalled();
      expect(loadSettings).not.toHaveBeenCalled();
      await act(async () => app?.unmount());
      app = undefined;
    }
  } finally {
    if (app) await act(async () => app?.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32").each([
  ["选 Google Drive", "google-drive", "Library/CloudStorage/GoogleDrive-x/我的云端硬盘/kaitu-ai-memory", ""],
  ["选其他同步盘", "folder", "Dropbox/kaitu-ai-memory", ""],
  ["选文件夹时选到上一层", "folder", "Documents/kaitu-ai-memory", "Documents"],
  ["选文件夹时选到资料本身", "folder", "Dropbox/AI/我的记忆", "Dropbox/AI/我的记忆"],
] as const)("资料放哪%s，那里已有开图资料时直接打开它，不搬现在这份", async (_name, choice, folder, pick) => {
  const home = tmp();
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_STATE_HOME", join(home, "state"));
  const shared = join(home, folder);
  mkdirSync(shared, { recursive: true });
  writeFileSync(
    join(shared, "kaitu-backup.json"),
    '{ "format": "kaitu-workspace", "version": 1, "text": true, "records": true }\n',
  );
  const ws = await initWorkspace(join(home, "kaitu"));
  const local = ws.root;
  const moveStorage = vi.fn();
  const done = vi.fn();
  let app: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      app = create(
        createElement(OnboardingPage, {
          status: onboardingStatus(ws),
          step: STORAGE_STEP,
          setStep: vi.fn(),
          onStatus: vi.fn(),
          builtin: false,
          loadSettings: async () => ({ storage: driveStatus(ws), backup: {} }),
          moveStorage,
          pickStorageFolder: async () => join(home, pick),
          workspaceBackup: (operation: string, input?: Record<string, unknown>) =>
            workspaceBackupRequest(ws, operation, input ?? {}),
          chooseOnboarding: (input) => saveOnboardingChoices(ws, input),
          refresh: async () => {},
          openSource: vi.fn(),
          onComplete: done,
          onPrompt: vi.fn(),
        } as ComponentProps<typeof OnboardingPage>),
      );
    });
    const index = PROVIDERS.findIndex((item) => item.id === choice);
    await vi.waitFor(() =>
      expect(app?.root.findAllByProps({ type: "radio" })).toHaveLength(PROVIDERS.length),
    );
    await act(async () => app?.root.findAllByProps({ type: "radio" })[index]?.props.onChange());
    if (pick)
      await act(async () =>
        app?.root
          .findAllByType("button")
          .find((button) => button.children.includes("选择文件夹…"))
          ?.props.onClick(),
      );
    const submit = app?.root.findByProps({ type: "submit" });
    expect(submit?.children).toEqual(["打开这个文件夹"]);
    await act(async () => app?.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    await vi.waitFor(() => expect(done).toHaveBeenCalledWith("today", undefined));
    expect(ws.root).toBe(shared);
    expect(moveStorage).not.toHaveBeenCalled();
    expect(readdirSync(local)).toContain("me");
  } finally {
    if (app) await act(async () => app?.unmount());
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

test("资料放哪选磁盘根目录时照旧在下面建 kaitu-ai-memory", async () => {
  const ws = await freshWorkspace();
  let app: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      app = create(
        createElement(StorageChoice, {
          storage: driveStatus(ws),
          moveStorage: vi.fn(),
          workspaceBackup: (operation: string, input?: Record<string, unknown>) =>
            workspaceBackupRequest(ws, operation, input ?? {}),
          pickStorageFolder: async () => "/",
          onDone: vi.fn(),
          submitLabel: "下一步",
        }),
      );
    });
    await act(async () =>
      app?.root
        .findAllByType("button")
        .find((button) => button.children.includes("选择文件夹…"))
        ?.props.onClick(),
    );
    await vi.waitFor(() =>
      expect(app?.root.findByProps({ required: true }).props.value).toBe("/kaitu-ai-memory"),
    );
    expect(app?.root.findAllByProps({ role: "alert" })).toHaveLength(0);
    expect(app?.root.findByProps({ type: "submit" }).children).toEqual(["下一步"]);
  } finally {
    if (app) await act(async () => app?.unmount());
    rmSync(ws.root, { recursive: true, force: true });
  }
});

test("多个其他同步盘都有资料时，必须选定路径才能打开已有资料", async () => {
  const folders = [
    "/synthetic/Dropbox/kaitu-ai-memory",
    "/synthetic/OneDrive/kaitu-ai-memory",
    "/synthetic/Drive/kaitu-ai-memory",
  ];
  const workspaceBackup = vi.fn(async () => ({}));
  const moveStorage = vi.fn();
  let app!: ReturnType<typeof create>;
  try {
    await act(async () => {
      app = create(
        createElement(StorageChoice, {
          storage: {
            root: "/synthetic/local",
            existing: folders,
            suggested: { home: "/synthetic", drive: "/synthetic/Drive", icloud: null, nutstore: null },
          },
          workspaceBackup,
          moveStorage,
          pickStorageFolder: async () => null,
          onDone: vi.fn(),
          submitLabel: "迁移到这里",
        }),
      );
    });
    const folderChoice = PROVIDERS.findIndex((item) => item.id === "folder");
    await act(async () => app.root.findAllByProps({ type: "radio" })[folderChoice]?.props.onChange());
    expect(app.root.findByProps({ type: "submit" }).props.disabled).toBe(true);
    await act(async () => app.root.findByType("select").props.onChange({ target: { value: folders[2] } }));
    const driveChoice = PROVIDERS.findIndex((item) => item.id === "google-drive");
    expect(app.root.findAllByProps({ type: "radio" })[driveChoice]?.props.checked).toBe(true);
    await act(async () => app.root.findByType("select").props.onChange({ target: { value: folders[1] } }));
    await act(async () => app.root.findAllByProps({ type: "radio" })[driveChoice]?.props.onChange());
    expect(app.root.findByProps({ required: true }).props.value).toBe(folders[2]);
    await act(async () => app.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    expect(workspaceBackup).toHaveBeenCalledWith("activate", { root: folders[2] });
    expect(moveStorage).not.toHaveBeenCalled();
  } finally {
    if (app) await act(async () => app.unmount());
  }
});
