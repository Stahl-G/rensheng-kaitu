import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { withProcessOwnerLock } from "./process-owner.js";

const lockedDirectory = new AsyncLocalStorage<string>();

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
    await fs.promises.rename(temporary, path);
  } catch (error) {
    await fs.promises.unlink(temporary).catch(() => {});
    throw error;
  }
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
  await fs.promises.mkdir(directory, { recursive: true });
  return withProcessOwnerLock(join(directory, "kaitu-write-lock.sqlite"), () =>
    lockedDirectory.run(directory, operation),
  );
}
