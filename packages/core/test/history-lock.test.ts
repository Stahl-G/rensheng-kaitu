import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HISTORY_LOCK_TIMEOUT_MS, withHistoryLock } from "../src/history-lock.js";
import { historyDirectory, historyNeedsRetry, isTracked, localStateRoot, snapshotNow } from "../src/index.js";
import { clonedWorkspace } from "./helpers.js";

it("版本库一直被占着时，写入照常返回，放开后补存版本", async () => {
  const ws = await clonedWorkspace();
  let entered!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const holder = withHistoryLock(historyDirectory(ws), ws.root, () => {
    entered();
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  await ready;
  const file = "me/synthetic-busy.md";
  ws.writeText(file, "合成写入\n");
  const started = performance.now();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await snapshotNow(ws, "合成写入", undefined, { writtenFiles: [file] })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("版本稍后"));
  } finally {
    warn.mockRestore();
    release();
    await holder;
  }
  expect(performance.now() - started).toBeGreaterThanOrEqual(HISTORY_LOCK_TIMEOUT_MS - 50);
  expect(ws.readText(file)).toBe("合成写入\n");
  expect(historyNeedsRetry(ws)).toBe(true);
  expect(await isTracked(ws, file)).toBe(false);

  expect(await snapshotNow(ws, "补存版本")).toEqual(expect.any(String));
  expect(await isTracked(ws, file)).toBe(true);
  expect(historyNeedsRetry(ws)).toBe(false);
  // The lock stays on this computer, outside the synced workspace.
  expect(existsSync(join(historyDirectory(ws), "kaitu-write-lock.sqlite"))).toBe(false);
  expect(readdirSync(join(localStateRoot(), "locks")).some((name) => name.endsWith(".sqlite"))).toBe(true);
});
