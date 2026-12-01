import { randomUUID } from "node:crypto";
import {
  constants,
  accessSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { doctor } from "./doctor.js";
import { KaituError } from "./errors.js";
import { RenameHistory, historyNeedsRetry, snapshotNow } from "./history.js";
import { localStateRoot } from "./local-state.js";
import { refreshOverview } from "./overview.js";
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

export function currentWorkspace(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const pointer = join(localStateRoot(env), "current-workspace.json");
  if (!existsSync(pointer)) return;
  const root = JSON.parse(readFileSync(pointer, "utf8")).root;
  return typeof root === "string" && existsSync(join(root, ".kaitu/config.json")) ? root : undefined;
}

export function rememberWorkspace(root: string) {
  const path = join(localStateRoot(), "current-workspace.json");
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ root })}\n`);
  renameSync(temp, path);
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
  if (!existsSync(target)) return;
  throw new KaituError(
    isKaituFolder(target)
      ? `这里已有开图资料，未覆盖：${target}。要换用它，请打开已有工作区`
      : `目标已存在，未覆盖：${target}`,
    "TARGET_EXISTS",
  );
}

function move(source: string, target: string) {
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

function relocationNote(old: string, target: string) {
  mkdirSync(old, { recursive: true });
  writeFileSync(
    join(old, "WORKSPACE-MOVED.md"),
    `# 开图工作区已迁移\n\n当前位置：${target}\n\n运行 kaitu ui 打开。\n`,
  );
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
      side === "source" ? "迁移前的版本未保存，资料仍在" : "资料已搬到新位置，但迁移后的版本未保存";
    throw new KaituError(`${status}：${ws.root}`, "MIGRATION_CHECK");
  }
}

const beforeMove = (pending?: string) => [pending, "迁移资料前保存"].filter(Boolean).join("；");

async function verify(ws: Workspace) {
  // 冲突副本只提示用户处理，不算迁移失败。
  const checks = (await doctor(ws)).filter((c) => c.name !== "无同步冲突副本");
  const issues = validateWorkspace(ws);
  if (checks.some((c) => !c.ok) || issues.length) {
    throw new KaituError(
      `迁移已完成到 ${ws.root}，但检查未通过：${checks
        .filter((c) => !c.ok)
        .map((c) => `${c.name} ${c.detail ?? ""}`)
        .join("；")}`,
      "MIGRATION_CHECK",
    );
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
  options: { dir?: string; name?: string; provider?: SyncProvider } = {},
  pendingMessage?: string,
  forceCheckpoint = false,
) {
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
  await checkpoint(ws, beforeMove(pendingMessage), "source", forceCheckpoint);
  moveLocalState(join(old, ".kaitu"), state);
  try {
    setStateBinding(old, state, mode);
    mkdirSync(join(old, ".kaitu"));
    ws.writeJson(".kaitu/config.json", { ...config, state_dir: state }, { internal: true });
    // 记下开启同步前的本机位置，关闭同步时搬回原处。
    writeFileSync(join(state, "sync-location.json"), `${JSON.stringify({ mode, provider, local: old })}\n`);
    // 配置留在同步文件夹，其他状态留在本机。
    rmSync(join(state, "config.json"));
    move(old, target);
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
  rebaseProjectLinks(ws, old, target);
  rememberWorkspace(target);
  relocationNote(old, target);
  setStateBinding(old, join(old, ".kaitu"), "local", randomUUID());
  if (mode === "icloud") requestICloudDownload(target);
  await checkpoint(ws, `开启 ${PROVIDER_NAMES[provider]} 同步`, "destination", forceCheckpoint);
  await verify(ws);
  return syncStatus(ws);
}

/** 关闭同步时默认搬回开启前的位置；早期版本没记下时，已有 ~/kaitu 的老用户回 ~/kaitu。 */
function previousLocalRoot(state: string): string {
  try {
    const saved = JSON.parse(readFileSync(join(state, "sync-location.json"), "utf8")).local;
    if (typeof saved === "string" && isAbsolute(saved)) return saved;
  } catch {
    // 没有记录时按默认位置处理。
  }
  const home = process.env.HOME || homedir();
  return existsSync(join(home, "kaitu")) ? join(home, "kaitu") : join(home, "kaitu-ai-memory");
}

export async function disableSync(
  ws: Workspace,
  options: { to?: string } = {},
  pendingMessage?: string,
  forceCheckpoint = false,
) {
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
    const entries = readdirSync(target);
    if (
      entries.length !== 1 ||
      entries[0] !== "WORKSPACE-MOVED.md" ||
      !readFileSync(join(target, entries[0]), "utf8").includes(old)
    ) {
      throw new KaituError(`目标已存在，未覆盖：${target}`, "TARGET_EXISTS");
    }
    return true;
  };
  hasReturnMarker();
  const extras = readdirSync(join(old, ".kaitu")).filter((file) => file !== "config.json");
  if (extras.length) throw new KaituError("同步文件夹的 .kaitu/ 有额外文件，请先核对再迁移", "CONFLICT");
  const localState = join(target, ".kaitu");
  const stub = readFileSync(join(old, ".kaitu/config.json"));
  await checkpoint(ws, beforeMove(pendingMessage), "source", forceCheckpoint);
  if (hasReturnMarker()) {
    rmSync(join(target, "WORKSPACE-MOVED.md"));
    rmdirSync(target);
  }
  moveWithStateBinding(target, localState, "local", stateBinding(old).id, () => {
    move(old, target);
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
  rebaseProjectLinks(ws, old, target);
  rememberWorkspace(target);
  relocationNote(old, target);
  setStateBinding(old, join(old, ".kaitu"), "local", randomUUID());
  await checkpoint(ws, "关闭同步，搬回本机", "destination", forceCheckpoint);
  await verify(ws);
  return syncStatus(ws);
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
        name: destination.split(/[\\/]/).at(-1),
        ...(provider === undefined || provider === "icloud" || provider === "local" ? {} : { provider }),
      },
      pendingMessage,
      true,
    );
  if (!drive && mode !== "local") return disableDrive(ws, { to: destination }, pendingMessage, true);
  const old = ws.root;
  separate(old, destination);
  const rename = mode === "local" ? new RenameHistory(old) : undefined;
  await checkpoint(ws, beforeMove(pendingMessage), "source", true, rename);
  const state = stateDirectory(old);
  // 已在同步时换了同步方式（例如 iCloud → 坚果云），绑定和记下的同步方式都要跟着换。
  const next: SyncMode =
    mode !== "local" && provider !== undefined && provider !== "local"
      ? provider === "icloud"
        ? "icloud"
        : "drive"
      : mode;
  const renamed = move(old, destination);
  setStateBinding(
    destination,
    mode === "local" ? join(destination, ".kaitu") : state,
    next,
    stateBinding(old).id,
  );
  if (next === "drive" && provider !== undefined && provider !== "local" && provider !== "icloud")
    writeFileSync(join(state, "sync-location.json"), `${JSON.stringify({ mode: next, provider })}\n`);
  ws.root = destination;
  rebaseProjectLinks(ws, old, destination);
  rememberWorkspace(destination);
  relocationNote(old, destination);
  setStateBinding(old, join(old, ".kaitu"), "local", randomUUID());
  await checkpoint(ws, "你更换了资料存放位置", "destination", true, renamed ? rename : undefined);
  await verify(ws);
  return driveStatus(ws);
}
