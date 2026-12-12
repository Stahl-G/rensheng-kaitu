import childProcess from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { KaituError } from "./errors.js";
import { isICloudPath, isSyncFolderPath } from "./sync-location.js";

const isWindows = process.platform === "win32";

/** The organizer's one-page USER.md, including cloud placeholders and conflict copies: never versioned, backed up or validated. */
export function isUserProfile(file: string): boolean {
  return /^\.?USER(?: \d+| \([^/]*\)| \[[^/]*\])?\.md(?:\.icloud)?$/i.test(file);
}

export function conflictOriginal(root: string, file: string, synced: boolean): string | undefined {
  const name = basename(file);
  // 坚果云冲突副本的命名还没真机核对（HANDOFF §6），核对前只认通用写法，不猜「-冲突」之类的后缀，
  // 否则「沟通-冲突解决」这样的普通名字会被当成副本。
  // 本地编号稿件按独立文件处理。自动入库的记忆、投递件保留原冲突检查，避免重复导入。
  const managed = /^(?:memory|inbox[\\/](?:agents|health))[\\/][^\\/]+$/.test(file);
  const original = name.replace(
    / (?:(\d+|\(\d+\))|\(conflict(?:ed)?(?: copy)?[^)]*\)|\[conflict(?:ed)?(?: copy)?[^\]]*\])(?=(?:\.[^/]*)?$)/i,
    (suffix, number) => (number && !synced && !managed ? suffix : ""),
  );
  if (original === name) return;
  const path = join(dirname(file), original);
  return existsSync(join(root, path)) || cloudPlaceholder(root, path) ? path : undefined;
}

function fileStat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

export function cloudPlaceholder(root: string, file: string): boolean {
  return !!fileStat(join(root, dirname(file), `.${basename(file)}.icloud`));
}

const downloads = new Map<string, number>();
let lastPruned = 0;

export function requestICloudDownload(inputPath: string): void {
  const path = resolve(inputPath);
  if (!isICloudPath(path)) return;
  const now = Date.now();
  const previous = downloads.get(path);
  if (previous !== undefined && now - previous < 30000) return;
  if (now - lastPruned >= 30000) {
    for (const [file, requested] of downloads) if (now - requested >= 30000) downloads.delete(file);
    lastPruned = now;
  }
  downloads.set(path, now);
  try {
    const child = childProcess.spawn("/usr/bin/brctl", ["download", path], {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    child.on("error", () => {});
    child.unref();
  } catch {}
}

export function isEvictedICloudFile(path: string): boolean {
  return checkEvicted(path, fileStat(path));
}

function checkEvicted(path: string, stat: ReturnType<typeof fileStat>): boolean {
  const evicted =
    !!(stat?.isFile() && stat.size > 0 && !isWindows && stat.blocks === 0) ||
    cloudPlaceholder(dirname(path), basename(path));
  if (evicted) requestICloudDownload(path);
  return evicted;
}

export function assertCloudDownloaded(path: string): void {
  if (isEvictedICloudFile(path)) throw new KaituError(`还没从云盘下载：${path}`, "CLOUD_UNAVAILABLE");
}

export function placeholderOriginal(file: string): string | undefined {
  const name = basename(file);
  if (!name.startsWith(".") || !name.endsWith(".icloud")) return;
  return join(dirname(file), name.slice(1, -7));
}

export function syncInventory(root: string, prefix = "", { synced = false, checkDownloads = false } = {}) {
  const files: string[] = [];
  const conflicts: string[] = [];
  const unavailable: string[] = [];
  function walk(file: string) {
    if (isUserProfile(file)) return;
    const placeholder = placeholderOriginal(file);
    if (placeholder) {
      if (
        checkDownloads &&
        !conflictOriginal(root, placeholder, synced) &&
        isEvictedICloudFile(join(root, placeholder))
      )
        unavailable.push(placeholder);
      return;
    }
    if (file && conflictOriginal(root, file, synced)) {
      conflicts.push(file);
      return;
    }
    const path = join(root, file);
    const stat = fileStat(path);
    if (checkDownloads && checkEvicted(path, stat)) {
      unavailable.push(file);
      return;
    }
    if (!stat || stat.isSymbolicLink()) return;
    if (!stat.isDirectory()) {
      if (stat.isFile()) files.push(file);
      return;
    }
    for (const entry of readdirSync(join(root, file), { withFileTypes: true })) {
      if (entry.isSymbolicLink() || [".git", ".kaitu", "node_modules"].includes(entry.name)) continue;
      walk(file ? `${file}/${entry.name}` : entry.name);
    }
  }
  walk(prefix);
  const portable = (path: string) => path.split(sep).join("/");
  return {
    files: files.map(portable),
    conflicts: conflicts.map(portable),
    unavailable: [...new Set(unavailable.map(portable))],
  };
}

export function readWorkspaceConfig(
  root: string,
  cloud = isICloudPath(root) || isSyncFolderPath(root),
): Record<string, unknown> {
  const path = join(root, ".kaitu/config.json");
  if (cloud) assertCloudDownloaded(path);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}
