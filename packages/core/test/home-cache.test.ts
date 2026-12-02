import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import { history, historyDirectory } from "../src/history.js";
import { type HomeState, createHomeCache } from "../src/home-cache.js";
import { readHomeSources } from "../src/home.js";
import { phoneSnapshotsCurrent, startPhoneSnapshots, writePhoneSnapshots } from "../src/phone-snapshots.js";
import {
  projectionDirectory,
  projectionManifest,
  projectionUnchanged,
  readProjection,
  writeProjection,
} from "../src/projection-cache.js";
import { addRecord } from "../src/records.js";
import * as backup from "../src/workspace-backup.js";
import { Workspace } from "../src/workspace.js";
import { clonedWorkspace, freshWorkspace } from "./helpers.js";

it("standalone full overview reads the actual notes, and retiring a root rejects an in-flight reply", async () => {
  const ws = await clonedWorkspace("UTC");
  const other = await clonedWorkspace("UTC");
  const cache = createHomeCache(ws, () => {});
  try {
    await expect.poll(() => cache.read().data?.today, { timeout: 15000 }).toBeTruthy();
    const file = "inbox/notes/2026-10-12/synthetic.md";
    ws.writeText(file, "Synthetic note before relocation");
    const before = JSON.parse(await cache.readFullOverview());
    expect(before.root).toBe(ws.root);
    expect(
      before.notes.some((n: { text: string }) => n.text.includes("Synthetic note before relocation")),
    ).toBe(true);
    const interrupted = expect(cache.readFullOverview()).rejects.toMatchObject({ code: "CONFLICT" });
    await cache.pause();
    await interrupted;
    ws.root = other.root;
    cache.resume();
    const after = JSON.parse(await cache.readFullOverview());
    expect(after.root).toBe(other.root);
    expect(
      after.notes.some((n: { text: string }) => n.text.includes("Synthetic note before relocation")),
    ).toBe(false);
  } finally {
    await cache.close();
  }
});

it("invalidates home data when external bad rows appear in custom health file records", async () => {
  const ws = await clonedWorkspace("UTC");
  try {
    const definition = ws.readJson<{
      records: Record<string, { path: string; schema: string }>;
    }>("health/module.json");
    definition.records.synthetic_metric = {
      path: "files/measurements/{YYYY-MM}.jsonl",
      schema: "schemas/metric.schema.json",
    };
    ws.writeJson("health/module.json", definition);
    const { file } = addRecord(ws, "synthetic_metric", {
      ts: "2026-11-01T00:00:00Z",
      kind: "weight",
      value: 70,
      unit: "kg",
      source: "synthetic scale",
    });
    const now = new Date("2026-11-01T12:00:00Z");
    expect((await readHomeSources(ws, now)).overview.warnings).toEqual([]);
    const input = { root: ws.root, state: ws.resolve(".kaitu", { internal: true }) };
    const manifest = projectionManifest(input);
    expect(projectionUnchanged(input, manifest)).toBe(true);
    const path = ws.resolve(file);
    const original = readFileSync(path, "utf8");
    appendFileSync(path, "{broken\n");
    expect(projectionUnchanged(input, manifest)).toBe(false);
    expect((await readHomeSources(ws, now)).overview.warnings).toContainEqual(
      expect.objectContaining({ code: "invalid_record", location: `${file}:2` }),
    );
    expect(readFileSync(path, "utf8")).toBe(`${original}{broken\n`);
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("publishes background data, retains it during refresh, and discards obsolete loads", async ({
  onTestFailed,
}) => {
  const steps = ["create initial workspace"];
  onTestFailed(() => console.error("Test steps in order:", steps));
  const ws = await freshWorkspace();
  let notifications = 0;
  let cache = createHomeCache(ws, () => notifications++);
  const originalRoot = ws.root;
  const directory = projectionDirectory({
    root: ws.root,
    state: dirname(ws.resolve(".kaitu/cache", { internal: true })),
  });
  let other: Awaited<ReturnType<typeof freshWorkspace>> | undefined;
  try {
    expect(cache.read()).toMatchObject({ data: null, loading: true });
    steps.push("publish initial home");
    await expect.poll(() => cache.read().loading, { message: steps.at(-1), timeout: 15000 }).toBe(false);
    expect(cache.read().error).toBeNull();
    const original = cache.read().data;
    ws.writeJson("me/goals.json", [{ id: "a", title: "first", status: "active" }]);
    cache.invalidate();
    expect(cache.read().data).toBe(original);
    ws.writeJson("me/goals.json", [{ id: "b", title: "latest", status: "active" }]);
    cache.invalidate();
    steps.push("publish latest goal after consecutive invalidations");
    await expect
      .poll(() => cache.read().data?.threads[0]?.title, { message: steps.at(-1), timeout: 15000 })
      .toBe("latest");
    expect(cache.read().loading).toBe(false);
    expect(JSON.parse(cache.readSerialized())).toEqual(cache.read());
    expect(notifications).toBeGreaterThanOrEqual(2);
    steps.push("close initial home worker");
    await cache.close();
    const count = notifications;
    cache.invalidate();
    expect(notifications).toBe(count);
    if (!directory) throw new Error("Projection cache missing");
    expect(directory?.startsWith(ws.root)).toBe(false);
    const stateRoot = process.env.KAITU_LOCAL_STATE_DIR;
    const alias = join(dirname(ws.root), "cache-alias");
    symlinkSync(ws.root, alias, "junction");
    try {
      process.env.KAITU_LOCAL_STATE_DIR = alias;
      expect(projectionDirectory({ root: ws.root, state: join(ws.root, ".kaitu") })).toBeUndefined();
    } finally {
      process.env.KAITU_LOCAL_STATE_DIR = stateRoot;
      rmSync(alias);
    }
    cache = createHomeCache(ws, () => notifications++);
    expect(cache.read()).toMatchObject({ loading: false, error: null });
    expect(cache.read().data?.threads[0]?.title).toBe("latest");

    const task = addRecord(ws, "task", { title: "Original candidate" });
    const path = ws.resolve(task.file);
    const changed = readFileSync(path, "utf8").replace("Original candidate", "External change");
    writeFileSync(path, changed);
    steps.push("observe external task edit");
    await expect
      .poll(() => cache.read().data?.pending[0]?.title, { message: steps.at(-1), timeout: 15000 })
      .toBe("External change");
    writeFileSync(path, `${changed.trimEnd()}\n{broken\n`);
    steps.push("publish warning for malformed row");
    await expect
      .poll(() => cache.read().presentation?.warnings, { message: steps.at(-1), timeout: 15000 })
      .toContainEqual(expect.objectContaining({ code: "invalid_record", location: `${task.file}:2` }));
    expect(cache.read().data?.pending[0]?.title).toBe("External change");
    if (process.platform !== "win32") {
      try {
        chmodSync(path, 0);
        steps.push("publish read error after chmod");
        await expect
          .poll(() => cache.read().error, { message: steps.at(-1), timeout: 15000 })
          .toBe("首页读取失败");
        expect(cache.read().data).toBeNull();
      } finally {
        chmodSync(path, 0o600);
      }
    }
    writeFileSync(path, changed);
    steps.push("clear warning after file repair");
    await expect
      .poll(() => cache.read().presentation?.warnings, { message: steps.at(-1), timeout: 15000 })
      .toEqual([]);
    steps.push("close repaired home worker");
    await cache.close();
    rmSync(directory, { recursive: true, force: true });
    cache = createHomeCache(ws, () => notifications++);
    expect(cache.read()).toMatchObject({ loading: true, data: null });
    expect(JSON.parse(cache.readSerialized())).toEqual(cache.read());
    steps.push("rebuild deleted projection");
    await expect
      .poll(() => cache.read().data?.pending[0]?.title, { message: steps.at(-1), timeout: 15000 })
      .toBe("External change");
    steps.push("close rebuilt home worker");
    await cache.close();
    steps.push("read version history");
    const head = (await history(ws))[0]?.oid;
    if (!head) throw new Error("Expected history");
    const commit = join(historyDirectory(ws), "objects", head.slice(0, 2), head.slice(2));
    const savedCommit = readFileSync(commit);
    const unrelated = join(dirname(commit), "unused-history-blob");
    try {
      writeFileSync(unrelated, "not referenced by the version list");
      cache = createHomeCache(ws, () => notifications++);
      expect(cache.read()).toMatchObject({ loading: false, error: null });
      expect(cache.read().data?.pending[0]?.title).toBe("External change");
      steps.push("close home with unrelated history blob");
      await cache.close();
    } finally {
      rmSync(unrelated, { force: true });
    }
    try {
      writeFileSync(commit, "corrupt commit object");
      cache = createHomeCache(ws, () => notifications++);
      expect(cache.read().loading).toBe(true);
      steps.push("publish corrupted commit error");
      await expect
        .poll(() => cache.read().error, { message: steps.at(-1), timeout: 15000 })
        .toBe("首页读取失败");
      expect(cache.read().data).toBeNull();
    } finally {
      writeFileSync(commit, savedCommit);
    }
    steps.push("observe restored commit");
    await expect
      .poll(() => cache.read().data?.pending[0]?.title, { message: steps.at(-1), timeout: 15000 })
      .toBe("External change");
    steps.push("create replacement workspace");
    other = await freshWorkspace();
    ws.root = other.root;
    expect(cache.read()).toMatchObject({ loading: true, data: null });
    steps.push("publish replacement workspace");
    await expect
      .poll(() => cache.read().data?.threads, { message: steps.at(-1), timeout: 15000 })
      .toEqual([]);
  } finally {
    steps.push("close final home worker");
    await cache.close();
    rmSync(originalRoot, { recursive: true, force: true });
    if (other) rmSync(other.root, { recursive: true, force: true });
  }
});

it("rebuilds the previous projection format and then reuses the current home cache", async () => {
  const ws = await freshWorkspace();
  addRecord(ws, "metric", { kind: "weight", value: 71, unit: "kg", source: "synthetic scale" });
  const input = {
    root: ws.root,
    state: dirname(ws.resolve(".kaitu/cache", { internal: true })),
  };
  let cache = createHomeCache(ws, () => {});
  try {
    await expect.poll(() => cache.read().loading, { timeout: 15000 }).toBe(false);
    const previous = readProjection<Pick<HomeState, "data" | "presentation">>(input, "home");
    if (!previous?.value.data) throw new Error("Expected saved home projection");
    await cache.close();
    writeProjection(input, "home", {
      ...previous,
      value: {
        ...previous.value,
        data: {
          ...previous.value.data,
          traces: Array.from({ length: 3 }, (_, i) => ({
            key: `version:legacy-${i}`,
            kind: "version" as const,
            date: previous.day,
            label: "Synthetic legacy system save",
            value: null,
            unit: null,
            estimated: false,
            sourceFiles: [],
          })),
        },
      },
    });
    expect(readProjection(input, "home")).toBeDefined();
    const directory = projectionDirectory(input);
    if (!directory) throw new Error("Expected local projection directory");
    const file = join(directory, "home.json");
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    const content = JSON.stringify({ ...JSON.parse(envelope.content), version: 4 });
    writeFileSync(
      file,
      JSON.stringify({ checksum: createHash("sha256").update(content).digest("hex"), content }),
    );
    expect(readProjection(input, "home")).toBeUndefined();
    cache = createHomeCache(ws, () => {});
    expect(cache.read()).toMatchObject({ data: null, loading: true });
    await expect.poll(() => cache.read().loading, { timeout: 15000 }).toBe(false);
    expect(cache.read().data?.traces).toEqual([
      expect.objectContaining({ kind: "metric", value: 71, unit: "kg" }),
    ]);
    await cache.close();
    cache = createHomeCache(ws, () => {});
    expect(cache.read()).toMatchObject({ loading: false, error: null });
    expect(cache.read().data?.traces).toEqual([
      expect.objectContaining({ kind: "metric", value: 71, unit: "kg" }),
    ]);
  } finally {
    await cache.close();
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("retains the worker between updates and waits for its termination on close", async () => {
  const ws = await freshWorkspace();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const terminate = Worker.prototype.terminate;
  const stopping = vi.spyOn(Worker.prototype, "terminate").mockImplementation(function (this: Worker) {
    return gate.then(() => terminate.call(this));
  });
  const cache = createHomeCache(ws, () => {});
  try {
    await expect.poll(() => cache.read().loading, { timeout: 15000 }).toBe(false);
    expect(stopping).not.toHaveBeenCalled();
    let closed = false;
    const close = Promise.resolve(cache.close()).then(() => {
      closed = true;
    });
    expect(stopping).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(closed).toBe(false);
    release();
    await close;
    expect(closed).toBe(true);
  } finally {
    release();
    await cache.close();
    stopping.mockRestore();
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("reopens published home and phone without redundant work, then observes external edits", async () => {
  const ws = await freshWorkspace();
  const task = addRecord(ws, "task", { title: "Before external edit" });
  await writePhoneSnapshots(ws, new Date(), { force: true });
  let cache = createHomeCache(ws, () => {});
  let stopPhone = async () => {};
  const errors: unknown[] = [];
  const status = vi.spyOn(backup, "workspaceBackupEnabled").mockReturnValue(true);
  const requests = vi.spyOn(Worker.prototype, "postMessage");
  try {
    await expect.poll(() => cache.read().loading, { timeout: 15000 }).toBe(false);
    await cache.close();
    requests.mockClear();
    const reopened = new Workspace(ws.root, { maintain: false });
    cache = createHomeCache(reopened, () => {}, { shareStartupChecks: true });
    expect(cache.read()).toMatchObject({ loading: false, error: null });
    expect(cache.read().data?.pending[0]?.title).toBe("Before external edit");
    stopPhone = startPhoneSnapshots(reopened, (error) => errors.push(error), undefined, cache.startupChecks);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(requests).not.toHaveBeenCalled();
    const path = ws.resolve(task.file);
    writeFileSync(path, readFileSync(path, "utf8").replace("Before external edit", "After external edit"));
    expect(phoneSnapshotsCurrent(reopened, new Date(), undefined, cache.startupChecks)).toBe(false);
    await expect
      .poll(
        () =>
          reopened.readJson<{ mobile: { tasks: { title: string }[] } }>("phone/today.json").mobile.tasks[0]
            ?.title,
        { timeout: 15000 },
      )
      .toBe("After external edit");
    expect(errors).toEqual([]);
    expect(requests).toHaveBeenCalled();
  } finally {
    await stopPhone();
    await cache.close();
    requests.mockRestore();
    status.mockRestore();
    rmSync(ws.root, { recursive: true, force: true });
  }
});
