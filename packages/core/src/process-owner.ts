import { randomUUID } from "node:crypto";
import {
  constants,
  accessSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { mkdir as fsMkdir } from "node:fs/promises";
import { uptime } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export type ProcessOwner = { pid: number; bootId?: string; bootUptime?: number };

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function bootId(): string | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return undefined;
  }
}

export function currentProcessOwner(): ProcessOwner {
  return { pid: process.pid, bootId: bootId(), bootUptime: uptime() };
}

/** EPERM also means the PID exists. Uptime can detect a reboot without consulting the wall clock. */
export function isProcessOwnerAlive(owner: ProcessOwner): boolean {
  const currentBoot = owner.bootId ? bootId() : undefined;
  if (currentBoot && currentBoot !== owner.bootId) return false;
  if (owner.bootUptime !== undefined && uptime() + 1 < owner.bootUptime) return false;
  if (!Number.isInteger(owner.pid) || owner.pid < 1 || owner.pid > 0x7fffffff) return false;
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    const code = errno(error);
    if (code === "EPERM") return true;
    if (code === "ESRCH") return false;
    throw error;
  }
}

function removeEmptyLock(path: string): void {
  try {
    rmdirSync(path);
  } catch (error) {
    const code = errno(error);
    // A new owner may have atomically replaced an empty lock directory.
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
  }
}

function clearDeadOwner(path: string): void {
  let files: string[];
  try {
    files = readdirSync(path);
  } catch (error) {
    if (errno(error) === "ENOENT") return;
    throw error;
  }
  if (!files.length) {
    removeEmptyLock(path);
    return;
  }
  const [name] = files;
  if (files.length !== 1 || !name || !/^owner-[a-f0-9-]+$/.test(name))
    throw new Error("Invalid history lock directory");
  let owner: ProcessOwner;
  try {
    owner = JSON.parse(readFileSync(join(path, name), "utf8"));
  } catch (error) {
    if (errno(error) === "ENOENT") return;
    throw error;
  }
  if (isProcessOwnerAlive(owner)) return;
  // The unique name prevents a delayed waiter from unlinking a new owner's marker.
  rmSync(join(path, name), { force: true });
  removeEmptyLock(path);
}

function tryPublish(prepared: string, path: string): boolean {
  try {
    renameSync(prepared, path);
    return true;
  } catch (error) {
    if (errno(error) === "EEXIST" || errno(error) === "ENOTEMPTY") return false;
    if (process.platform !== "win32" || errno(error) !== "EPERM") throw error;
    if (existsSync(path)) return false;
    // Windows may report EPERM just as another process removes the destination.
    try {
      renameSync(prepared, path);
      return true;
    } catch (retryError) {
      if (!existsSync(path)) throw retryError;
      return false;
    }
  }
}

/** Atomically publish a nonempty directory. No open lock handle survives into the operation. */
export async function withProcessOwnerLock<T>(
  directory: string,
  lock: string,
  operation: () => Promise<T>,
): Promise<T> {
  mkdirSync(directory, { recursive: true });
  const prepared = mkdtempSync(join(directory, "kaitu-lock-"));
  const path = join(directory, lock);
  const name = `owner-${randomUUID()}`;
  let acquired = false;
  try {
    writeFileSync(join(prepared, name), JSON.stringify(currentProcessOwner()));
    while (!tryPublish(prepared, path)) {
      clearDeadOwner(path);
      await wait(15);
    }
    acquired = true;
    return await operation();
  } finally {
    if (acquired) {
      rmSync(join(path, name), { force: true });
      removeEmptyLock(path);
    } else {
      rmSync(prepared, { recursive: true, force: true });
    }
  }
}

function sqliteCode(error: unknown): number | undefined {
  const code = (error as { errcode?: number }).errcode;
  return code === undefined ? undefined : code & 0xff;
}

/** POSIX can unlink or move a directory while the SQLite handle is open. */
export async function withPosixProcessOwnerLock<T>(
  directory: string,
  operation: () => Promise<T>,
): Promise<T> {
  const { DatabaseSync } = await import("node:sqlite");
  await fsMkdir(directory, { recursive: true });
  const path = join(directory, "kaitu-write-lock.sqlite");
  let db: InstanceType<typeof DatabaseSync>;
  try {
    db = new DatabaseSync(path);
  } catch (error) {
    // CANTOPEN can hide filesystem permissions. Keep the errno for callers
    // that can retain the data write while deferring its history version.
    if (sqliteCode(error) === 14) {
      try {
        accessSync(path, constants.W_OK);
      } catch (accessError) {
        if (errno(accessError) !== "ENOENT") throw accessError;
        accessSync(dirname(path), constants.W_OK);
      }
    }
    throw error;
  }
  try {
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        const code = sqliteCode(error);
        if (code === 8)
          throw Object.assign(new Error("Cannot write the history lock", { cause: error }), {
            code: "EROFS",
          });
        if (code !== 5) throw error;
        await wait(15);
      }
    }
    return await operation();
  } finally {
    db.close();
  }
}
