import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { deflate } from "node:zlib";
import git, { type TreeEntry } from "isomorphic-git";
import { quarantineBankContent } from "./bank-mail.js";
import { KaituError } from "./errors.js";
import { historyGitFs as gitFs, withHistoryLock } from "./history-lock.js";
import { HISTORY_MARKER } from "./history-ownership.js";
import { localStateRoot } from "./local-state.js";
import { batchOverview, refreshOverview } from "./overview.js";
import {
  type ProjectionManifest,
  projectionAccessFingerprint,
  projectionFingerprint,
  projectionUnchanged,
} from "./projection-cache.js";
import { isUserProfile, placeholderOriginal } from "./sync-files.js";
import { isICloudPath, isSyncFolderPath, otherSyncDirectories } from "./sync-location.js";
import { isoInZone } from "./time.js";
import type { Workspace } from "./workspace.js";

/** 永远不进版本历史的路径（.gitignore 之外再兜底一次）。 */
export const NEVER_TRACK = [
  "USER.md",
  ".kaitu/user-profile.json",
  ".kaitu/organizer.json",
  ".kaitu/feishu.json",
  "phone/",
  ".kaitu/phone-actions.json",
  ".kaitu/result-actions/",
  ".kaitu/result-draft.json",
  ".kaitu/secrets.json",
  ".kaitu/bank-mail-archive/",
  ".kaitu/github-state.json",
  ".kaitu/workspace-backup.json",
  ".kaitu/backup-conflicts/",
  ".kaitu/dsh-setup.json",
  ".kaitu/automation.json",
  ".kaitu/calendar-subscriptions.json",
  ".kaitu/news-feedback.json",
  ".kaitu/ask-workspace.json",
  ".kaitu/index.sqlite",
  ".kaitu/cache/",
  ".kaitu/history.git/",
  ".kaitu/pending-versions/",
  ".kaitu/inbox-state.json",
  ".kaitu/finance-notifications.json",
  ".kaitu/channels/",
  "inbox/agents/",
  "inbox/health/",
  "inbox/rejected/",
];

export const GITIGNORE = `.kaitu/organizer.json
USER.md
.USER.md.icloud
.kaitu/user-profile.json
.kaitu/feishu.json
phone/
.kaitu/phone-actions.json
.kaitu/result-actions/
.kaitu/result-draft.json
# 开图自动生成：以下内容不进版本历史
.kaitu/secrets.json
.kaitu/bank-mail-archive/
.kaitu/github-state.json
.kaitu/workspace-backup.json
.kaitu/backup-conflicts/
.kaitu/dsh-setup.json
.kaitu/automation.json
.kaitu/calendar-subscriptions.json
.kaitu/news-feedback.json
.kaitu/ask-workspace.json
.kaitu/index.sqlite
.kaitu/index.sqlite-*
.kaitu/cache/
.kaitu/history.git/
.kaitu/pending-versions/
.kaitu/inbox-state.json
.kaitu/finance-notifications.json
.kaitu/channels/
inbox/agents/
inbox/health/
inbox/processed/**/*.health*.json
inbox/processed/**/*.zip
inbox/processed/**/*.xml
inbox/rejected/
*.tmp
.DS_Store
`;

const AUTHOR = { name: "开图", email: "kaitu@localhost" };
const failedSnapshots = new WeakSet<Workspace>();

/** 只反映实际失败；正常的空版本或排队保存不算失败。 */
export function historyNeedsRetry(ws: Workspace): boolean {
  return failedSnapshots.has(ws);
}

function neverTrack(path: string): boolean {
  return (
    isUserProfile(path) ||
    /^inbox\/processed\/.*(?:\.health[^/]*\.json|\.zip|\.xml)$/i.test(path) ||
    NEVER_TRACK.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p || path.startsWith(`${p}-`)))
  );
}

export function historyDirectory(ws: Workspace): string {
  return ws.resolve(".kaitu/history.git", { internal: true });
}

/** 建好的版本库才有 HEAD；只写了排除规则（info/exclude）的目录还不算。 */
export function hasHistory(ws: Workspace): boolean {
  return fs.existsSync(join(historyDirectory(ws), "HEAD"));
}

/** Every Git index and ref write in this module runs here, across Kaitu processes. */
function lockHistory<T>(ws: Workspace, operation: () => Promise<T>): Promise<T> {
  return withHistoryLock(historyDirectory(ws), ws.root, operation);
}

export async function ensureHistory(ws: Workspace): Promise<void> {
  if (!hasHistory(ws))
    await lockHistory(ws, async () => {
      if (!hasHistory(ws))
        await git.init({ fs: gitFs, dir: ws.root, gitdir: historyDirectory(ws), defaultBranch: "main" });
    });
  fs.writeFileSync(join(historyDirectory(ws), HISTORY_MARKER), "kaitu\n");
  maintainHistoryIgnore(ws);
}

/** 纯 Git 建的记忆仓库（根目录有 kaitu-backup.json）：根目录 .gitignore 属于用户推到 GitHub 的仓库。 */
export function userOwnsGitignore(ws: Workspace): boolean {
  return ws.exists("kaitu-backup.json");
}

export function historyExcludeFile(ws: Workspace): string {
  return join(historyDirectory(ws), "info", "exclude");
}

export function maintainHistoryIgnore(ws: Workspace): void {
  if (userOwnsGitignore(ws)) {
    // 手机快照和收件箱要随仓库推上去，开图版本历史的排除规则只写进版本库自己的 info/exclude。
    fs.mkdirSync(join(historyDirectory(ws), "info"), { recursive: true });
    fs.writeFileSync(historyExcludeFile(ws), GITIGNORE);
    return;
  }
  const ignore = ws.exists(".gitignore") ? ws.scanText(".gitignore") : "";
  if (ignore === undefined) return;
  const missing = GITIGNORE.split("\n").filter(
    (line) => line && !line.startsWith("#") && !ignore.split("\n").includes(line),
  );
  if (missing.length)
    ws.writeText(".gitignore", `${ignore}${ignore.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`);
}

async function headOid(ws: Workspace, io = fs): Promise<string | null> {
  try {
    return await git.resolveRef({ fs: io, dir: ws.root, gitdir: historyDirectory(ws), ref: "HEAD" });
  } catch {
    return null;
  }
}

const invalidated = new WeakMap<Workspace, Map<string, symbol>>();
const savedRoots = new WeakMap<Workspace, { root: string; oid: string | null }>();

const writeScope = new AsyncLocalStorage<{ ws: Workspace; files: Set<string> }>();

/** For an immediate CLI operation whose writer calls snapshot internally. Start after opening the workspace. */
export function withSnapshotWrites<T>(ws: Workspace, operation: () => T): T {
  return writeScope.run({ ws, files: new Set() }, operation);
}

/** 文件事件比 Git 索引的整秒 stat 更精确；只让这些路径重新读取内容。 */
export function invalidateHistoryFile(ws: Workspace, file: string): void {
  const scope = writeScope.getStore();
  if (scope?.ws === ws) scope.files.add(file);
  const files = invalidated.get(ws) ?? new Map<string, symbol>();
  files.set(file, Symbol());
  invalidated.set(ws, files);
}

function clearInvalidated(ws: Workspace, checked: ReadonlyMap<string, symbol>): void {
  const files = invalidated.get(ws);
  for (const [file, token] of checked) {
    if (files?.get(file) === token) files.delete(file);
  }
}

// `*.tmp` 本来就在版本历史的 .gitignore 里，但 isomorphic-git 先 lstat 每个条目再看忽略规则；
// 原子写入的临时文件在列目录之后被改名，lstat 扑空会中断整次存版本，所以列目录时就不交出它们。
const promisesWithoutTemp = {
  ...gitFs.promises,
  // isomorphic-git 只按名字列目录。
  readdir: async (path: string) => (await fs.promises.readdir(path)).filter((name) => !name.endsWith(".tmp")),
};
const plainHistoryFs = { ...gitFs, promises: promisesWithoutTemp };

function historyFs(ws: Workspace, changed: ReadonlyMap<string, symbol> = new Map(), witness?: RenameHistory) {
  // Capture real disk metadata before invalidation changes mtime for Git. An unnamed
  // watcher event must reread the source, not invalidate every destination path again.
  const base = witness ? witness.observe(plainHistoryFs) : plainHistoryFs;
  if (!ws.isICloud && !changed.size) return base;
  const gitdir = historyDirectory(ws);
  // 事件没有文件名时，整棵工作树都可能有同秒等长的改写。
  const wholeWorkspace = changed.has("工作区") || changed.has(".");
  const readFile = (async (...[path, options]: Parameters<typeof fs.promises.readFile>) => {
    if (typeof path === "string") {
      const rel = relative(ws.root, path);
      if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
        const bytes = ws.readBytes(rel);
        const encoding = typeof options === "string" ? options : options?.encoding;
        return encoding ? bytes.toString(encoding) : bytes;
      }
    }
    return fs.promises.readFile(path, options);
  }) as typeof fs.promises.readFile;
  const lstat = (async (...args: Parameters<typeof fs.promises.lstat>) => {
    const stat = await base.promises.lstat(...args);
    const path = resolve(String(args[0]));
    // 用户目录事件不能使 Git 自己的索引失效，否则每个工作区条目都会重读整份 index。
    if (path === gitdir || path.startsWith(`${gitdir}${sep}`)) return stat;
    const file = relative(ws.root, path).split(sep).join("/");
    let affected = wholeWorkspace || changed.has(file);
    for (
      let slash = file.lastIndexOf("/");
      !affected && slash >= 0;
      slash = file.lastIndexOf("/", slash - 1)
    ) {
      affected = changed.has(file.slice(0, slash));
    }
    if (stat.isFile() && affected) {
      // statusMatrix 没有按路径禁用 stat 缓存的接口。仅在只读盘点里令时间戳失配，
      // refresh:false 防止占位时间写入索引；git.add 仍使用真实文件状态。
      stat.mtimeMs = Number.NaN;
    }
    return stat;
  }) as typeof fs.promises.lstat;
  return { ...fs, promises: { ...base.promises, ...(ws.isICloud ? { readFile } : {}), lstat } };
}

// Git asks once per untracked sibling for the same ignore files. Only share outstanding
// reads: a later batch must see any edited .gitignore or repository-specific info/exclude.
function shareRead<T>(pending: Map<string, Promise<T>>, path: string, read: () => Promise<T>): Promise<T> {
  const existing = pending.get(path);
  if (existing) return existing;
  const request = read().finally(() => pending.delete(path));
  pending.set(path, request);
  return request;
}

function firstSnapshotFs(io: ReturnType<typeof historyFs>, sizes?: Map<string, number>) {
  const reads = new Map<string, Promise<string | Buffer>>();
  const stats = new Map<string, Promise<fs.Stats>>();
  const exclude = /[\\/]info[\\/]exclude$/;
  const readFile = ((path, options) => {
    const read = () => io.promises.readFile(path, options);
    return typeof path === "string" &&
      options === "utf8" &&
      (basename(path) === ".gitignore" || exclude.test(path))
      ? shareRead(reads, path, read)
      : read();
  }) as typeof fs.promises.readFile;
  const stat = ((path, options) => {
    const read = () => io.promises.stat(path, options);
    return typeof path === "string" && options === undefined && exclude.test(path)
      ? shareRead(stats, path, () => io.promises.stat(path))
      : read();
  }) as typeof fs.promises.stat;
  const lstat = (async (...args: Parameters<typeof fs.promises.lstat>) => {
    const value = await io.promises.lstat(...args);
    if (typeof args[0] === "string" && !value.isDirectory()) sizes?.set(resolve(args[0]), Number(value.size));
    return value;
  }) as typeof fs.promises.lstat;
  return { ...io, promises: { ...io.promises, readFile, stat, ...(sizes ? { lstat } : {}) } };
}

function snapshotFile(ws: Workspace, file: string): boolean {
  if (isUserProfile(file)) return false;
  return (!ws.isICloud || !placeholderOriginal(file)) && !ws.shouldSkipSyncFile(file, "download");
}

function pendingFiles(matrix: Awaited<ReturnType<typeof git.statusMatrix>>, includeInbox = false): string[] {
  return matrix
    .filter(
      ([file, head, workdir, stage]) =>
        file !== "OVERVIEW.md" &&
        (includeInbox || !file.startsWith("inbox/")) &&
        !neverTrack(file) &&
        !(head === 1 && workdir === 1 && stage === 1),
    )
    .map(([file]) => file);
}

/** 单文件 status 直接查路径；statusMatrix 即使限路径也会先读取相邻目录。 */
async function changedStatus(
  ws: Workspace,
  files: readonly string[],
  io: ReturnType<typeof historyFs>,
  cache: object,
): Promise<Awaited<ReturnType<typeof git.statusMatrix>> | undefined> {
  const gitdir = historyDirectory(ws);
  const tracked = await git.listFiles({ fs: io, dir: ws.root, gitdir, cache });
  const paths = new Set(files.filter((file) => !neverTrack(file)));
  for (const file of paths) {
    // Existing trees, file/tree replacement and symlinks keep Git's complete walk.
    if (tracked.some((path) => path.startsWith(`${file}/`))) return;
    try {
      const stat = await fs.promises.lstat(join(ws.root, file));
      if (stat.isDirectory()) {
        if (tracked.includes(file)) return;
        paths.delete(file);
        if (await git.isIgnored({ fs: io, dir: ws.root, gitdir, filepath: file })) continue;
        // A new capture directory has no tracked descendants. Discover only that
        // subtree rather than rescan the entire workspace for each new date.
        for (const name of await fs.promises.readdir(join(ws.root, file))) {
          const child = `${file}/${name}`;
          if (!neverTrack(child)) paths.add(child);
        }
      } else if (!stat.isFile()) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const matrix: Awaited<ReturnType<typeof git.statusMatrix>> = [];
  // 索引已由 Git 读取；敏感路径仍全部移出，不能因缩小工作树查询而漏掉它们。
  for (const file of tracked) if (neverTrack(file)) matrix.push([file, 0, 0, 1]);
  for (const file of paths) {
    if (!snapshotFile(ws, file)) continue;
    const status = await git.status({ fs: io, dir: ws.root, gitdir, filepath: file, cache, refresh: false });
    if (status === "ignored" || status === "absent") continue;
    if (status === "unmodified") matrix.push([file, 1, 1, 1]);
    else if (["deleted", "*deleted", "*absent"].includes(status)) matrix.push([file, 1, 0, 1]);
    else matrix.push([file, 1, 2, 1]);
  }
  return matrix;
}

export async function pendingWorkspaceFiles(ws: Workspace): Promise<string[]> {
  await ensureHistory(ws);
  const changedFiles = new Map(invalidated.get(ws));
  // Read only: a stat-cache refresh would rewrite the index outside the history lock.
  const matrix = await git.statusMatrix({
    fs: historyFs(ws, changedFiles),
    refresh: false,
    dir: ws.root,
    gitdir: historyDirectory(ws),
    filter: (file) => snapshotFile(ws, file),
  });
  const files = pendingFiles(matrix);
  if (!files.length) clearInvalidated(ws, changedFiles);
  return files;
}

type SnapshotFile = { bytes: Buffer; stat: fs.Stats };
type ScheduleSnapshot = (message: string, snapshot?: DeferredSnapshot) => void;
const deferred = new WeakMap<Workspace, ScheduleSnapshot>();

const compressObject = promisify(deflate);

// Build the changed directories from their last in-memory tree. Child objects
// have content-derived IDs, so independent writes can share the zlib thread pool.
class SnapshotObjects {
  private readonly trees = new Map<string, TreeEntry[]>();
  private pending: Promise<void>[] = [];
  private failure: unknown;

  constructor(private readonly repo: { dir: string; gitdir: string; fs: typeof gitFs; cache: object }) {}

  write(type: "tree" | "blob", body: Buffer): string {
    const object = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
    const oid = createHash("sha1").update(object).digest("hex");
    const write = compressObject(object, { level: 1 }).then((bytes) =>
      git.writeObject({ ...this.repo, type, oid, format: "deflated", object: bytes }),
    );
    this.pending.push(
      write.then(
        () => {},
        (error: unknown) => {
          this.failure = error;
        },
      ),
    );
    return oid;
  }

  async drain(): Promise<void> {
    await Promise.all(this.pending);
    this.pending = [];
    if (this.failure) throw this.failure;
  }

  async readTree(oid: string): Promise<TreeEntry[]> {
    return this.trees.get(oid) ?? (await git.readTree({ ...this.repo, oid })).tree;
  }

  writeTree(entries: TreeEntry[]): string {
    // Git compares UTF-8 path bytes with a trailing slash for a directory.
    const sorted = entries
      .map((entry) => ({
        key: Buffer.from(entry.type === "tree" ? `${entry.path}/` : entry.path),
        entry,
      }))
      .sort((a, b) => Buffer.compare(a.key, b.key));
    const chunks: Buffer[] = [];
    for (const { entry } of sorted) {
      chunks.push(
        Buffer.from(`${entry.mode.replace(/^0/, "")} ${entry.path}\0`),
        Buffer.from(entry.oid, "hex"),
      );
    }
    const oid = this.write("tree", Buffer.concat(chunks));
    this.trees.set(oid, entries);
    return oid;
  }
}

type PendingRecordVersion = {
  file: string;
  line: string;
  bytes: string;
  mode: number;
  message: string;
  time: number;
};

function pendingRecordDirectory(ws: Workspace): string {
  return ws.resolve(".kaitu/pending-versions", { internal: true });
}

function pendingRecordFiles(directory: string): string[] {
  try {
    return fs
      .readdirSync(directory)
      .filter((name) => /^\d{16}-[a-f0-9-]+\.json$/.test(name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function hasPendingRecordVersions(ws: Workspace): boolean {
  return pendingRecordFiles(pendingRecordDirectory(ws)).length > 0;
}

type RecordWorker = { token: string; pid: number; started: number; running: boolean };
type LaunchRecordWorker = (token: string) => number | undefined;

function recordWorkerPath(directory: string): string {
  return `${directory}-worker.json`;
}

function readRecordWorker(directory: string): RecordWorker | undefined {
  try {
    const owner = JSON.parse(fs.readFileSync(recordWorkerPath(directory), "utf8")) as RecordWorker | null;
    if (
      owner &&
      typeof owner.token === "string" &&
      Number.isSafeInteger(owner.pid) &&
      owner.pid > 0 &&
      Number.isFinite(owner.started)
    )
      return owner;
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function writeRecordWorker(directory: string, owner: RecordWorker, fresh = false): void {
  const path = recordWorkerPath(directory);
  const contents = JSON.stringify(owner);
  if (fresh) {
    // All readers take the queue lock, and a damaged reservation has no owner.
    fs.writeFileSync(path, contents, { flag: "wx", mode: 0o600 });
    return;
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, path);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function recordWorkerDir(directory: string): string {
  return `${directory}-worker`;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** The queue lock orders enqueue, launch reservations and the worker's final empty check. */
async function launchRecordWorkerLocked(
  ws: Workspace,
  directory: string,
  launch: LaunchRecordWorker,
  queued = false,
) {
  try {
    if (!queued && !pendingRecordFiles(directory).length) return;
    const fresh = !fs.lstatSync(recordWorkerPath(directory), { throwIfNoEntry: false });
    const owner = fresh ? undefined : readRecordWorker(directory);
    const spawn = () => {
      const token = randomUUID();
      const pid = launch(token);
      if (pid) writeRecordWorker(directory, { token, pid, started: Date.now(), running: false }, fresh);
    };
    // Bridge the time between spawn and startup. A running worker's OS lock
    // distinguishes it from a stale reservation even if its PID was recycled.
    if (owner?.running) {
      await withHistoryLock(recordWorkerDir(directory), ws.root, async () => spawn(), 0);
    } else {
      const age = owner ? Date.now() - owner.started : Number.POSITIVE_INFINITY;
      if (!(owner && age >= 0 && age < 30_000 && processAlive(owner.pid))) spawn();
    }
  } catch {
    // A busy worker is already draining. Any launch failure leaves the queue durable.
  }
}

export async function startPendingRecordWorker(ws: Workspace, launch: LaunchRecordWorker): Promise<void> {
  if (!hasPendingRecordVersions(ws)) return;
  const directory = pendingRecordDirectory(ws);
  await withHistoryLock(directory, ws.root, () => launchRecordWorkerLocked(ws, directory, launch));
}

function decodePendingRecordVersion(text: string) {
  const job = JSON.parse(text) as PendingRecordVersion | null;
  if (
    !job ||
    typeof job.file !== "string" ||
    typeof job.bytes !== "string" ||
    typeof job.line !== "string" ||
    typeof job.message !== "string" ||
    !Number.isSafeInteger(job.mode) ||
    job.mode < 0 ||
    !Number.isFinite(new Date(job.time).getTime()) ||
    typeof job.time !== "number"
  )
    throw new KaituError("待存记录的内容无效", "INVALID_RECORD");
  const bytes = Buffer.from(job.bytes, "base64");
  const line = Buffer.from(job.line);
  if (bytes.toString("base64") !== job.bytes || !job.line.endsWith("\n") || !bytes.includes(line))
    throw new KaituError("待存记录的内容无效", "INVALID_RECORD");
  const record = JSON.parse(job.line) as { id?: unknown } | null;
  if (!record || typeof record.id !== "string" || !record.id || job.line.slice(0, -1).includes("\n"))
    throw new KaituError("待存记录的内容无效", "INVALID_RECORD");
  return { job, bytes, line };
}

function canonicalPendingPath(path: string): string {
  for (let parent = path; ; parent = dirname(parent)) {
    try {
      return resolve(fs.realpathSync(parent), relative(parent, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === dirname(parent)) throw error;
    }
  }
}

function quarantinePendingJob(ws: Workspace, path: string): void {
  const inside = (root: string, target: string) => {
    const rel = relative(root, target);
    return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
  };
  try {
    const blocked = [fs.realpathSync(ws.root), ...otherSyncDirectories().map(canonicalPendingPath)];
    const bases = [localStateRoot(), localStateRoot({ ...process.env, KAITU_LOCAL_STATE_DIR: undefined })];
    const folder = bases
      .map((base) => canonicalPendingPath(join(base, "pending-versions-quarantine")))
      .find(
        (candidate) =>
          !isSyncFolderPath(candidate) &&
          !isICloudPath(candidate) &&
          !blocked.some((root) => inside(root, candidate)),
      );
    if (!folder) throw new KaituError("本机状态目录位于同步位置", "OUT_OF_SCOPE");
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const target = join(folder, `${randomUUID()}-${basename(path)}`);
    try {
      fs.renameSync(path, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV" || !fs.lstatSync(path).isFile()) throw error;
      fs.copyFileSync(path, target, fs.constants.COPYFILE_EXCL);
      syncPath(target);
      syncPath(folder, true);
      fs.unlinkSync(path);
    }
    console.warn(`无法读取待存版本，已移至 ${target}`);
  } catch {
    // Leave the original intact if no safe local destination is writable.
    console.warn(`无法隔离待存版本，原件保留在 ${path}`);
  }
}

function syncPath(path: string, directory = false): void {
  // Windows does not support opening an ordinary directory for fsync.
  if (directory && process.platform === "win32") return;
  const fd = fs.openSync(path, directory ? "r" : "r+");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Capture immutable per-command bytes while the short append lock is held. */
export async function queueRecordVersion<T extends { file: string; record: object }>(
  ws: Workspace,
  message: string,
  write: () => T,
  launch?: LaunchRecordWorker,
): Promise<{ entry: T; queued: boolean }> {
  const directory = pendingRecordDirectory(ws);
  return withHistoryLock(directory, ws.root, async () => {
    const result = withSnapshotWrites(ws, () => {
      const entry = write();
      if (!writeScope.getStore()?.files.has(entry.file)) return { entry, queued: false };
      try {
        const path = ws.resolve(entry.file);
        syncPath(path);
        syncPath(dirname(path), true);
        const last = pendingRecordFiles(directory).at(-1);
        const time = Date.now();
        const sequence = Math.max(time, Number(last?.slice(0, 16) ?? 0) + 1);
        const name = join(directory, `${String(sequence).padStart(16, "0")}-${randomUUID()}.json`);
        const job: PendingRecordVersion = {
          file: entry.file,
          line: `${JSON.stringify(entry.record)}\n`,
          bytes: ws.readBytes(entry.file).toString("base64"),
          mode: fs.statSync(path).mode,
          message,
          time,
        };
        fs.writeFileSync(`${name}.tmp`, JSON.stringify(job), { flag: "wx", mode: 0o600, flush: true });
        fs.renameSync(`${name}.tmp`, name);
        syncPath(directory, true);
        syncPath(dirname(directory), true);
        return { entry, queued: true };
      } catch {
        throw new KaituError("记录已写入，无法登记待存版本，请运行 kaitu snapshot", "VERSION_SAVE_FAILED");
      }
    });
    if (launch) await launchRecordWorkerLocked(ws, directory, launch, result.queued);
    return result;
  });
}

export class DeferredSnapshot {
  private readonly dir: string;
  private readonly files = new Map<string, SnapshotFile | undefined>();
  private readonly tokens = new Map<string, symbol>();

  constructor(
    private readonly ws: Workspace,
    private readonly message: string,
    private readonly now: Date,
    writtenFiles: readonly string[],
    captured?: ReadonlyMap<string, SnapshotFile>,
  ) {
    const dir = ws.root;
    this.dir = dir;
    for (const file of new Set(writtenFiles)) {
      if (
        !file ||
        file.includes("\\") ||
        file.split("/").some((part) => !part || [".", "..", ".git"].includes(part))
      )
        throw new KaituError("版本路径必须是工作区内的文件", "BAD_ARGS");
      if (neverTrack(file) || !snapshotFile(ws, file)) continue;
      const path = ws.resolve(file, { internal: true });
      // Keep device-local state outside the workspace history, as in saveSnapshot.
      if (path !== join(dir, file)) continue;
      const saved = captured?.get(file);
      const stat = fs.lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new KaituError("版本路径必须是文件", "BAD_ARGS");
      this.files.set(file, saved ?? (stat ? { bytes: ws.readBytes(file), stat } : undefined));
      const token = invalidated.get(ws)?.get(file);
      if (token) this.tokens.set(file, token);
    }
  }

  get writtenFiles(): readonly string[] {
    return [...this.files.keys()];
  }

  async save(): Promise<string | null> {
    const [version] = await DeferredSnapshot.saveBatch(this.ws, [this]);
    return version ?? null;
  }

  /** Build consecutive commits from immutable per-delivery bytes, then publish the
   * complete chain. Unrelated staged paths are left untouched. */
  static async saveBatch(
    ws: Workspace,
    snapshots: readonly DeferredSnapshot[],
    limit = snapshots.length,
  ): Promise<(string | null)[]> {
    if (!snapshots.length) return [];
    try {
      return await lockHistory(ws, async () => {
        await DeferredSnapshot.drainRecordVersions(ws);
        return DeferredSnapshot.saveLocked(ws, snapshots, limit);
      });
    } catch (error) {
      // The lock itself can fail before the batch starts.
      failedSnapshots.add(ws);
      throw error;
    }
  }

  /** Both queue publication and the empty-check below take the short queue lock. */
  static async runRecordVersionWorker(ws: Workspace, token: string): Promise<void> {
    const directory = pendingRecordDirectory(ws);
    await withHistoryLock(recordWorkerDir(directory), ws.root, async () => {
      const owns = await withHistoryLock(directory, ws.root, async () => {
        const owner = readRecordWorker(directory);
        if (owner?.token !== token || owner.pid !== process.pid) return false;
        writeRecordWorker(directory, { ...owner, running: true });
        return true;
      });
      if (!owns) return;
      const relinquish = () => {
        if (readRecordWorker(directory)?.token === token)
          fs.rmSync(recordWorkerPath(directory), { force: true });
      };
      const seen = new Set<string>();
      try {
        for (;;) {
          await DeferredSnapshot.drainRecordVersions(ws, seen);
          const more = await withHistoryLock(directory, ws.root, async () => {
            if (pendingRecordFiles(directory).some((name) => !seen.has(name))) return true;
            relinquish();
            return false;
          });
          if (!more) return;
        }
      } catch (error) {
        await withHistoryLock(directory, ws.root, async () => relinquish());
        throw error;
      }
    });
  }

  /** Attempt each delivery at most once per pass under the history publisher's lock. */
  static async drainRecordVersions(ws: Workspace, seen = new Set<string>()): Promise<void> {
    if (!hasPendingRecordVersions(ws)) return;
    await lockHistory(ws, async () => {
      const directory = pendingRecordDirectory(ws);
      const names = pendingRecordFiles(directory).filter((name) => !seen.has(name));
      for (let start = 0; start < names.length; start += 32) {
        const repo = { fs: gitFs, dir: ws.root, gitdir: historyDirectory(ws), cache: {} };
        const head = await headOid(ws);
        const headBytes = new Map<string, Buffer>();
        const paths: string[] = [];
        const snapshots: DeferredSnapshot[] = [];
        for (const name of names.slice(start, start + 32)) {
          seen.add(name);
          const path = join(directory, name);
          const metadata = fs.lstatSync(path);
          if (!metadata.isFile()) {
            quarantinePendingJob(ws, path);
            continue;
          }
          const text = fs.readFileSync(path, "utf8");
          let delivery: ReturnType<typeof decodePendingRecordVersion>;
          let snapshot: DeferredSnapshot;
          try {
            delivery = decodePendingRecordVersion(text);
            const { job, bytes } = delivery;
            const stat = Object.assign(metadata, {
              mode: job.mode,
              size: bytes.length,
              mtime: new Date(0),
              ctime: new Date(0),
              mtimeMs: 0,
              ctimeMs: 0,
            });
            const captured = new Map([[job.file, { bytes, stat }]]);
            snapshot = new DeferredSnapshot(ws, job.message, new Date(job.time), [job.file], captured);
          } catch (error) {
            if (
              !(error instanceof SyntaxError) &&
              !(
                error instanceof KaituError &&
                ["BAD_ARGS", "INVALID_RECORD", "OUT_OF_SCOPE"].includes(error.code)
              )
            )
              throw error;
            quarantinePendingJob(ws, path);
            continue;
          }
          if (!snapshot.writtenFiles.length) {
            fs.unlinkSync(path);
            continue;
          }
          const { job, line } = delivery;
          if (head && !headBytes.has(job.file)) {
            try {
              headBytes.set(
                job.file,
                Buffer.from((await git.readBlob({ ...repo, oid: head, filepath: job.file })).blob),
              );
            } catch (error) {
              if (!(error instanceof git.Errors.NotFoundError)) throw error;
              headBytes.set(job.file, Buffer.alloc(0));
            }
          }
          // A crash can happen after publishing HEAD and before removing the pending file.
          if (headBytes.get(job.file)?.includes(line)) {
            fs.unlinkSync(path);
            continue;
          }
          snapshots.push(snapshot);
          paths.push(path);
        }
        if (!snapshots.length) continue;
        refreshOverview(ws);
        const tail = snapshots.at(-1);
        if (tail && ws.exists("OVERVIEW.md")) {
          const overview = new DeferredSnapshot(ws, "", new Date(), ["OVERVIEW.md"]);
          const data = overview.files.get("OVERVIEW.md");
          if (data) tail.files.set("OVERVIEW.md", data);
        }
        await DeferredSnapshot.saveLocked(ws, snapshots, snapshots.length);
        // A successful no-op (unchanged tree or ignored path) is terminal as well.
        for (const path of paths) fs.unlinkSync(path);
      }
    });
  }

  private static async saveLocked(
    ws: Workspace,
    snapshots: readonly DeferredSnapshot[],
    limit: number,
  ): Promise<(string | null)[]> {
    const dir = ws.root;

    try {
      await ensureHistory(ws);
      const cache = {};
      const repo = { fs: gitFs, dir, gitdir: historyDirectory(ws), cache };
      const initial = await headOid(ws);
      const objects = new SnapshotObjects(repo);
      let parent = initial;
      let tree = parent ? (await git.readCommit({ ...repo, oid: parent })).commit.tree : null;
      const tracked = new Set(await git.listFiles(repo));
      const staged = new Map<string, { data: SnapshotFile; oid: string } | undefined>();
      const versions: (string | null)[] = [];
      const checked = new Map<string, symbol>();
      for (const snapshot of snapshots) {
        if (versions.length >= limit) break;
        if (snapshot.ws !== ws || snapshot.dir !== dir) throw new KaituError("资料位置已变化", "CONFLICT");
        const leaves = new Map<string, TreeEntry>();
        const paths: string[] = [];
        for (const [file, data] of snapshot.files) {
          if (!tracked.has(file) && (!data || (await git.isIgnored({ ...repo, filepath: file })))) continue;
          paths.push(file);
          const token = snapshot.tokens.get(file);
          if (token) checked.set(file, token);
          else checked.delete(file);
          if (data) {
            const oid = objects.write("blob", data.bytes);
            leaves.set(file, {
              path: basename(file),
              mode: data.stat.mode & 0o100 ? "100755" : "100644",
              type: "blob",
              oid,
            });
            staged.set(file, { data, oid });
            tracked.add(file);
          } else {
            staged.set(file, undefined);
            tracked.delete(file);
          }
        }
        const next = paths.length ? await updateWrittenTree(ws, tree, paths, cache, leaves, objects) : tree;
        // Dispatch a few deliveries together without filling the fs/zlib queue
        // with an entire inbox. Immutable objects are all durable before HEAD moves.
        if (versions.length % 4 === 3) await objects.drain();
        if (!next || next === tree) {
          versions.push(null);
          continue;
        }
        const author = {
          ...AUTHOR,
          timestamp: Math.floor(snapshot.now.getTime() / 1000),
          timezoneOffset: snapshot.now.getTimezoneOffset(),
        };
        parent = await git.writeCommit({
          ...repo,
          commit: {
            tree: next,
            parent: parent ? [parent] : [],
            message: snapshot.message,
            author,
            committer: author,
          },
        });
        versions.push(parent);
        tree = next;
      }
      await objects.drain();
      if ((await headOid(ws)) !== initial) throw new KaituError("版本已变化", "CONFLICT");
      const additions = new Map<string, SnapshotFile>();
      const removals: string[] = [];
      // The captured blobs use the original bytes, even if a user enabled CRLF conversion.
      const convert = (await git.getConfig({ ...repo, path: "core.autocrlf" })) === "true";
      for (const [file, entry] of staged) {
        if (!entry) removals.push(file);
        else if (convert)
          await git.updateIndex({
            ...repo,
            filepath: file,
            oid: entry.oid,
            mode: entry.data.stat.mode & 0o100 ? 0o100755 : 0o100644,
            add: true,
          });
        else additions.set(join(dir, file), entry.data);
      }
      if (additions.size) {
        // The next inbox item may already have changed or removed the live path.
        // Git stages only the final captured image for each path in this batch.
        const readFile = (async (...args: Parameters<typeof fs.promises.readFile>) => {
          const data = additions.get(resolve(String(args[0])));
          return data ? data.bytes : fs.promises.readFile(...args);
        }) as typeof fs.promises.readFile;
        const lstat = (async (...args: Parameters<typeof fs.promises.lstat>) =>
          additions.get(resolve(String(args[0])))?.stat ??
          fs.promises.lstat(...args)) as typeof fs.promises.lstat;
        await git.add({
          ...repo,
          fs: { ...gitFs, promises: { ...gitFs.promises, readFile, lstat } },
          force: true,
          filepath: [...additions.keys()].map((p) => relative(dir, p).split(sep).join("/")),
        });
      }
      if (removals.length) await git.remove({ ...repo, filepath: removals });
      if (parent && parent !== initial) {
        if ((await headOid(ws)) !== initial) throw new KaituError("版本已变化", "CONFLICT");
        // Use the ordinary commit publisher for the tip, including its check for an
        // unmerged index. The preceding commits are already linked as its parents.
        const { commit } = await git.readCommit({ ...repo, oid: parent });
        versions[versions.lastIndexOf(parent)] = await git.commit({ ...repo, ...commit });
        savedRoots.delete(ws);
        // A later user write has its own invalidation token and remains dirty.
        clearInvalidated(ws, checked);
      }
      return versions;
    } catch (error) {
      failedSnapshots.add(ws);
      throw error;
    }
  }
}

/** 常驻进程里存版本交给后台；返回的函数恢复此前的调度。 */
export function deferSnapshots(ws: Workspace, schedule: ScheduleSnapshot): () => void {
  const previous = deferred.get(ws);
  deferred.set(ws, schedule);
  return () => {
    if (previous) deferred.set(ws, previous);
    else deferred.delete(ws);
  };
}

/** 把工作区当前状态记为一个版本；没有改动时返回 null。 */
const batchDepth = new WeakMap<Workspace, number>();

export async function batchSnapshot<T>(
  ws: Workspace,
  message: string | (() => string),
  operation: () => Promise<T>,
): Promise<T> {
  batchDepth.set(ws, (batchDepth.get(ws) ?? 0) + 1);
  let result: T;
  try {
    result = await batchOverview(ws, operation);
  } finally {
    batchDepth.set(ws, (batchDepth.get(ws) ?? 1) - 1);
  }
  await snapshot(ws, typeof message === "function" ? message() : message);
  return result;
}

export async function snapshot(
  ws: Workspace,
  message: string,
  now = new Date(),
  options: Pick<SnapshotOptions, "writtenFiles"> = {},
): Promise<string | null> {
  const scope = writeScope.getStore();
  return scheduleSnapshot(
    ws,
    message,
    now,
    !options.writtenFiles && scope?.ws === ws ? { writtenFiles: [...scope.files] } : options,
  );
}

async function scheduleSnapshot(
  ws: Workspace,
  message: string,
  now = new Date(),
  options: SnapshotOptions = {},
): Promise<string | null> {
  if (batchDepth.get(ws)) return null;
  const schedule = deferred.get(ws);
  if (!schedule) return snapshotNow(ws, message, now, options);
  schedule(
    message,
    options.writtenFiles ? new DeferredSnapshot(ws, message, now, options.writtenFiles) : undefined,
  );
  return null;
}

type SnapshotMessage = string | ((files: readonly string[], hasPendingFiles: boolean) => string | null);

function unavailableHistoryWrite(error: unknown): boolean {
  if (error instanceof git.Errors.MultipleGitError)
    return error.errors.length > 0 && error.errors.every(unavailableHistoryWrite);
  // EBUSY: another Kaitu process held the history lock past its wait limit.
  return ["EPERM", "EACCES", "EROFS", "ENOSPC", "EBUSY"].includes(
    (error as NodeJS.ErrnoException | undefined)?.code ?? "",
  );
}

const indexTrees = new WeakMap<
  Workspace,
  { root: string; entries: Map<string, { content: string; oid: string }> }
>();

/** Git 树对象不可变；完整读取当前索引，只让变化的目录重新生成对象。 */
async function indexTree(ws: Workspace, cache: object, checkpointHead?: string): Promise<string> {
  const previous = indexTrees.get(ws);
  const entries = new Map<string, { content: string; oid: string }>();
  const dir = ws.root;
  const gitdir = historyDirectory(ws);
  const root = await git.walk({
    fs: gitFs,
    dir,
    gitdir,
    cache,
    // A freshly opened owner has no in-memory tree cache yet. Its full status walk already
    // read HEAD's immutable trees; retain equal subtrees without rewriting every directory.
    trees:
      checkpointHead && previous?.root !== dir
        ? [git.STAGE(), git.TREE({ ref: checkpointHead })]
        : [git.STAGE()],
    map: async (file, [stage, prior]) => {
      if (!stage) return { deleted: true };
      const priorOid = await prior?.oid();
      const priorMode = (await prior?.mode())?.toString(8);
      const type = await stage.type();
      return {
        file,
        path: basename(file),
        priorOid,
        priorMode,
        mode: type === "tree" ? "040000" : (await stage.mode()).toString(8),
        type,
        oid: type === "tree" ? "" : await stage.oid(),
      };
    },
    reduce: async (parent, children) => {
      if (parent.deleted || parent.type !== "tree") return parent;
      const tree: TreeEntry[] = children
        .filter((child) => !child.deleted)
        .map(({ path, mode, type, oid }) => ({ path, mode, type, oid }));
      const content = JSON.stringify(tree);
      const cached = previous?.root === dir ? previous.entries.get(parent.file) : undefined;
      const sameHeadTree =
        parent.priorMode === "40000" &&
        children.every(
          (child) =>
            !child.deleted &&
            child.priorOid === child.oid &&
            Number.parseInt(child.mode, 8) === Number.parseInt(child.priorMode ?? "", 8),
        );
      const oid =
        cached?.content === content
          ? cached.oid
          : sameHeadTree
            ? parent.priorOid
            : await git.writeTree({ fs: gitFs, dir, gitdir, tree });
      entries.set(parent.file, { content, oid });
      return { ...parent, oid };
    },
  });
  indexTrees.set(ws, { root: dir, entries });
  return root.oid;
}

/** Rebuild only the named leaves and their ancestors. Unrelated staged entries stay out of the commit. */
async function writtenTree(ws: Workspace, head: string | null, files: readonly string[], cache: object) {
  const dir = ws.root;
  const gitdir = historyDirectory(ws);
  const selected = new Set(files);
  const ancestors = new Set(["."]);
  for (const file of files) {
    for (let slash = file.indexOf("/"); slash >= 0; slash = file.indexOf("/", slash + 1))
      ancestors.add(file.slice(0, slash));
  }
  const leaves = new Map<string, TreeEntry>();
  await git.walk({
    fs: gitFs,
    dir,
    gitdir,
    cache,
    trees: [git.STAGE()],
    map: async (file, [entry]) => {
      if (ancestors.has(file)) return;
      if (entry && selected.has(file)) {
        const type = await entry.type();
        if (type !== "blob") throw new KaituError("版本路径必须是文件", "BAD_ARGS");
        leaves.set(file, {
          path: basename(file),
          type,
          mode: (await entry.mode()).toString(8),
          oid: await entry.oid(),
        });
      }
      return null;
    },
  });
  return updateWrittenTree(ws, head, files, cache, leaves);
}

async function updateWrittenTree(
  ws: Workspace,
  head: string | null,
  files: readonly string[],
  cache: object,
  leaves: ReadonlyMap<string, TreeEntry>,
  objects?: SnapshotObjects,
) {
  const dir = ws.root;
  const gitdir = historyDirectory(ws);
  async function update(
    prefix: string,
    previous: string | undefined,
    paths: readonly string[],
  ): Promise<string | undefined> {
    const prior = previous
      ? objects
        ? await objects.readTree(previous)
        : (await git.readTree({ fs, dir, gitdir, oid: previous, cache })).tree
      : [];
    const entries = new Map(prior.map((entry) => [entry.path, entry]));
    const directories = new Map<string, string[]>();
    for (const file of paths) {
      const rel = file.slice(prefix.length);
      const slash = rel.indexOf("/");
      if (slash < 0) {
        const leaf = leaves.get(file);
        if (leaf) entries.set(rel, leaf);
        else entries.delete(rel);
      } else {
        const name = rel.slice(0, slash);
        const group = directories.get(name) ?? [];
        group.push(file);
        directories.set(name, group);
      }
    }
    for (const [name, group] of directories) {
      const old = entries.get(name);
      const oid = await update(`${prefix}${name}/`, old?.type === "tree" ? old.oid : undefined, group);
      if (oid) entries.set(name, { path: name, mode: "040000", type: "tree", oid });
      else entries.delete(name);
    }
    if (prefix && !entries.size) return;
    const tree = [...entries.values()];
    return objects ? objects.writeTree(tree) : git.writeTree({ fs: gitFs, dir, gitdir, tree });
  }
  return (await update("", head ?? undefined, files)) as string;
}

/** File and directory observations between the two checkpoints of a move or restore. */
export class RenameHistory {
  private files = new Map<string, string>();
  private dirs = new Map<string, string[]>();
  private dirIds = new Map<string, string>();
  head?: string;
  index?: string;
  exclude?: string;

  constructor(readonly source: string) {}

  private stamp(stat: fs.Stats) {
    return [stat.dev, stat.ino, stat.mode, stat.size, stat.ctimeMs, stat.mtimeMs].join(":");
  }

  observe<
    T extends { promises: { readdir(path: string): Promise<string[]>; lstat: typeof fs.promises.lstat } },
  >(io: T): T {
    const dir = this.source;
    const name = (path: string) => relative(dir, path).split(sep).join("/");
    const worktree = (file: string) =>
      file !== ".." &&
      !file.startsWith("../") &&
      !isAbsolute(file) &&
      !file.split("/").includes(".git") &&
      !neverTrack(file) &&
      !neverTrack(`${file}/`);
    // Observe exactly the paths Git reads. Don't walk ignored/private folders or copy file data.
    return {
      ...io,
      promises: {
        ...io.promises,
        readdir: async (path: string) => {
          const names = await io.promises.readdir(path);
          const file = name(path);
          if (worktree(file)) this.dirs.set(file, [...names].sort());
          return names;
        },
        lstat: (async (path: string) => {
          const stat = await io.promises.lstat(path);
          const file = name(path);
          if (worktree(file)) {
            if (stat.isDirectory()) this.dirIds.set(file, `${stat.dev}:${stat.ino}`);
            else this.files.set(file, this.stamp(stat));
          }
          return stat;
        }) as typeof fs.promises.lstat,
      },
    };
  }

  changes(root: string): string[] | undefined {
    if (!this.dirs.has("") || !this.dirIds.has("")) return;
    // Watchers are stopped during a move, so known app writes alone are insufficient.
    // New/removed entries, ignore rule changes or an unreadable path need a full Git walk.
    try {
      for (const [dir, names] of this.dirs) {
        // Parents were observed before their children. Never traverse a replaced directory/symlink.
        const meta = fs.lstatSync(join(root, dir));
        if (!meta.isDirectory() || this.dirIds.get(dir) !== `${meta.dev}:${meta.ino}`) return;
        const current = fs
          .readdirSync(join(root, dir))
          .filter((name) => !name.endsWith(".tmp"))
          .sort();
        if (names.length !== current.length || names.some((name, i) => name !== current[i])) return;
      }
      const changed: string[] = [];
      for (const [file, stamp] of this.files) {
        if (stamp === this.stamp(fs.lstatSync(join(root, file)))) continue;
        if (basename(file) === ".gitignore") return;
        changed.push(file);
      }
      return changed;
    } catch {
      return;
    }
  }
}

function markCheckpoint(witness: RenameHistory, ws: Workspace, head: string): void {
  witness.head = head;
  witness.index = projectionFingerprint(join(historyDirectory(ws), "index"));
  witness.exclude = projectionFingerprint(historyExcludeFile(ws));
}

type SnapshotOptions = {
  /** Exact workspace-relative file names owned by this operation. Other pending edits stay on disk. */
  writtenFiles?: readonly string[];
  changedOnly?: boolean;
  checkpoint?: boolean;
  rename?: RenameHistory;
  restoredFrom?: RenameHistory;
};

/** 立刻存版本；可用本次盘点生成说明，返回 null 则跳过本次提交。 */
export async function snapshotNow(
  ws: Workspace,
  message: SnapshotMessage,
  now = new Date(),
  options: SnapshotOptions = {},
): Promise<string | null> {
  try {
    const refreshed = refreshOverview(ws, now);
    const version = await saveSnapshot(
      ws,
      message,
      now,
      options.writtenFiles
        ? { ...options, writtenFiles: [...new Set([...options.writtenFiles, ...refreshed])] }
        : options,
    );
    if (version || (failedSnapshots.has(ws) && !(await pendingWorkspaceFiles(ws)).length))
      failedSnapshots.delete(ws);
    return version;
  } catch (error) {
    failedSnapshots.add(ws);
    if (error instanceof KaituError && error.code === "CLOUD_UNAVAILABLE") return null;
    if (!unavailableHistoryWrite(error)) throw error;
    console.warn("数据已保存，版本稍后由开图补存（运行 kaitu ui 或 kaitu snapshot）");
    return null;
  }
}

async function saveSnapshot(
  ws: Workspace,
  message: SnapshotMessage,
  now: Date,
  options: SnapshotOptions = {},
): Promise<string | null> {
  return lockHistory(ws, async () => {
    await DeferredSnapshot.drainRecordVersions(ws);
    return saveSnapshotLocked(ws, message, now, options);
  });
}

async function saveSnapshotLocked(
  ws: Workspace,
  message: SnapshotMessage,
  now: Date,
  options: SnapshotOptions,
): Promise<string | null> {
  await ensureHistory(ws);
  const dir = ws.root;
  const io = historyFs(ws);
  // 本轮共享 Git 对象与索引解析，不跨版本缓存工作区状态。
  const cache = {};
  const head = await headOid(ws);
  const saved = savedRoots.get(ws);
  const rename = options.rename;
  const destination =
    rename &&
    rename.source !== dir &&
    rename.head === head &&
    head &&
    rename.index !== "missing" &&
    rename.index === projectionFingerprint(join(historyDirectory(ws), "index")) &&
    rename.exclude === projectionFingerprint(historyExcludeFile(ws))
      ? rename
      : undefined;
  const renameChanges = destination?.changes(dir);
  const current = saved?.root === ws.root && saved.oid === head;
  const previousTree = indexTrees.get(ws);
  if (destination && previousTree?.root === destination.source && saved?.oid === head)
    previousTree.root = dir;
  else if (!current) indexTrees.delete(ws);
  const changedFiles = new Map(invalidated.get(ws));
  // A CLI restore has no watcher. Observe the complete safety snapshot, then check
  // its directory membership and disk metadata again before narrowing the second scan.
  const witness = options.restoredFrom;
  const restoredPaths =
    witness &&
    current &&
    witness.source === dir &&
    witness.head === head &&
    witness.index !== "missing" &&
    witness.index === projectionFingerprint(join(historyDirectory(ws), "index")) &&
    witness.exclude === projectionFingerprint(historyExcludeFile(ws))
      ? witness.changes(dir)
      : undefined;
  for (const file of restoredPaths ?? []) {
    if (!changedFiles.has(file)) changedFiles.set(file, Symbol());
  }
  if (rename && rename.source !== dir) {
    for (const file of renameChanges ?? ["."]) changedFiles.set(file, Symbol());
  }
  // 只供已建立文件监听的后台保存使用。入口写入和监听共用失效记录；启动、
  // 换目录、未知事件和 ignore 规则变化仍完整盘点。恢复等边界调用保持默认。
  const knownPaths = [...changedFiles.keys()].every(
    (file) =>
      file !== "工作区" &&
      file !== "." &&
      !file.startsWith("../") &&
      !isAbsolute(file) &&
      file.split("/").at(-1) !== ".gitignore",
  );
  const filepaths =
    (options.changedOnly || restoredPaths) && current && changedFiles.size && knownPaths
      ? [...changedFiles.keys(), "OVERVIEW.md"]
      : undefined;
  const statusFs = historyFs(ws, changedFiles, rename?.source === dir ? rename : undefined);
  const written = options.writtenFiles;
  if (written) {
    for (const file of written) {
      if (
        !file ||
        file.includes("\\") ||
        file.split("/").some((part) => !part || [".", "..", ".git"].includes(part))
      )
        throw new KaituError("版本路径必须是工作区内的文件", "BAD_ARGS");
      ws.resolve(file, { internal: true });
      if (fs.lstatSync(join(dir, file), { throwIfNoEntry: false })?.isDirectory())
        throw new KaituError("版本路径必须是文件", "BAD_ARGS");
    }
  }
  const sizes = !head && !rename && !written ? new Map<string, number>() : undefined;
  const matrix = written
    ? written.length
      ? await git.statusMatrix({
          fs: historyFs(ws, new Map(written.map((file) => [file, Symbol()]))),
          dir,
          gitdir: historyDirectory(ws),
          cache,
          refresh: false,
          filepaths: [...written],
          filter: (file) => written.includes(file) && snapshotFile(ws, file),
        })
      : []
    : ((filepaths && (await changedStatus(ws, filepaths, statusFs, cache))) ??
      (await git.statusMatrix({
        cache,
        fs: sizes ? firstSnapshotFs(statusFs, sizes) : statusFs,
        ...(renameChanges && knownPaths
          ? { filepaths: [...new Set([...renameChanges, ...changedFiles.keys(), "OVERVIEW.md"])] }
          : {}),
        refresh: !changedFiles.size,
        dir,
        gitdir: historyDirectory(ws),
        filter: (file) => snapshotFile(ws, file),
      })));
  let description: string;
  if (typeof message === "function") {
    const files = pendingFiles(matrix);
    // 同一份状态查询：显式原文保存也要区分实际待存内容与已经落入上一版本的 no-op。
    const result = message(files, files.length > 0 || pendingFiles(matrix, true).length > 0);
    if (result === null) {
      // 暂不提交的外部收件箱仍是脏文件，下次显式保存原文时要一并入版本。
      if (!pendingFiles(matrix, true).length) {
        clearInvalidated(ws, changedFiles);
        savedRoots.set(ws, { root: ws.root, oid: head });
      }
      return null;
    }
    description = result;
  } else description = message;
  const additions: string[] = [];
  const removals: string[] = [];
  for (const [filepath, head, workdir, stage] of matrix) {
    if (neverTrack(filepath)) {
      if (head !== 0 || stage !== 0) {
        removals.push(filepath);
      }
      continue;
    }
    if (head === 1 && workdir === 1 && stage === 1) continue;
    if (workdir === 0) removals.push(filepath);
    else additions.push(filepath);
  }
  const unchanged = !additions.length && !removals.length;
  if (unchanged && !options.checkpoint) {
    if (rename?.source === dir && head) markCheckpoint(rename, ws, head);
    if (written) return null;
    clearInvalidated(ws, changedFiles);
    savedRoots.set(ws, { root: ws.root, oid: head });
    return null;
  }
  if (removals.length)
    await git.remove({ fs: gitFs, dir, gitdir: historyDirectory(ws), filepath: removals, cache });
  // Each add rewrites the complete index. A fresh index can group more small files,
  // while large attachments keep their own batch and open file counts stay bounded.
  const stageFs = sizes ? firstSnapshotFs(io) : io;
  const maxFiles = sizes ? 128 : 32;
  const maxBytes = 8 * 1024 * 1024;
  for (let start = 0; start < additions.length; ) {
    let end = start;
    let bytes = 0;
    while (end < additions.length && end - start < maxFiles) {
      const size = sizes ? (sizes.get(resolve(dir, additions[end] as string)) ?? maxBytes) : 0;
      if (end > start && bytes + size > maxBytes) break;
      bytes += size;
      end++;
    }
    await git.add({
      fs: stageFs,
      dir,
      gitdir: historyDirectory(ws),
      filepath: additions.slice(start, end),
      cache,
    });
    start = end;
  }
  const timestamp = Math.floor(now.getTime() / 1000);
  const oid = await git.commit({
    cache,
    fs: gitFs,
    dir,
    gitdir: historyDirectory(ws),
    tree:
      unchanged && head
        ? (await git.readCommit({ fs, dir, gitdir: historyDirectory(ws), oid: head, cache })).commit.tree
        : written
          ? await writtenTree(ws, head, [...additions, ...removals], cache)
          : await indexTree(ws, cache, options.checkpoint ? (head ?? undefined) : undefined),
    message: description,
    author: { ...AUTHOR, timestamp, timezoneOffset: now.getTimezoneOffset() },
  });
  if (rename?.source === dir) markCheckpoint(rename, ws, oid);
  if (written) {
    savedRoots.delete(ws);
    clearInvalidated(ws, new Map([...changedFiles].filter(([file]) => written.includes(file))));
    return oid;
  }
  clearInvalidated(ws, changedFiles);
  savedRoots.set(ws, { root: ws.root, oid });
  return oid;
}

export interface Version {
  oid: string;
  short: string;
  message: string;
  /** 用户时区的 ISO 8601 */
  time: string;
}

/** 版本列表只在 HEAD 变化时改变：按 HEAD、条数、路径和时区缓存，不必每次重读提交对象。 */
const logs = new WeakMap<
  Workspace,
  Map<string, { versions: readonly Version[]; manifest: ProjectionManifest }>
>();
const logInputs = new WeakMap<Workspace, { root: string; manifest: ProjectionManifest }>();
export function historyReadInputs(ws: Workspace): ProjectionManifest | undefined {
  const input = logInputs.get(ws);
  return input?.root === ws.root ? input.manifest : undefined;
}
function historyObjectFs(root: string) {
  // Linked Git objects are discovered one at a time. Read small loose objects in
  // short slices while keeping the library's object validation and packed reader.
  const objects = join(root, "objects") + sep;
  let sliceStart = performance.now();
  const readFile = (async (path, options) => {
    if (
      typeof path !== "string" ||
      !resolve(path).startsWith(objects) ||
      !/[\\/][a-f0-9]{2}[\\/][a-f0-9]{38}$/.test(path)
    )
      return fs.promises.readFile(path, options);
    // Large objects (including packed data and media) still use asynchronous disk I/O.
    if ((fs.statSync(path, { throwIfNoEntry: false })?.size ?? Number.POSITIVE_INFINITY) > 64 * 1024)
      return fs.promises.readFile(path, options);
    if (performance.now() - sliceStart > 8) {
      await new Promise<void>((done) => setImmediate(done));
      sliceStart = performance.now();
    }
    return fs.readFileSync(path, options as BufferEncoding);
  }) as typeof fs.promises.readFile;
  return { ...fs, promises: { ...fs.promises, readFile } };
}

function observeHistoryReads(root: string, paths: Map<string, string>) {
  const { promises } = historyObjectFs(root);
  for (const name of ["readFile", "lstat", "stat", "readdir"] as const) {
    const method = promises[name];
    Object.assign(promises, {
      [name]: (...args: unknown[]) => {
        // isomorphic-git may mix '/' with native separators on Windows.
        if (typeof args[0] === "string") {
          const path = resolve(args[0]);
          if (!paths.has(path) || paths.get(path)?.startsWith("access:"))
            paths.set(path, projectionFingerprint(path));
          // Parent replacement/permissions matter, but unrelated blobs in a fanout directory do not.
          for (
            let parent = dirname(path);
            parent === root || parent.startsWith(`${root}${sep}`);
            parent = dirname(parent)
          ) {
            if (paths.has(parent)) break;
            paths.set(parent, projectionAccessFingerprint(parent));
            if (parent === root) break;
          }
        }
        return Reflect.apply(method, fs.promises, args);
      },
    });
  }
  return { ...fs, promises };
}

/** 版本列表，新的在前；给了 path 只列改动过它的版本。 */
export async function history(
  ws: Workspace,
  opts: { path?: string; limit?: number; before?: string } = {},
): Promise<Version[]> {
  const directory = historyDirectory(ws);
  const paths = new Map([[directory, projectionAccessFingerprint(directory)]]);
  const io = observeHistoryReads(directory, paths);
  const head = hasHistory(ws) ? await headOid(ws, io) : null;
  if (!head) {
    logInputs.set(ws, { root: ws.root, manifest: [...paths] });
    return [];
  }
  const filepath = opts.path?.replace(/\/+$/, "") || undefined;
  // A page continues from its last returned commit, even if more versions arrive.
  const before = opts.before;
  if (before !== undefined && !/^[a-f0-9]{40}$/.test(before))
    throw new KaituError("版本游标必须是完整的版本 ID", "BAD_ARGS");
  const key = `${ws.root}\0${before ?? head}\0${before === undefined ? "first" : "before"}\0${opts.limit ?? ""}\0${filepath ?? ""}\0${ws.timeZone()}`;
  const cached = logs.get(ws)?.get(key);
  if (cached) {
    try {
      if (projectionUnchanged({ root: ws.root, state: dirname(historyDirectory(ws)) }, cached.manifest)) {
        logInputs.set(ws, { root: ws.root, manifest: [...new Map([...cached.manifest, ...paths])] });
        return [...cached.versions];
      }
    } catch {
      /* Re-run the established reader so permission/corruption errors are preserved. */
    }
  }
  const versions = await readLog(ws, filepath, opts.limit, io, before);
  const map =
    logs.get(ws) ?? new Map<string, { versions: readonly Version[]; manifest: ProjectionManifest }>();
  if (map.size > 20) map.clear();
  const manifest: ProjectionManifest = [...paths];
  map.set(key, { versions: Object.freeze(versions.map((version) => Object.freeze(version))), manifest });
  logs.set(ws, map);
  logInputs.set(ws, { root: ws.root, manifest });
  return versions;
}

async function readLog(
  ws: Workspace,
  filepath: string | undefined,
  limit: number | undefined,
  io = fs,
  before?: string,
): Promise<Version[]> {
  let entries: Awaited<ReturnType<typeof git.log>>;
  try {
    entries = await git.log({
      fs: io,
      dir: ws.root,
      gitdir: historyDirectory(ws),
      ref: before ?? "HEAD",
      depth: before && limit !== undefined ? limit + 1 : limit,
      filepath,
    });
    if (before && entries[0]?.oid === before) entries.shift();
    if (limit !== undefined) entries = entries.slice(0, limit);
  } catch (e) {
    if ((e as { code?: string }).code === "NotFoundError") return [];
    throw e;
  }
  const tz = ws.timeZone();
  return entries.map((e) => ({
    oid: e.oid,
    short: e.oid.slice(0, 7),
    message: e.commit.message.trim(),
    time: isoInZone(new Date(e.commit.author.timestamp * 1000), tz),
  }));
}

async function resolveVersion(ws: Workspace, version: string): Promise<string> {
  try {
    return await git.expandOid({ fs, dir: ws.root, gitdir: historyDirectory(ws), oid: version });
  } catch {
    throw new KaituError(`找不到版本 ${version}`, "NOT_FOUND");
  }
}

async function restoreFiles(
  ws: Workspace,
  oid: string,
  prefix: string,
  cache: object,
  trees: Map<string, TreeEntry[]>,
) {
  const files = new Map<string, string>();
  const gitdir = historyDirectory(ws);
  async function walk(treeOid: string, directory: string): Promise<void> {
    let tree = trees.get(treeOid);
    if (!tree) {
      ({ tree } = await git.readTree({ fs, dir: ws.root, gitdir, oid: treeOid, cache }));
      trees.set(treeOid, tree);
    }
    for (const entry of tree) {
      const file = directory + entry.path;
      const selected = !prefix || file === prefix || file.startsWith(`${prefix}/`);
      if (entry.type === "tree") {
        if (selected || prefix.startsWith(`${file}/`)) await walk(entry.oid, `${file}/`);
      } else if (selected) files.set(file, entry.oid);
    }
  }
  await walk(oid, "");
  return files;
}

/**
 * 恢复到某个版本（整个工作区或其中一个路径）。
 * 先把当前状态存一个版本，再改写文件并生成「恢复」版本，所以恢复本身也能撤销。
 */
export async function restore(
  ws: Workspace,
  version: string,
  opts: { path?: string; now?: Date } = {},
): Promise<{ oid: string | null; changed: number }> {
  if (!hasHistory(ws)) throw new KaituError("工作区还没有版本历史", "NO_HISTORY");
  const target = await resolveVersion(ws, version);
  const prefix = (opts.path ?? "").replace(/^\.\/?/, "").replace(/\/+$/, "");
  const dir = ws.root;
  const head = await headOid(ws);
  const cache = {};
  const trees = new Map<string, TreeEntry[]>();
  const targetFiles = await restoreFiles(ws, target, prefix, cache, trees);
  let currentFiles =
    head === target
      ? targetFiles
      : head
        ? await restoreFiles(ws, head, prefix, cache, trees)
        : new Map<string, string>();
  if (prefix && !targetFiles.size && !currentFiles.size) {
    throw new KaituError(`版本 ${version.slice(0, 7)} 中没有 ${prefix}`, "NOT_FOUND");
  }

  const unavailable = [...new Set([...targetFiles.keys(), ...currentFiles.keys()])].filter(
    (file) =>
      !neverTrack(file) &&
      !ws.conflictCopy(file) &&
      !["OVERVIEW.md", "AGENT-README.md", "ORGANIZER.md"].includes(file) &&
      ws.isUnavailable(file),
  );
  if (unavailable.length)
    throw new KaituError(`还没从云盘下载：${unavailable.join("、")}`, "CLOUD_UNAVAILABLE");
  const witness = deferred.has(ws) || batchDepth.get(ws) ? undefined : new RenameHistory(dir);
  await saveSnapshot(ws, "恢复前自动保存", opts.now ?? new Date(), { rename: witness });
  const savedHead = await headOid(ws);
  if (savedHead && savedHead !== head) currentFiles = await restoreFiles(ws, savedHead, prefix, cache, trees);

  let changed = 0;
  for (const f of currentFiles.keys()) {
    if (!ws.conflictCopy(f) && !targetFiles.has(f) && !neverTrack(f)) {
      fs.rmSync(ws.resolve(f, { internal: true }), { force: true });
      invalidateHistoryFile(ws, f);
      changed++;
    }
  }
  const gitdir = historyDirectory(ws);
  const io = historyObjectFs(gitdir);
  let sliceStart = performance.now();
  for (const [f, oid] of targetFiles) {
    if (performance.now() - sliceStart > 8) {
      await new Promise<void>((done) => setImmediate(done));
      sliceStart = performance.now();
    }
    if (ws.conflictCopy(f) || neverTrack(f) || ["OVERVIEW.md", "AGENT-README.md", "ORGANIZER.md"].includes(f))
      continue;
    const abs = ws.resolve(f, { internal: true });
    const disk = fs.existsSync(abs) ? fs.readFileSync(abs) : undefined;
    // Verify the working bytes against Git's blob identity, including any edits since the safety snapshot.
    const matches =
      disk && createHash("sha1").update(`blob ${disk.length}\0`).update(disk).digest("hex") === oid;
    const blob = matches ? disk : (await git.readBlob({ fs: io, dir, gitdir, oid, cache })).blob;
    if (quarantineBankContent(ws, f, blob)) {
      fs.rmSync(ws.resolve(f), { force: true });
      invalidateHistoryFile(ws, f);
      continue;
    }
    if (matches) continue;
    if (f === ".kaitu/config.json") {
      const current = ws.readJson<{ state_dir?: string }>(f);
      const config = JSON.parse(Buffer.from(blob).toString("utf8"));
      if (current.state_dir) config.state_dir = current.state_dir;
      else config.state_dir = undefined;
      ws.writeJson(f, config, { internal: true });
    } else ws.writeText(f, blob, { internal: true });
    changed++;
  }

  const { commit } = await git.readCommit({ fs, dir, gitdir: historyDirectory(ws), oid: target });
  const what = prefix ? `${prefix} ` : "";
  const oid = await scheduleSnapshot(
    ws,
    `恢复${what}到版本 ${target.slice(0, 7)}（${commit.message.trim()}）`,
    opts.now,
    { restoredFrom: witness },
  );
  return { oid, changed };
}

export async function isTracked(ws: Workspace, path: string): Promise<boolean> {
  const head = await headOid(ws);
  if (!head) return false;
  // The committed tree is immutable. Follow just the named path at this HEAD, without
  // reading the contents of a potentially private blob or walking unrelated notes.
  const parts = path.split("/");
  let oid = head;
  const gitdir = historyDirectory(ws);
  for (const [i, part] of parts.entries()) {
    const { tree } = await git.readTree({ fs, dir: ws.root, gitdir, oid });
    const entry = tree.find((item) => item.path === part);
    if (!entry) return false;
    if (i === parts.length - 1) return entry.type !== "tree";
    if (entry.type !== "tree") return false;
    oid = entry.oid;
  }
  return false;
}
