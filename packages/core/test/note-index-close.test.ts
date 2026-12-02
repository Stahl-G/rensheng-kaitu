import { type FSWatcher, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { openIndex } from "../src/chat-search.js";
import {
  disposeNoteIndex,
  pauseNoteIndex,
  prepareNoteIndex,
  resumeNoteIndex,
  searchLibraryNotes,
} from "../src/note-search.js";
import { Workspace } from "../src/workspace.js";
import { tmp } from "./helpers.js";

const control = vi.hoisted(() => ({
  remaining: 0,
  entered: () => {},
  release: undefined as Promise<void> | undefined,
  watchers: new Set<FSWatcher>(),
}));
vi.mock("node:timers/promises", async (original) => {
  const timers = await original<typeof import("node:timers/promises")>();
  return {
    ...timers,
    setImmediate: async () => {
      if (control.remaining && --control.remaining === 0) {
        control.entered();
        await control.release;
      }
      return timers.setImmediate();
    },
  };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    watch: (...args: Parameters<typeof fs.watch>) => {
      const watcher = fs.watch(...args);
      control.watchers.add(watcher);
      watcher.once("close", () => control.watchers.delete(watcher));
      return watcher;
    },
  };
});

for (const operation of ["pause", "dispose"] as const) {
  for (const yieldNumber of [1, 2]) {
    it(`${operation} drains an index build at yield ${yieldNumber} before moving its directories`, async ({
      onTestFinished,
      signal,
    }) => {
      const directory = mkdtempSync(join(tmpdir(), "kaitu-note-index-"));
      // Vitest runs these hooks in reverse order, even when the test body times out.
      onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
      const ws = new Workspace(join(directory, "workspace"));
      const databases = new Set<DatabaseSync>();
      const exec = DatabaseSync.prototype.exec;
      const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
        this: DatabaseSync,
        sql,
      ) {
        databases.add(this);
        return exec.call(this, sql);
      });
      let release!: () => void;
      control.release = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        control.entered = resolve;
      });
      control.remaining = yieldNumber;
      const outcome = (promise: Promise<unknown>) =>
        promise.then(
          (value) => ({ value, error: undefined }),
          (error: unknown) => ({ value: undefined, error }),
        );
      const queries: ReturnType<typeof outcome>[] = [];
      let warming: ReturnType<typeof outcome> | undefined;

      onTestFinished(async () => {
        control.remaining = 0;
        release();
        try {
          await disposeNoteIndex(ws);
        } finally {
          await Promise.all([...queries, warming]);
          spy.mockRestore();
        }
      });

      ws.writeText("decisions/synthetic/STATUS.md", "---\ntitle: 合成决定\n---\n合成生命周期正文");
      // A cold query (yield 2) or entering the Library before typing (yield 1) can own the build.
      if (yieldNumber === 1) warming = outcome(prepareNoteIndex(ws));
      const first = outcome(searchLibraryNotes(ws, "生命周期"));
      queries.push(first);
      // If setup or search fails before the barrier, report it instead of waiting for the test timeout.
      await Promise.race([
        entered,
        first.then(({ error }) => {
          throw (
            error ??
            new Error(`Search finished before the index barrier (${operation}, yield ${yieldNumber})`)
          );
        }),
      ]);
      signal.throwIfAborted();
      expect([...databases].some((db) => db.isOpen)).toBe(yieldNumber === 2);
      const stopping = operation === "pause" ? pauseNoteIndex(ws) : disposeNoteIndex(ws);
      let stopped = false;
      const settled = Promise.resolve(stopping).then(() => {
        stopped = true;
      });
      queries.push(outcome(searchLibraryNotes(ws, "生命周期")));
      await Promise.resolve();
      expect(stopped).toBe(false);
      release();
      await settled;
      signal.throwIfAborted();
      expect([...databases].every((db) => !db.isOpen)).toBe(true);
      expect(control.watchers.size).toBe(0);
      // Real Windows rename/delete operations, with no timer or retry after the lifecycle API.
      const index = ws.resolve(".kaitu/index.sqlite", { internal: true });
      renameSync(index, `${index}.moved`);
      rmSync(`${index}.moved`);
      renameSync(ws.root, `${ws.root}-moved`);
      renameSync(`${ws.root}-moved`, ws.root);
      if (operation === "pause") {
        resumeNoteIndex(ws);
        if (warming) expect((await warming).error).toBeUndefined();
        for (const query of queries) expect((await query).value).toHaveLength(1);
        signal.throwIfAborted();
        // The fallback for an externally changed root must reset, not terminally dispose.
        renameSync(ws.root, `${ws.root}-moved`);
        ws.root = `${ws.root}-moved`;
        expect(await searchLibraryNotes(ws, "生命周期")).toHaveLength(1);
      } else {
        if (warming) expect((await warming).error).toMatchObject({ code: "NOTE_SEARCH_UNAVAILABLE" });
        expect(disposeNoteIndex(ws)).toBe(stopping);
        resumeNoteIndex(ws);
        for (const query of queries)
          expect((await query).error).toMatchObject({ code: "NOTE_SEARCH_UNAVAILABLE" });
        await expect(searchLibraryNotes(ws, "生命周期")).rejects.toMatchObject({
          code: "NOTE_SEARCH_UNAVAILABLE",
        });
        expect(control.watchers.size).toBe(0);
      }
    });
  }
}

it("failed SQLite initialization closes the real database and preserves the initialization error", async () => {
  const ws = new Workspace(tmp());
  const failure = new Error("synthetic schema failure");
  const failures: { phase: string; error: unknown }[] = [];
  let database: DatabaseSync | undefined;
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync) {
    database = this;
    throw failure;
  });
  try {
    let caught: unknown;
    try {
      openIndex(ws);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(database?.isOpen).toBe(false);
    const index = ws.resolve(".kaitu/index.sqlite", { internal: true });
    renameSync(index, `${index}.moved`);
    rmSync(`${index}.moved`);
  } catch (error) {
    failures.push({ phase: "body", error });
  } finally {
    spy.mockRestore();
    try {
      if (database?.isOpen) database.close();
    } catch (error) {
      failures.push({ phase: "close", error });
    }
    try {
      rmSync(ws.root, { recursive: true, force: true });
    } catch (error) {
      failures.push({ phase: "delete", error });
    }
  }
  if (failures.length > 1)
    throw new AggregateError(
      failures.map(({ error }) => error),
      `Index initialization: ${failures.map(({ phase }) => phase).join(", ")} failed`,
    );
  if (failures.length) throw failures[0]?.error;
});
