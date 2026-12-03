import { constants, accessSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";

export type ProcessOwner = { pid: number; bootId?: string };

function bootId(): string | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return undefined;
  }
}

export function currentProcessOwner(): ProcessOwner {
  return { pid: process.pid, bootId: bootId() };
}

/** EPERM also means the PID exists. On platforms without a boot ID, probe just the PID. */
export function isProcessOwnerAlive(owner: ProcessOwner): boolean {
  const currentBoot = owner.bootId ? bootId() : undefined;
  if (currentBoot && currentBoot !== owner.bootId) return false;
  if (!Number.isSafeInteger(owner.pid) || owner.pid < 1) return false;
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM") return true;
    if (code === "ESRCH") return false;
    throw error;
  }
}

function sqliteCode(error: unknown): number | undefined {
  const code = (error as { errcode?: number }).errcode;
  return code === undefined ? undefined : code & 0xff;
}

function openLock(path: string): DatabaseSync {
  try {
    return new DatabaseSync(path);
  } catch (error) {
    // CANTOPEN can hide filesystem permissions. Preserve the original errno
    // for callers that can keep their data write and defer saving history.
    if (sqliteCode(error) === 14) {
      try {
        accessSync(path, constants.W_OK);
      } catch (accessError) {
        if ((accessError as NodeJS.ErrnoException).code !== "ENOENT") throw accessError;
        accessSync(dirname(path), constants.W_OK);
      }
    }
    throw error;
  }
}

/** SQLite's write reservation belongs to the OS handle and is released on process exit. */
export async function withProcessOwnerLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const db = openLock(path);
  try {
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        const code = sqliteCode(error);
        if (code === 8) {
          throw Object.assign(new Error("Cannot write the history lock", { cause: error }), {
            code: "EROFS",
          });
        }
        if (code !== 5) throw error;
        await wait(15);
      }
    }
    return await operation();
  } finally {
    // Closing an open transaction rolls it back. The lock database has no user data.
    db.close();
  }
}
