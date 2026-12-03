import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { isAbsolute, relative } from "node:path";
import { withPosixProcessOwnerLock, withProcessOwnerLock } from "./process-owner.js";

const lockedDirectory = new AsyncLocalStorage<string>();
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
  const directory = lockedDirectory.getStore();
  if (!directory || typeof path !== "string") return fs.promises.writeFile(path, data, options);
  const name = relative(directory, path);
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

const promises = { ...fs.promises, writeFile };

// Keep ordinary filesystem calls on Node's fs object. Only the async Git
// writer gets an alternate implementation.
export const historyGitFs = new Proxy(fs, {
  get(target, property, receiver) {
    return property === "promises" ? promises : Reflect.get(target, property, receiver);
  },
});

export async function withHistoryLock<T>(directory: string, operation: () => Promise<T>): Promise<T> {
  const save = () => lockedDirectory.run(directory, operation);
  if (process.platform === "win32") return withProcessOwnerLock(directory, "kaitu-write.lock", save);
  return withPosixProcessOwnerLock(directory, save);
}
