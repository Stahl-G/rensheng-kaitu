import fs, { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Workspace,
  addTask,
  createProject,
  history,
  historyDirectory,
  initWorkspace,
  isTracked,
  listTasks,
  readOnboardingMatter,
  readRecords,
  saveOnboardingMatter,
  setProject,
  snapshotNow,
  workspaceBackupStatus,
} from "@kaitu/core";
import { type TestContext, expect, it, vi } from "vitest";
import { fetchCalendar } from "../../core/src/calendar-fetch.js";
import type { AskService } from "../src/ui/ask.js";
import { startUi } from "../src/ui/server.js";

vi.mock("../../core/src/calendar-fetch.js", () => ({ fetchCalendar: vi.fn() }));
const git = createRequire(new URL("../../core/package.json", import.meta.url))("isomorphic-git");
vi.mock("@kaitu/core", async (original) => {
  const core = await original<typeof import("@kaitu/core")>();
  return { ...core, snapshotNow: vi.fn(core.snapshotNow) };
});
// Vitest does not unwind a suspended test on timeout. Keep its cleanup and
// gates with that test, not in arrays that the following test can inherit.
function lifetime({ signal, onTestFinished }: TestContext) {
  const cleanup: (() => Promise<unknown>)[] = [];
  const beforeClose: (() => void)[] = [];
  onTestFinished(async () => {
    const errors: unknown[] = [];
    for (const release of beforeClose.reverse()) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    }
    vi.restoreAllMocks();
    vi.resetAllMocks();
    for (const close of cleanup.reverse()) {
      try {
        await close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "UI cleanup failed");
  });
  // Join startup even if it finishes after the test deadline. Its resources
  // must close before the synthetic workspace is removed; its body must stop.
  async function acquire<T>(pending: Promise<T>, close?: (resource: T) => Promise<unknown>) {
    cleanup.push(() =>
      pending.then(
        (resource) => close?.(resource),
        () => undefined,
      ),
    );
    const resource = await pending;
    signal.throwIfAborted();
    return resource;
  }
  function open(...args: Parameters<typeof startUi>) {
    signal.throwIfAborted();
    return acquire(startUi(...args), (ui) => ui.close());
  }
  async function wait(pending: Promise<void>) {
    signal.throwIfAborted();
    const cancelled = gate<void>();
    const abort = () => cancelled.resolve();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await Promise.race([pending, cancelled.promise]);
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  return { signal, cleanup, beforeClose, acquire, open, wait };
}

it("同时保存的原文都进入真实版本，搬往同步目录期间的写入排在搬迁后", async (context) => {
  const scope = lifetime(context);
  const root = mkdtempSync(join(tmpdir(), "kaitu-ui-snapshot-move-"));
  scope.cleanup.push(async () => rmSync(root, { recursive: true, force: true }));
  const ws = await scope.acquire(initWorkspace(join(root, "source")));
  const snapshots: Promise<string | null>[] = [];
  let snapshotStarted = gate<void>();
  const original = await vi.importActual<typeof import("@kaitu/core")>("@kaitu/core");
  scope.signal.throwIfAborted();
  vi.mocked(snapshotNow).mockImplementation((...args) => {
    const result = original.snapshotNow(...args);
    if (args[0] === ws) {
      snapshots.push(result);
      snapshotStarted.resolve();
    }
    return result;
  });
  const entered = gate<void>();
  const resume = gate<void>();
  scope.beforeClose.push(resume.resolve);
  const ui = await scope.open(ws, {
    port: 0,
    open: false,
    versionDelayMs: 20,
    snapshotDelayMs: 20,
    onWorkspaceChanging: async () => {
      entered.resolve();
      await resume.promise;
    },
  });
  const post = (method: string, args: unknown[]) => {
    scope.signal.throwIfAborted();
    return fetch(`${ui.url}/api/product/${method}`, {
      method: "POST",
      headers: { "X-Kaitu": "1", Origin: ui.url },
      body: JSON.stringify(args),
    });
  };
  const originals = new Map<string, string>();
  const captures = await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      const response = await post("capture", [`合成并发原文 ${i}`]);
      expect(response.status).toBe(200);
      const { path } = (await response.json()) as { path: string };
      const originalText = ws.readText(path);
      expect(originalText).toContain(`合成并发原文 ${i}`);
      originals.set(path, originalText);
      return path;
    }),
  );
  // Observe the scheduled commit itself; never flush or request an extra snapshot.
  let version: string | undefined;
  for (let index = 0; !version; index++) {
    if (index === snapshots.length) {
      snapshotStarted = gate<void>();
      await scope.wait(snapshotStarted.promise);
    }
    const oid = await snapshots[index];
    if (!oid) continue;
    const files: string[] = await git.listFiles({
      fs,
      dir: ws.root,
      gitdir: historyDirectory(ws),
      ref: oid,
    });
    if (!captures.every((file) => files.includes(file))) continue;
    for (const file of captures) {
      const { blob } = await git.readBlob({
        fs,
        dir: ws.root,
        gitdir: historyDirectory(ws),
        oid,
        filepath: file,
      });
      expect(Buffer.from(blob).toString(), `${oid}:${file}`).toBe(originals.get(file));
    }
    version = oid;
  }
  expect(originals.size).toBe(12);
  const target = join(root, "sync");
  const moving = post("moveStorage", [target, true, "nutstore"]);
  await scope.wait(entered.promise);
  let saved = false;
  const saving = post("capture", ["合成搬迁期间原文"]).then((response) => {
    saved = true;
    return response;
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(saved).toBe(false);
  } finally {
    resume.resolve();
  }
  const moved = await moving;
  expect(moved.status, moved.status === 200 ? undefined : await moved.text()).toBe(200);
  expect(ws.root).toBe(target);
  const response = await saving;
  expect(response.status).toBe(200);
  const { path } = (await response.json()) as { path: string };
  expect(ws.readText(path)).toContain("合成搬迁期间原文");
  const returning = await post("moveStorage", [join(root, "back"), false, "local"]);
  const returningBody = await returning.json();
  expect(returning.status, JSON.stringify(returningBody)).toBe(200);
  for (const file of [...captures, path]) {
    expect(ws.exists(file)).toBe(true);
    expect(await isTracked(ws, file)).toBe(true);
  }
});
function gate<T>() {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve: (value: T) => resolve(value),
  };
}
async function setup(
  scope: ReturnType<typeof lifetime>,
  ask?: AskService,
  prepare?: (ws: Workspace) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "kaitu-ui-order-"));
  scope.cleanup.push(async () => rmSync(root, { recursive: true, force: true }));
  const { ws, task, other, before } = await scope.acquire(
    (async () => {
      const ws = await initWorkspace(root);
      const task = await addTask(ws, { title: "合成任务" });
      const other = await addTask(ws, { title: "合成待取消" });
      scope.signal.throwIfAborted();
      await prepare?.(ws);
      const before = (await history(ws))[0]?.oid;
      return { ws, task, other, before };
    })(),
  );
  const ui = await scope.open(ws, { port: 0, open: false, ask, versionDelayMs: 20, snapshotDelayMs: 20 });
  const post = (path: string, data: unknown) => {
    scope.signal.throwIfAborted();
    return fetch(`${ui.url}/api/${path}`, {
      method: "POST",
      headers: { "X-Kaitu": "1", Origin: ui.url },
      body: JSON.stringify(data),
    });
  };
  return { ws, task, other, before, post };
}

it("恢复旧版时保留尚未存版的文件内容", async (context) => {
  const scope = lifetime(context);
  const { ws, before, task, post } = await setup(scope);
  const saved = ws.readText(task.file);
  const edited = saved.replace("合成任务", "合成的待存修改");
  expect(edited).not.toBe(saved);
  ws.writeText(task.file, edited);
  const response = await post("product/restoreVersion", [before]);
  expect(response.status).toBe(200);
  expect(ws.readText(task.file)).toBe(saved);
  const versions = await history(ws);
  const boundary = versions.findIndex((version) => version.oid === before);
  expect(boundary).toBeGreaterThan(0);
  const protectedContents = await Promise.all(
    versions.slice(0, boundary).map(async ({ oid }) => {
      const { blob } = await git.readBlob({
        fs,
        dir: ws.root,
        gitdir: historyDirectory(ws),
        oid,
        filepath: task.file,
      });
      return Buffer.from(blob).toString();
    }),
  );
  expect(protectedContents).toContain(edited);
});

it("日历网络未返回时任务可完成和存版本，恢复后不应用旧拉取", async (context) => {
  const scope = lifetime(context);
  const { signal } = scope;
  const fetched = gate<Buffer>();
  const started = gate<void>();
  vi.mocked(fetchCalendar).mockImplementation(() => {
    started.resolve();
    return fetched.promise;
  });
  // Inside the importer's window, so "not applied" is a real check rather than an out-of-range skip.
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10).replaceAll("-", "");
  const release = () =>
    fetched.resolve(
      Buffer.from(
        `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:old-fetch\r\nDTSTART:${day}T120000Z\r\nDTEND:${day}T130000Z\r\nSUMMARY:Synthetic\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`,
      ),
    );
  scope.beforeClose.push(release);
  const snapshots: Promise<string | null>[] = [];
  let snapshotStarted = gate<void>();
  const original = await vi.importActual<typeof import("@kaitu/core")>("@kaitu/core");
  // Observe original background promises before startUi can begin saving.
  const { ws, task, before, post } = await setup(scope, undefined, async (workspace) => {
    vi.mocked(snapshotNow).mockImplementation((...args) => {
      const result = original.snapshotNow(...args);
      if (args[0] === workspace) {
        snapshots.push(result);
        snapshotStarted.resolve();
      }
      return result;
    });
  });
  signal.throwIfAborted();
  const calendar = post("product/addCalendarSubscription", ["https://calendar.example/test.ics", "测试"]);
  try {
    await scope.wait(started.promise);
    // 不释放网络 gate：旧的全局队列在这里无法完成。
    const done = await post("tasks/done", { id: task.record.id });
    signal.throwIfAborted();
    expect(done.status).toBe(200);
    expect(listTasks(ws, { status: "all" }).find((row) => row.id === task.record.id)?.status).toBe("done");
    const completed = ws.readText(task.file);
    // A no-op can follow a commit already containing this write. Check its immutable tree.
    let saved: string | undefined;
    for (let index = 0; !saved; index++) {
      signal.throwIfAborted();
      if (index === snapshots.length) {
        snapshotStarted = gate<void>();
        await scope.wait(snapshotStarted.promise);
      }
      let oid = await snapshots[index];
      signal.throwIfAborted();
      if (!oid) {
        oid = await git.resolveRef({ fs, dir: ws.root, gitdir: historyDirectory(ws), ref: "HEAD" });
        signal.throwIfAborted();
      }
      if (typeof oid !== "string" || !oid) throw new Error("No immutable commit for the task snapshot");
      const { blob } = await git.readBlob({
        fs,
        dir: ws.root,
        gitdir: historyDirectory(ws),
        oid,
        filepath: task.file,
      });
      signal.throwIfAborted();
      if (Buffer.from(blob).toString() === completed) saved = oid;
    }
    signal.throwIfAborted();
    expect(saved).not.toBe(before);
    expect((await post("restore", { version: before })).status).toBe(200);
  } finally {
    release();
  }
  expect((await calendar).status).toBe(409);
  expect(readRecords(ws, "event")).toHaveLength(0);
  expect(listTasks(ws, { status: "all" }).find((row) => row.id === task.record.id)?.status).toBe("open");
});

it("恢复期间的旧接口和产品接口写入排在恢复后，不被覆盖", async (context) => {
  const scope = lifetime(context);
  const entered = gate<void>();
  const resume = gate<void>();
  const ask = {
    prepareRelocation: async () => {
      entered.resolve();
      await resume.promise;
    },
    relocate: () => {},
    close: async () => {},
  } as unknown as AskService;
  scope.beforeClose.push(resume.resolve);
  const { ws, task, other, before, post } = await setup(scope, ask);
  const restoring = post("product/restoreVersion", [before]);
  await scope.wait(entered.promise);
  let writesDone = false;
  const writes = Promise.all([
    post("tasks/done", { id: task.record.id }),
    post("product/cancelTask", [other.record.id]),
  ]).then((results) => {
    writesDone = true;
    return results;
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(writesDone).toBe(false);
  } finally {
    resume.resolve();
  }
  expect((await restoring).status).toBe(200);
  expect((await writes).map((response) => response.status)).toEqual([200, 200]);
  expect(listTasks(ws, { status: "all" }).map(({ id, status }) => ({ id, status }))).toEqual(
    expect.arrayContaining([
      { id: task.record.id, status: "done" },
      { id: other.record.id, status: "cancelled" },
    ]),
  );
});

it.for(["projectBindGithub", "projectSync", "workspaceBackup"])(
  "%s 网络等待不挡任务，恢复丢弃迟到成功/失败，重试可读回",
  async (method, context) => {
    const scope = lifetime(context);
    let slug = "";
    const { ws, task, before, post } = await setup(scope, undefined, async (ws) => {
      ({ slug } = await createProject(ws, { title: "合成项目", kind: "personal" }));
      if (method === "projectSync") await setProject(ws, slug, { github: { repo: "Owner/demo" } });
    });
    const args =
      method === "workspaceBackup"
        ? ["connect", { repo: "Owner/demo", text: true, records: false }]
        : method === "projectSync"
          ? [slug]
          : [slug, "Owner/demo"];
    const originalFetch = globalThis.fetch;
    let waiting = gate<void>();
    scope.beforeClose.push(() => waiting.resolve());
    let started = gate<void>();
    let fail = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith("https://api.github.com/")) return originalFetch(input, init);
      started.resolve();
      await waiting.promise;
      if (fail) throw new Error("synthetic network failure");
      if (url.includes("/pulls?") || url.includes("/commits?")) return Response.json([]);
      if (url.includes("/actions/runs?")) return Response.json({ total_count: 0, workflow_runs: [] });
      if (url.endsWith("/releases/latest")) return new Response(null, { status: 404 });
      return Response.json({
        full_name: "Owner/demo",
        private: false,
        default_branch: "main",
        stargazers_count: 1,
        forks_count: 0,
        open_issues_count: 0,
        archived: false,
        pushed_at: null,
      });
    });
    for (fail of [false, true]) {
      waiting = gate<void>();
      started = gate<void>();
      const pending = post(`product/${method}`, args);
      try {
        await scope.wait(started.promise);
        expect((await post("tasks/done", { id: task.record.id })).status).toBe(200);
        expect((await post("restore", { version: before })).status).toBe(200);
      } finally {
        waiting.resolve();
      }
      expect((await pending).status).not.toBe(200);
      expect(ws.exists(".kaitu/github-state.json")).toBe(false);
      expect(workspaceBackupStatus(ws).connection).toBeNull();
      expect(readRecords(ws, "github_snapshot")).toHaveLength(0);
    }
    fail = false;
    expect((await post(`product/${method}`, args)).status).toBe(200);
    if (method === "workspaceBackup") expect(workspaceBackupStatus(ws).connection?.repo).toBe("Owner/demo");
    else expect(readRecords(ws, "github_snapshot")[0]?.repo).toBe("Owner/demo");
  },
);

it("AI整理等待不挡任务，恢复后旧草稿不落盘，重试草稿可读回", async (context) => {
  const scope = lifetime(context);
  let source = "";
  const waiting = gate<void>();
  scope.beforeClose.push(waiting.resolve);
  const started = gate<void>();
  let listener: (event: { type: string; data: Record<string, unknown> }) => void = () => {};
  const answer = { goal: "合成目标", current: "准备中", next: "完成合成第一步" };
  const close = vi.fn(async () => {});
  const settings = vi.fn(async () => ({ configured: true, fullOnly: false }));
  const service = {
    settings,
    create: async () => ({ id: "synthetic" }),
    subscribe: (_: string, callback: typeof listener) => {
      listener = callback;
      return () => {};
    },
    events: () => [
      {
        type: "assistant/message",
        data: { message: { content: [{ type: "text", text: JSON.stringify(answer) }] } },
      },
    ],
    send: async () => {
      started.resolve();
      await waiting.promise;
      listener({ type: "session.status", data: { status: "idle" } });
    },
    close,
  };
  const background = vi.fn(() => service);
  const ask = {
    settings,
    background,
    prepareRelocation: async () => {},
    relocate: () => {},
    close: async () => {},
  } as unknown as AskService;
  const { ws, task, before, post } = await setup(scope, ask, async (ws) => {
    source = (await saveOnboardingMatter(ws, "合成原文")).source;
  });
  const pending = post("product/onboardingMatterOrganize", [source]);
  try {
    await scope.wait(started.promise);
    expect((await post("tasks/done", { id: task.record.id })).status).toBe(200);
    expect((await post("restore", { version: before })).status).toBe(200);
  } finally {
    waiting.resolve();
  }
  expect((await pending).status).toBe(409);
  expect(readOnboardingMatter(ws, source).draft).toBeNull();
  const organized = await post("product/onboardingMatterOrganize", [source]);
  expect(organized.status, organized.status === 200 ? undefined : await organized.text()).toBe(200);
  expect(readOnboardingMatter(ws, source).draft).toMatchObject(answer);
  expect(background).toHaveBeenCalledTimes(2);
  expect(background).toHaveBeenNthCalledWith(1, undefined, { textOnly: true });
  expect(background).toHaveBeenNthCalledWith(2, undefined, { textOnly: true });
  expect(close).toHaveBeenCalledTimes(2);
});
