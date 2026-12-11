import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  accessSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { doctor } from "./doctor.js";
import { syncInstalledDshWorkspace } from "./dsh-patch.js";
import { KaituError } from "./errors.js";
import { RenameHistory, historyNeedsRetry, snapshotNow } from "./history.js";
import { localStateRoot } from "./local-state.js";
import { readUserPage, refreshOverview, renderAgentReadme } from "./overview.js";
import { rebaseProjectLinks } from "./projects.js";
import { moveWithStateBinding, setStateBinding, stateBinding } from "./state-binding.js";
import { requestICloudDownload } from "./sync-files.js";
import {
  type SyncMode,
  type SyncProvider,
  folderProvider,
  iCloudDirectory,
  nutstoreDirectory,
  otherSyncDirectories,
  syncMode,
  syncProvider,
  syncProviders,
} from "./sync-location.js";
import { validateWorkspace } from "./validate.js";
import { type Workspace, stateDirectory } from "./workspace.js";

export { localStateRoot } from "./local-state.js";

export function rememberedWorkspace(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (localStateRoot(env) === localStateRoot()) recoverRelocation();
  const pointer = join(localStateRoot(env), "current-workspace.json");
  if (!existsSync(pointer)) return;
  const root = JSON.parse(readFileSync(pointer, "utf8")).root;
  if (typeof root !== "string" || !isAbsolute(root)) throw new Error("资料位置记录无效");
  return root;
}

export function currentWorkspace(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = rememberedWorkspace(env);
  return root && existsSync(join(root, ".kaitu/config.json")) ? root : undefined;
}

function writeWorkspacePointer(root: string) {
  const path = join(localStateRoot(), "current-workspace.json");
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ root })}\n`);
  renameSync(temp, path);
}

function syncDshLocation(root: string, previous?: string) {
  // The desktop host uses a private DSH_HOME for its own engine.
  syncInstalledDshWorkspace(
    root,
    process.env.KAITU_HOST_RESOURCES
      ? { ...process.env, DSH_HOME: process.env.KAITU_INSTALLED_DSH_HOME || undefined }
      : process.env,
    previous,
  );
}

export function rememberWorkspace(root: string, previous?: string) {
  writeWorkspacePointer(root);
  syncDshLocation(root, previous);
}

export function findWindowsDriveDirectory(
  roots = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`),
): string {
  const candidates = roots
    .flatMap((root) => ["My Drive", "我的云端硬盘", "我的雲端硬碟"].map((name) => join(root, name)))
    .filter((path) => existsSync(path));
  if (candidates.length !== 1)
    throw new KaituError("未找到唯一 Google Drive 账号，请选择「我的云端硬盘」文件夹", "DRIVE_DIRECTORY");
  return candidates[0] as string;
}

export function findDriveDirectory(home = process.env.HOME || homedir()): string {
  if (process.platform === "win32") return findWindowsDriveDirectory();
  const cloud = join(home, "Library/CloudStorage");
  const accounts = existsSync(cloud)
    ? readdirSync(cloud, { withFileTypes: true }).filter(
        (e) => e.isDirectory() && e.name.startsWith("GoogleDrive-"),
      )
    : [];
  if (accounts.length !== 1)
    throw new KaituError(
      "未找到唯一 Google Drive 账号，请指定 --drive-dir <我的云端硬盘路径>",
      "DRIVE_DIRECTORY",
    );
  const account = join(cloud, accounts[0]?.name ?? "");
  const candidates = readdirSync(account, { withFileTypes: true }).filter((e) => {
    if (!e.isDirectory() || e.name.startsWith(".")) return false;
    try {
      accessSync(join(account, e.name), constants.W_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (candidates.length !== 1)
    throw new KaituError("无法确定我的云端硬盘目录，请指定 --drive-dir <路径>", "DRIVE_DIRECTORY");
  return join(account, candidates[0]?.name ?? "");
}

/** 开图建的（有 .kaitu/config.json）或按文件夹指南建的（有 kaitu-backup.json）资料文件夹。 */
export function isKaituFolder(path: string): boolean {
  return existsSync(join(path, ".kaitu", "config.json")) || existsSync(join(path, "kaitu-backup.json"));
}

function assertVacant(target: string) {
  if (!lstatSync(target, { throwIfNoEntry: false })) return;
  throw new KaituError(
    isKaituFolder(target)
      ? "这里已有开图资料。请打开已有工作区或选择其他文件夹"
      : "目标已存在，请选择其他文件夹",
    "TARGET_EXISTS",
  );
}

function move(source: string, target: string, publicRoot = false) {
  assertVacant(target);
  mkdirSync(dirname(target), { recursive: true });
  try {
    renameSync(source, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    try {
      cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
    } catch (copyError) {
      rmSync(target, { recursive: true, force: true });
      throw copyError;
    }
    if (publicRoot)
      replaceText(join(localStateRoot(), "relocation", "copied"), directoryIdentity(target) ?? null);
    rmSync(source, { recursive: true });
    return false;
  }
}

/** NTFS refuses to rename a directory with an open descendant even when that
 * file itself is share-delete and can be renamed. Split only the refused
 * directories, keeping the normal and cross-volume move paths unchanged. */
function moveLocalState(source: string, target: string) {
  const refused = (error: unknown) => {
    const io = error as NodeJS.ErrnoException;
    return (
      process.platform === "win32" && io.syscall === "rename" && (io.code === "EPERM" || io.code === "EBUSY")
    );
  };
  try {
    move(source, target);
    return;
  } catch (error) {
    if (!refused(error) || existsSync(target) || !lstatSync(source).isDirectory()) throw error;
  }
  const undo: (() => void)[] = [];
  function split(from: string, to: string) {
    mkdirSync(to, { mode: 0o700 });
    undo.push(() => rmdirSync(to));
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const a = join(from, entry.name);
      const b = join(to, entry.name);
      if (existsSync(b)) throw new KaituError("状态迁移目标已有文件，未覆盖", "TARGET_EXISTS");
      try {
        renameSync(a, b);
      } catch (error) {
        if (!entry.isDirectory() || !refused(error)) throw error;
        split(a, b);
        continue;
      }
      undo.push(() => move(b, a));
    }
    rmdirSync(from);
    undo.push(() => mkdirSync(from, { mode: 0o700 }));
  }
  try {
    split(source, target);
  } catch (error) {
    const failures: unknown[] = [];
    for (const revert of undo.reverse()) {
      try {
        revert();
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length)
      throw new AggregateError([error, ...failures], "本机状态迁移和回滚均未完成", { cause: error });
    throw error;
  }
}

function separate(a: string, b: string) {
  const nested = (outer: string, inner: string) => {
    const rel = relative(outer, inner);
    return !rel || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  if (nested(a, b) || nested(b, a)) throw new KaituError("迁移目录不能彼此包含", "BAD_ARGS");
}

function movedNotice(target: string) {
  return `# 开图工作区已迁移\n\n当前位置：${target}\n\n运行 kaitu ui 打开。\n`;
}

function relocationNote(old: string, target: string) {
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "WORKSPACE-MOVED.md"), movedNotice(target));
}

// The UI defers ordinary saves. Relocation must finish both Git checks against the
// correct root before reporting success. Move receipts name two real Git commits.
async function checkpoint(
  ws: Workspace,
  message: string,
  side: "source" | "destination",
  force = false,
  rename?: RenameHistory,
) {
  const oid = await snapshotNow(ws, message, new Date(), { checkpoint: force, rename });
  if (historyNeedsRetry(ws) || (force && !oid)) {
    const status =
      side === "source"
        ? "迁移前的版本未保存。请检查原文件夹的权限后重试"
        : "资料已搬移，新位置的版本未保存。请检查目标文件夹的权限后保存版本";
    throw new KaituError(status, "MIGRATION_CHECK");
  }
}

const beforeMove = (pending?: string) => [pending, "迁移资料前保存"].filter(Boolean).join("；");

// Detect edits in the gap between doctor's last synchronous validation and our
// receipt. Include directory entries for additions, and nanosecond ctime for same-size edits.
function validationStamp(ws: Workspace): string {
  const hash = createHash("sha256");
  function visit(path: string) {
    const stat = lstatSync(path, { bigint: true });
    hash.update(JSON.stringify([path, String(stat.ino), String(stat.ctimeNs), String(stat.size)]));
    if (!stat.isDirectory()) return;
    for (const entry of readdirSync(path).sort()) {
      const child = join(path, entry);
      if (
        entry === ".git" ||
        entry === "node_modules" ||
        child === join(ws.root, "handoffs/archive") ||
        child === join(state, "history.git") ||
        child === join(state, "cache")
      )
        continue;
      visit(child);
    }
  }
  const state = stateDirectory(ws.root);
  visit(ws.root);
  if (state !== join(ws.root, ".kaitu")) visit(state);
  return hash.digest("hex");
}

async function verify(ws: Workspace) {
  const before = validationStamp(ws);
  // 冲突副本只提示用户处理，不算迁移失败。
  const checks = (await doctor(ws)).filter((c) => c.name !== "无同步冲突副本");
  const issues = before === validationStamp(ws) ? [] : validateWorkspace(ws);
  if (checks.some((c) => !c.ok) || issues.length) {
    throw new KaituError("资料已搬移，目标文件夹检查未通过。请运行工作区检查并核对备份。", "MIGRATION_CHECK");
  }
}

interface Relocation {
  old: string;
  target: string;
  state: string;
  id: string;
  mode: SyncMode;
  next: SyncMode;
  config: string;
  location: string | null;
  marker: string | null;
  sourceIdentity: string;
  addedGuide?: string;
}

function directoryIdentity(path: string) {
  try {
    const st = lstatSync(path, { bigint: true });
    return st.isDirectory() ? `${st.dev}:${st.ino}` : undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function optionalText(path: string): string | null {
  if (!existsSync(path)) return null;
  if (!lstatSync(path).isFile()) throw new KaituError("迁移记录已改变", "MIGRATION_CHECK");
  return readFileSync(path, "utf8");
}

function replaceText(path: string, text: string | null, mode = 0o600) {
  if (text === null) {
    rmSync(path, { force: true });
    return;
  }
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { mode, flag: "wx" });
  renameSync(temp, path);
}

function clearNotice(dir: string, contents: string) {
  if (!existsSync(dir)) return;
  const entries = lstatSync(dir).isDirectory() ? readdirSync(dir) : null;
  if (
    !entries ||
    entries.length > 1 ||
    (entries.length &&
      (entries[0] !== "WORKSPACE-MOVED.md" || optionalText(join(dir, entries[0])) !== contents))
  )
    throw new KaituError("目标文件夹已改变，资料保留在原处", "TARGET_EXISTS");
  if (entries.length) rmSync(join(dir, "WORKSPACE-MOVED.md"));
  rmdirSync(dir);
}

function removeIntent(dir: string) {
  const closed = `${dir}.${randomUUID()}.done`;
  renameSync(dir, closed);
  rmSync(closed, { recursive: true });
}

// After a dead owner's interruption both locations must agree if they contain
// private files of the same name. Never copy private files back into a cloud root.
function reunitePrivate(from: string, to: string) {
  if (!existsSync(from)) return;
  if (!directoryIdentity(from)) throw new KaituError("状态目录已改变", "MIGRATION_CHECK");
  if (!existsSync(to)) {
    moveLocalState(from, to);
    return;
  }
  if (!directoryIdentity(to)) throw new KaituError("状态目录已改变", "MIGRATION_CHECK");
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (!existsSync(dst)) moveLocalState(src, dst);
    else if (e.isDirectory()) reunitePrivate(src, dst);
    else if (e.isFile() && lstatSync(dst).isFile() && readFileSync(src).equals(readFileSync(dst)))
      rmSync(src);
    else throw new KaituError(`两个状态文件内容不同，请核对：${e.name}`, "MIGRATION_CHECK");
  }
  rmdirSync(from);
}

function childPath(base: string, path: string) {
  const rel = relative(base, path);
  return rel && !isAbsolute(rel) && rel.split(/[\\/]/)[0] !== ".." ? rel : undefined;
}

// Record each actual project-link rewrite before replacing its file. A reverse
// path substitution would also change links that already pointed at the target.
function rebaseWithJournal(ws: Workspace, old: string, target: string) {
  const state = stateDirectory(ws.root);
  const write: Workspace["writeText"] = (rel, content, options) => {
    const original = ws.resolve(rel, options);
    const inState = childPath(state, original);
    const path = inState ?? childPath(ws.root, original);
    if (!path) throw new KaituError(`项目文件不在迁移目录中：${rel}`, "MIGRATION_CHECK");
    const dir = join(localStateRoot(), "relocation", "links");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const image = {
      path,
      inState: !!inState,
      before: ws.readText(rel),
      after: createHash("sha256").update(content).digest("hex"),
    };
    replaceText(join(dir, `${randomUUID()}.json`), JSON.stringify(image));
    ws.writeText(rel, content, options);
  };
  rebaseProjectLinks(ws, old, target, write);
}

function restoreLinks(dir: string, root: string, state: string) {
  const links = join(dir, "links");
  if (!existsSync(links)) return;
  for (const name of readdirSync(links)) {
    if (!name.endsWith(".json")) continue;
    const saved = JSON.parse(readFileSync(join(links, name), "utf8"));
    const base = realpathSync(saved.inState ? state : root);
    const file = join(base, saved.path);
    if (!childPath(base, realpathSync(file)) || !lstatSync(file).isFile())
      throw new KaituError(`项目文件已移出原位置：${saved.path}`, "MIGRATION_CHECK");
    const current = readFileSync(file, "utf8");
    if (current === saved.before) continue;
    if (createHash("sha256").update(current).digest("hex") !== saved.after)
      throw new KaituError(`项目文件在迁移后已改变，请核对：${saved.path}`, "MIGRATION_CHECK");
    replaceText(file, saved.before, lstatSync(file).mode & 0o777);
  }
}

// The mover holds this lock for the whole move. The system releases it when the
// mover exits, so a crash leaves work to recover instead of a stale owner.
let moving = false;
// A move whose rollback also failed has reported both errors. This process leaves
// that intent alone; the next process to open the workspace recovers it.
const leftHere = new Set<string>();

function relocationLock(): DatabaseSync | undefined {
  const base = localStateRoot();
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(base, "relocation-lock.sqlite"));
  try {
    db.exec("BEGIN IMMEDIATE");
    return db;
  } catch (error) {
    db.close();
    if ((((error as { errcode?: number }).errcode ?? 0) & 0xff) === 5) return undefined;
    throw error;
  }
}

function recoverRelocation() {
  const dir = join(localStateRoot(), "relocation");
  if (moving || leftHere.has(dir) || !existsSync(dir)) return;
  const lock = relocationLock();
  if (!lock) throw new KaituError("资料迁移正在进行，请稍后再打开", "CONFLICT");
  try {
    recoverWithLock(dir);
  } finally {
    lock.close();
  }
}

function recoverWithLock(dir: string) {
  if (!existsSync(dir)) return;
  const owner = readdirSync(dir).find((n) => /^owner-\d+$/.test(n));
  if (!owner) throw new KaituError("迁移记录缺少执行者，请核对本机状态目录", "MIGRATION_CHECK");
  const mine = join(dir, `owner-${process.pid}`);
  try {
    renameSync(join(dir, owner), mine);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  try {
    const j = JSON.parse(readFileSync(mine, "utf8")) as Relocation;
    const copied = optionalText(join(dir, "copied"));
    const atTarget = directoryIdentity(j.target);
    const destOwns = !!atTarget && (atTarget === j.sourceIdentity || atTarget === copied);
    const srcOwns = directoryIdentity(j.old) === j.sourceIdentity;
    if (destOwns === srcOwns)
      throw new KaituError("无法唯一确定迁移原件，请核对原文件夹和目标文件夹", "MIGRATION_CHECK");
    const active = destOwns ? j.target : j.old;
    const local = join(active, ".kaitu");
    if (j.mode === "local" && j.next !== "local" && existsSync(j.state)) {
      // Separate the generated public stub from the original private directory.
      const stub = join(local, "config.json");
      const pub = optionalText(stub);
      if (pub !== null && JSON.parse(pub).state_dir === j.state) rmSync(stub);
      // On a completed public move first bring public files home, then restore private state.
      if (destOwns) {
        clearNotice(j.old, movedNotice(j.target));
        move(j.target, j.old);
      }
      reunitePrivate(j.state, join(j.old, ".kaitu"));
    } else if (destOwns) {
      if (j.mode !== "local" && j.next === "local") {
        const stub = join(local, "config.json");
        if (existsSync(stub)) rmSync(stub);
        reunitePrivate(local, j.state);
        mkdirSync(local, { recursive: true });
        replaceText(stub, j.config);
      }
      clearNotice(j.old, movedNotice(j.target));
      move(j.target, j.old);
    }
    const originalState = j.mode === "local" ? join(j.old, ".kaitu") : j.state;
    setStateBinding(j.old, originalState, j.mode, j.id);
    replaceText(join(j.old, ".kaitu/config.json"), j.config);
    replaceText(join(originalState, "sync-location.json"), j.location);
    restoreLinks(dir, j.old, originalState);
    if (j.addedGuide) {
      const guide = join(j.old, "AGENT-README.md");
      if (
        lstatSync(guide, { throwIfNoEntry: false })?.isFile() &&
        createHash("sha256").update(readFileSync(guide)).digest("hex") === j.addedGuide
      )
        rmSync(guide);
    }
    if (destOwns) {
      setStateBinding(j.target, join(j.target, ".kaitu"), "local", randomUUID());
    }
    if (
      j.marker !== null &&
      (!existsSync(j.target) || (directoryIdentity(j.target) && !readdirSync(j.target).length))
    ) {
      mkdirSync(j.target, { recursive: true });
      replaceText(join(j.target, "WORKSPACE-MOVED.md"), j.marker);
    }
    rememberWorkspace(j.old, j.old);
    removeIntent(dir);
  } catch (e) {
    if (existsSync(mine)) renameSync(mine, join(dir, owner));
    throw e;
  }
}

async function duringRelocation<T>(
  ws: Workspace,
  target: string,
  state: string,
  next: SyncMode,
  perform: () => Promise<T>,
): Promise<T> {
  const base = localStateRoot();
  separate(base, ws.root);
  separate(base, target);
  recoverRelocation();
  const lock = relocationLock();
  if (!lock) throw new KaituError("已经有迁移正在进行，请稍后再试", "CONFLICT");
  moving = true;
  try {
    return await relocateWithLock(ws, target, state, next, perform);
  } finally {
    moving = false;
    if (existsSync(join(base, "relocation"))) leftHere.add(join(base, "relocation"));
    lock.close();
  }
}

async function relocateWithLock<T>(
  ws: Workspace,
  target: string,
  state: string,
  next: SyncMode,
  perform: () => Promise<T>,
): Promise<T> {
  const base = localStateRoot();
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const dir = join(base, "relocation");
  const staging = mkdtempSync(join(base, ".relocation-"));
  const old = ws.root;
  const binding = stateBinding(old);
  try {
    const intent: Relocation = {
      old: ws.root,
      target,
      state,
      id: binding.id,
      mode: binding.mode,
      next,
      sourceIdentity: directoryIdentity(ws.root) ?? "",
      // A destination checkpoint generates a cloud guide. Undo only a newly
      // created, byte-for-byte product guide, preserving any existing or edited file.
      ...(binding.mode === "local" && next === "drive" && !ws.exists("AGENT-README.md")
        ? {
            addedGuide: createHash("sha256")
              .update(renderAgentReadme(readUserPage(ws)))
              .digest("hex"),
          }
        : {}),
      config: readFileSync(join(ws.root, ".kaitu/config.json"), "utf8"),
      location: optionalText(join(binding.state, "sync-location.json")),
      marker:
        next === "local" && binding.mode !== "local"
          ? optionalText(join(target, "WORKSPACE-MOVED.md"))
          : null,
    };
    writeFileSync(join(staging, `owner-${process.pid}`), JSON.stringify(intent), { mode: 0o600 });
    try {
      renameSync(staging, dir);
    } catch (e) {
      if (existsSync(dir)) throw new KaituError("已经有迁移正在进行，请稍后再试", "CONFLICT");
      throw e;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  let keep = false;
  try {
    return await perform();
  } catch (error) {
    // When the existing rollback itself failed, retain its intent for the next
    // process. A post-move validation error still leaves the published root usable.
    const pointer = optionalText(join(base, "current-workspace.json"));
    keep =
      error instanceof AggregateError ||
      !existsSync(join(ws.root, ".kaitu/config.json")) ||
      (ws.root === target && (!pointer || JSON.parse(pointer).root !== target));
    throw error;
  } finally {
    if (!keep) {
      removeIntent(dir);
      // Publish plugin paths only once rollback is no longer possible.
      if (ws.root === target) syncDshLocation(target, old);
    }
  }
}

/** 设置页可直接选的默认同步目录：找不到或无法唯一确定时为 null。 */
function suggestedFolders() {
  let drive: string | null = null;
  try {
    drive = findDriveDirectory();
  } catch {}
  const icloud = iCloudDirectory();
  return {
    icloud: process.platform === "darwin" && existsSync(icloud) ? icloud : null,
    drive,
    nutstore: nutstoreDirectory(),
    home: process.env.HOME || homedir(),
  };
}

export function syncStatus(ws: Workspace) {
  const state = stateDirectory(ws.root, ws.isICloud);
  const mode = syncMode(ws.root);
  const file = ".kaitu/inbox-state.json";
  const suggested = suggestedFolders();
  return {
    mode,
    provider: syncProvider(ws.root, mode, state),
    suggested,
    /** 各同步盘根目录下已有的另一份资料（kaitu-ai-memory），可以直接打开。 */
    existing: [suggested.icloud, suggested.drive, suggested.nutstore, ...otherSyncDirectories(suggested.home)]
      .filter((folder): folder is string => !!folder)
      .map((folder) => join(folder, "kaitu-ai-memory"))
      .filter((path) => resolve(path) !== resolve(ws.root) && isKaituFolder(path)),
    path: ws.root,
    drivePath: mode === "drive" ? ws.root : null,
    hint: mode === "icloud" ? `在 Finder 里对 ${basename(ws.root)} 文件夹选『始终保留下载』` : null,
    root: ws.root,
    stateDir: state,
    lastInboxProcessed: ws.exists(file) ? ws.readJson<{ lastProcessed: string }>(file).lastProcessed : null,
  };
}

type RelocationProgress = (stage: "盘点" | "搬移" | "存版本" | "检查") => void;

const PROVIDER_NAMES: Record<SyncProvider, string> = {
  local: "本机",
  icloud: "iCloud",
  "google-drive": "Google Drive",
  nutstore: "坚果云",
  folder: "同步文件夹",
};

export async function enableSync(
  ws: Workspace,
  mode: Exclude<SyncMode, "local">,
  options: { dir?: string; name?: string; provider?: SyncProvider; progress?: RelocationProgress } = {},
  pendingMessage?: string,
  forceCheckpoint = false,
) {
  const progress = options.progress;
  progress?.("盘点");
  if (mode !== "icloud" && mode !== "drive") throw new KaituError("请选择 icloud 或 drive", "BAD_ARGS");
  if (syncStatus(ws).mode !== "local")
    throw new KaituError("已在同步模式，请先运行 kaitu sync disable 搬回本机", "CONFLICT");
  if (mode === "icloud" && process.platform !== "darwin")
    throw new KaituError("iCloud 同步仅支持 macOS", "UNSUPPORTED_PLATFORM");
  const name = options.name ?? "kaitu-ai-memory";
  if (!name || name === "." || name === ".." || /[/\\]/.test(name))
    throw new KaituError("name 必须是单个目录名", "BAD_ARGS");
  const cloud = mode === "icloud" ? iCloudDirectory() : undefined;
  if (cloud && !existsSync(cloud))
    throw new KaituError("在系统设置 → Apple 账户 → iCloud 里打开 iCloud 云盘", "ICLOUD_DIRECTORY");
  if (mode === "drive" && (options.provider === "local" || options.provider === "icloud"))
    throw new KaituError("同步方式与云盘不一致", "BAD_ARGS");
  const nutstore = options.provider === "nutstore" && !options.dir ? nutstoreDirectory() : undefined;
  if (options.provider === "nutstore" && !options.dir && !nutstore)
    throw new KaituError(
      "未找到坚果云同步文件夹，请先在坚果云里设好同步文件夹，再用 --dir 指定它",
      "NUTSTORE_DIRECTORY",
    );
  if (options.provider === "folder" && !options.dir)
    throw new KaituError("请指定同步文件夹 --dir <路径>", "BAD_ARGS");
  const folder = resolve(options.dir ?? cloud ?? nutstore ?? findDriveDirectory());
  const provider: SyncProvider = mode === "icloud" ? "icloud" : (options.provider ?? folderProvider(folder));
  accessSync(folder, constants.W_OK);
  const old = ws.root;
  const target = join(folder, name);
  assertVacant(target);
  separate(old, target);
  const state = join(localStateRoot(), randomUUID());
  separate(state, target);
  separate(state, old);
  const config = ws.readJson<Record<string, unknown>>(".kaitu/config.json");
  progress?.("存版本");
  await checkpoint(ws, beforeMove(pendingMessage), "source", forceCheckpoint);
  return duringRelocation(ws, target, state, mode, async () => {
    progress?.("搬移");
    moveLocalState(join(old, ".kaitu"), state);
    try {
      setStateBinding(old, state, mode);
      mkdirSync(join(old, ".kaitu"));
      ws.writeJson(".kaitu/config.json", { ...config, state_dir: state }, { internal: true });
      // 记下开启同步前的本机位置，关闭同步时搬回原处。
      writeFileSync(
        join(state, "sync-location.json"),
        `${JSON.stringify({ mode, provider, local: old, firstCloud: target })}\n`,
      );
      // 配置留在同步文件夹，其他状态留在本机。
      rmSync(join(state, "config.json"));
      move(old, target, true);
    } catch (error) {
      rmSync(join(old, ".kaitu"), { recursive: true, force: true });
      moveLocalState(state, join(old, ".kaitu"));
      setStateBinding(old, join(old, ".kaitu"), "local");
      ws.writeJson(".kaitu/config.json", config, { internal: true });
      refreshOverview(ws);
      throw error;
    }
    setStateBinding(target, state, mode, stateBinding(old).id);
    ws.root = target;
    rebaseWithJournal(ws, old, target);
    writeWorkspacePointer(target);
    relocationNote(old, target);
    setStateBinding(old, join(old, ".kaitu"), "local", randomUUID());
    if (mode === "icloud") requestICloudDownload(target);
    progress?.("存版本");
    await checkpoint(ws, `开启 ${PROVIDER_NAMES[provider]} 同步`, "destination", forceCheckpoint);
    progress?.("检查");
    await verify(ws);
    return syncStatus(ws);
  });
}

function readSyncLocation(state: string): { local?: string; firstCloud?: string } {
  const path = join(state, "sync-location.json");
  if (!existsSync(path)) return {};
  let saved: { local?: unknown; firstCloud?: unknown } | null;
  try {
    saved = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if (e instanceof SyntaxError) return {};
    throw e;
  }
  if (!saved) return {};
  return {
    ...(typeof saved.local === "string" && isAbsolute(saved.local) ? { local: saved.local } : {}),
    ...(typeof saved.firstCloud === "string" && isAbsolute(saved.firstCloud)
      ? { firstCloud: saved.firstCloud }
      : {}),
  };
}

/** 关闭同步时默认搬回开启前的位置；早期版本没记下时，已有 ~/kaitu 的老用户回 ~/kaitu。 */
function previousLocalRoot(state: string): string {
  const saved = readSyncLocation(state).local;
  if (saved) return saved;
  const home = process.env.HOME || homedir();
  return existsSync(join(home, "kaitu")) ? join(home, "kaitu") : join(home, "kaitu-ai-memory");
}

function validReturnNotice(target: string, current: string, saved: ReturnType<typeof readSyncLocation>) {
  const seen = new Set<string>();
  let path = target;
  while (directoryIdentity(path) && !seen.has(path)) {
    seen.add(path);
    const files = readdirSync(path);
    if (files.length !== 1 || files[0] !== "WORKSPACE-MOVED.md") return false;
    const marker = join(path, "WORKSPACE-MOVED.md");
    if (!lstatSync(marker).isFile()) return false;
    const text = readFileSync(marker, "utf8");
    const next = /^# 开图工作区已迁移\n\n当前位置：([\s\S]+)\n\n运行 kaitu ui 打开。\n$/.exec(text)?.[1];
    if (!next || !isAbsolute(next) || text !== movedNotice(next)) return false;
    // Older releases erased the home path on the second hop. Follow only
    // registered, vacated workspaces whose entire contents are our exact notice.
    if (path !== target && !stateBinding(path).id) return false;
    if (next === current || (path === target && saved.local === target && saved.firstCloud === next))
      return true;
    if (saved.firstCloud || (saved.local && saved.local !== target)) return false;
    path = next;
  }
  return false;
}

export async function disableSync(
  ws: Workspace,
  options: { to?: string; progress?: RelocationProgress } = {},
  pendingMessage?: string,
  forceCheckpoint = false,
) {
  const progress = options.progress;
  progress?.("盘点");
  if (syncStatus(ws).mode === "local") throw new KaituError("当前是本地模式", "CONFLICT");
  const unavailable = ws.unavailableFiles();
  if (unavailable.length)
    throw new KaituError(
      `还没从云盘下载：${unavailable.join("、")}，下载完成后再搬回本机`,
      "CLOUD_UNAVAILABLE",
    );
  const old = ws.root;
  const state = stateDirectory(old, ws.isICloud);
  const target = resolve(options.to ?? previousLocalRoot(state));
  separate(old, target);
  separate(state, target);
  const config = ws.readJson<Record<string, unknown>>(".kaitu/config.json");
  // 只允许替换开图自己留下的迁移说明目录。
  const hasReturnMarker = () => {
    if (!existsSync(target)) return false;
    const saved = readSyncLocation(state);
    if (!validReturnNotice(target, old, saved)) {
      throw new KaituError("目标已存在，请选择其他文件夹", "TARGET_EXISTS");
    }
    return true;
  };
  hasReturnMarker();
  const extras = readdirSync(join(old, ".kaitu")).filter((file) => file !== "config.json");
  if (extras.length) throw new KaituError("同步文件夹的 .kaitu/ 有额外文件，请先核对再迁移", "CONFLICT");
  const localState = join(target, ".kaitu");
  const stub = readFileSync(join(old, ".kaitu/config.json"));
  progress?.("存版本");
  await checkpoint(ws, beforeMove(pendingMessage), "source", forceCheckpoint);
  return duringRelocation(ws, target, state, "local", async () => {
    progress?.("搬移");
    if (hasReturnMarker()) {
      rmSync(join(target, "WORKSPACE-MOVED.md"));
      rmdirSync(target);
    }
    moveWithStateBinding(target, localState, "local", stateBinding(old).id, () => {
      move(old, target, true);
      try {
        rmSync(localState, { recursive: true });
        moveLocalState(state, localState);
      } catch (error) {
        // Never move partially restored private state (credentials/history) to cloud storage.
        if (
          error instanceof AggregateError ||
          (existsSync(localState) && readdirSync(localState).some((file) => file !== "config.json"))
        )
          throw error;
        try {
          mkdirSync(localState, { recursive: true });
          writeFileSync(join(localState, "config.json"), stub);
          move(target, old);
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "迁移失败，未能恢复同步文件夹", { cause: error });
        }
        throw error;
      }
    });
    ws.root = target;
    const { state_dir: _state, ...local } = config;
    ws.writeJson(".kaitu/config.json", local, { internal: true });
    rmSync(join(target, ".kaitu/sync-location.json"), { force: true });
    rebaseWithJournal(ws, old, target);
    writeWorkspacePointer(target);
    relocationNote(old, target);
    setStateBinding(old, join(old, ".kaitu"), "local", randomUUID());
    progress?.("存版本");
    await checkpoint(ws, "关闭同步，搬回本机", "destination", forceCheckpoint);
    progress?.("检查");
    await verify(ws);
    return syncStatus(ws);
  });
}

export const driveStatus = syncStatus;
export const disableDrive = disableSync;

export function enableDrive(ws: Workspace, options: { driveDir?: string; name?: string } = {}) {
  return enableSync(ws, "drive", { dir: options.driveDir, name: options.name });
}

export async function moveWorkspace(
  ws: Workspace,
  target: string,
  drive: boolean,
  provider?: SyncProvider,
  pendingMessage?: string,
  progress?: RelocationProgress,
) {
  if (!isAbsolute(target)) throw new KaituError("请选择绝对路径", "BAD_ARGS");
  if (provider !== undefined && !syncProviders.includes(provider))
    throw new KaituError("不支持的同步方式", "BAD_ARGS");
  if (ws.exists(".kaitu/dsh-setup.json")) {
    const setup = ws.readJson<{ root?: string }>(".kaitu/dsh-setup.json");
    if (!setup.root) {
      setup.root = ws.root;
      ws.writeJson(".kaitu/dsh-setup.json", setup, { internal: true });
    }
  }
  const destination = resolve(target);
  const mode = driveStatus(ws).mode;
  if (drive && mode === "local")
    return enableSync(
      ws,
      provider === "icloud" ? "icloud" : "drive",
      {
        dir: dirname(destination),
        progress,
        name: destination.split(/[\\/]/).at(-1),
        ...(provider === undefined || provider === "icloud" || provider === "local" ? {} : { provider }),
      },
      pendingMessage,
      true,
    );
  if (!drive && mode !== "local")
    return disableDrive(ws, { to: destination, progress }, pendingMessage, true);
  progress?.("盘点");
  const old = ws.root;
  separate(old, destination);
  const rename = mode === "local" ? new RenameHistory(old) : undefined;
  progress?.("存版本");
  await checkpoint(ws, beforeMove(pendingMessage), "source", true, rename);
  const state = stateDirectory(old);
  // 已在同步时换了同步方式（例如 iCloud → 坚果云），绑定和记下的同步方式都要跟着换。
  const next: SyncMode =
    mode !== "local" && provider !== undefined && provider !== "local"
      ? provider === "icloud"
        ? "icloud"
        : "drive"
      : mode;
  return duringRelocation(ws, destination, state, next, async () => {
    progress?.("搬移");
    const renamed = move(old, destination, true);
    setStateBinding(
      destination,
      mode === "local" ? join(destination, ".kaitu") : state,
      next,
      stateBinding(old).id,
    );
    if (next !== "local" && provider !== undefined && provider !== "local") {
      const saved = readSyncLocation(state);
      const location = { ...saved, firstCloud: saved.firstCloud ?? old, mode: next, provider };
      writeFileSync(join(state, "sync-location.json"), `${JSON.stringify(location)}\n`);
    }
    ws.root = destination;
    rebaseWithJournal(ws, old, destination);
    writeWorkspacePointer(destination);
    relocationNote(old, destination);
    setStateBinding(old, join(old, ".kaitu"), "local", randomUUID());
    progress?.("存版本");
    await checkpoint(ws, "你更换了资料存放位置", "destination", true, renamed ? rename : undefined);
    progress?.("检查");
    await verify(ws);
    return driveStatus(ws);
  });
}
