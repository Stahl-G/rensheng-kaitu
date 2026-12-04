import { existsSync, statSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { KaituError } from "./errors.js";
import type { parseAppleHealth } from "./importers/apple-health.js";
import { type BatchOptions, importBatch } from "./importers/batch.js";
import type { Workspace } from "./workspace.js";

type ParsedHealth = Awaited<ReturnType<typeof parseAppleHealth>>;
export function healthWorkerEntry(): URL | undefined {
  const sibling = new URL("./health-import-worker.js", import.meta.url);
  if (existsSync(sibling)) return sibling;
  const built = new URL("../dist/health-import-worker.js", import.meta.url);
  return existsSync(built) ? built : undefined;
}

interface WorkerMessage {
  read?: number;
  size?: number;
  result?: ParsedHealth;
  error?: string;
  limited?: boolean;
}

export function parseHealthInWorker(
  file: string,
  zone: string,
  shortcut: boolean,
  onProgress?: (read: number, size: number) => void,
  entry = healthWorkerEntry(),
): Promise<ParsedHealth> {
  if (!entry) return Promise.reject(new KaituError("健康文件解析线程不可用", "INVALID_IMPORT"));
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: { file, zone, shortcut },
      resourceLimits: { maxOldGenerationSizeMb: shortcut ? 128 : 256 },
    });
    let settled = false;
    const finish = (error?: Error, result?: ParsedHealth) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(error);
      else resolve(result as ParsedHealth);
    };
    const timer = setTimeout(
      () => finish(new KaituError("健康文件连续 5 秒没有处理进展，请分批导入", "IMPORT_LIMIT")),
      5000,
    );
    worker.on("message", (message: WorkerMessage) => {
      if (message.read !== undefined) {
        timer.refresh();
        if (message.size !== undefined) onProgress?.(message.read, message.size);
        return;
      }
      if (message.error)
        finish(
          new KaituError(message.error, !shortcut && message.limited ? "IMPORT_LIMIT" : "INVALID_IMPORT"),
        );
      else finish(undefined, message.result);
    });
    worker.once("error", () => finish(new KaituError("健康文件超出可处理范围", "INVALID_IMPORT")));
    worker.once("exit", () => {
      if (!settled) finish(new KaituError("健康文件未能完成解析", "INVALID_IMPORT"));
    });
  });
}

export async function prepareAppleHealthImport(
  file: string,
  zone: string,
  onProgress?: (read: number, size: number) => void,
): Promise<ParsedHealth> {
  const worker = statSync(file).size > 32 * 1024 ** 2 ? healthWorkerEntry() : undefined;
  if (worker) return parseHealthInWorker(file, zone, false, onProgress, worker);
  const { parseAppleHealth } = await import("./importers/apple-health.js");
  return parseAppleHealth(file, zone, onProgress);
}

export function commitHealthImport(ws: Workspace, parsed: ParsedHealth, options: BatchOptions = {}) {
  return importBatch(ws, "apple-health", parsed.candidates, { ...options, ignored: parsed.ignored });
}
