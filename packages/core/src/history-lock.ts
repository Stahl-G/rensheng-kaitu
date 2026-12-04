import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { localStateRoot } from "./local-state.js";

/** After this, the data write keeps its receipt and the version is saved later. */
export const HISTORY_LOCK_TIMEOUT_MS = 5_000;

type Held = { directory: string; held: boolean };
const lockedDirectory = new AsyncLocalStorage<Held>();
const looseObject = /^objects[\\/][0-9a-f]{2}[\\/][0-9a-f]{38}$/;

async function publishObject(temporary: string, path: string): Promise<void> {
  try {
    // Content-addressed objects are immutable; another write may already have
    // installed the same object while this one prepared its temporary file.
    await fs.promises.link(temporary, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return;
    if (code !== "EPERM" && code !== "ENOSYS" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") throw error;
    if (!fs.existsSync(path)) await fs.promises.rename(temporary, path);
  }
}

const writeFile: typeof fs.promises.writeFile = async (path, data, options) => {
  const lock = lockedDirectory.getStore();
  if (!lock?.held || typeof path !== "string") return fs.promises.writeFile(path, data, options);
  const name = relative(lock.directory, path);
  if (name.startsWith("..") || isAbsolute(name)) return fs.promises.writeFile(path, data, options);

  // isomorphic-git writes index and refs in place. Publish each Git file
  // atomically so a killed writer leaves either the old file or the new one.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(temporary, data, options);
    if (process.platform !== "win32" || !looseObject.test(name)) {
      await fs.promises.rename(temporary, path);
      return;
    }
    await publishObject(temporary, path);
  } catch (error) {
    await fs.promises.unlink(temporary).catch(() => {});
    throw error;
  }
  await fs.promises.unlink(temporary).catch(() => {});
};

/** Only isomorphic-git receives this object; other history code uses Node's fs. */
export const historyGitFs: typeof fs = { ...fs, promises: { ...fs.promises, writeFile } };

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

function canonical(path: string): string {
  for (let parent = path; ; parent = dirname(parent)) {
    try {
      return resolve(fs.realpathSync(parent), relative(parent, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(parent) === parent) throw error;
    }
  }
}

/** One local lock file per history, outside workspaces that a sync service may copy. */
function lockFile(directory: string, root: string): string {
  fs.mkdirSync(directory, { recursive: true });
  const real = fs.realpathSync(directory);
  const locks = resolve(localStateRoot(), "locks");
  // A local state path configured inside the workspace must not add files to it.
  if (inside(fs.realpathSync(root), canonical(locks))) return join(directory, "kaitu-write-lock.sqlite");
  fs.mkdirSync(locks, { recursive: true, mode: 0o700 });
  return join(locks, `${createHash("sha256").update(real).digest("hex")}.sqlite`);
}

function sqliteCode(error: unknown): number | undefined {
  const code = (error as { errcode?: number }).errcode;
  return code === undefined ? undefined : code & 0xff;
}

/** SQLite's reserved lock belongs to the open handle, so the system releases it when a writer exits. */
export async function withHistoryLock<T>(
  directory: string,
  root: string,
  operation: () => Promise<T>,
  timeoutMs = HISTORY_LOCK_TIMEOUT_MS,
): Promise<T> {
  const current = lockedDirectory.getStore();
  if (current?.held && current.directory === directory) return operation();
  const { DatabaseSync } = await import("node:sqlite");
  const path = lockFile(directory, root);
  let db: InstanceType<typeof DatabaseSync>;
  try {
    db = new DatabaseSync(path);
  } catch (error) {
    // CANTOPEN can hide filesystem permissions. Keep the errno for callers
    // that retain the data write while deferring its history version.
    if (sqliteCode(error) === 14) {
      try {
        fs.accessSync(path, fs.constants.W_OK);
      } catch (accessError) {
        if ((accessError as NodeJS.ErrnoException).code !== "ENOENT") throw accessError;
        fs.accessSync(dirname(path), fs.constants.W_OK);
      }
    }
    throw error;
  }
  const held = { directory, held: true };
  try {
    const deadline = performance.now() + timeoutMs;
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
        if (performance.now() >= deadline)
          throw Object.assign(new Error("Another Kaitu process is saving a version", { cause: error }), {
            code: "EBUSY",
          });
        await wait(15);
      }
    }
    return await lockedDirectory.run(held, operation);
  } finally {
    held.held = false;
    db.close();
  }
}
