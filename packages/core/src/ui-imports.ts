import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { importChatgptConversations } from "./chats.js";
import { KaituError } from "./errors.js";
import { importAppleHealth } from "./importers/apple-health.js";
import { importIcs } from "./importers/ics.js";
import { importNutAi } from "./importers/nut-ai.js";
import { type Workspace, stateDirectory } from "./workspace.js";

export interface ImportOptions {
  dryRun?: boolean;
  calendar?: string;
  from?: string;
  to?: string;
  /** 用户上传时的原文件名，日历没写名字时用它。 */
  name?: string;
}
/** 开图能导入的文件：名称、后缀和导入函数只写在这里，命令行、DSH 工具和界面都从这里读。 */
export const importSources = {
  "chatgpt-conversations": {
    name: "ChatGPT 对话",
    extensions: [".json", ".zip"],
    onboarding: true,
    run: (ws: Workspace, path: string, o: ImportOptions) => importChatgptConversations(ws, path, o),
  },
  "apple-health": {
    name: "Apple 健康",
    extensions: [".zip", ".xml"],
    onboarding: true,
    run: (ws: Workspace, path: string, o: ImportOptions) => importAppleHealth(ws, path, o),
  },
  ics: {
    name: "日历 .ics",
    extensions: [".ics"],
    onboarding: true,
    run: (ws: Workspace, path: string, { name, ...o }: ImportOptions) =>
      importIcs(ws, path, { ...o, fallbackCalendarName: name ? basename(name, extname(name)) : undefined }),
  },
  "nut-ai": {
    name: "Nut AI",
    extensions: [".json"],
    onboarding: true,
    run: (ws: Workspace, path: string, o: ImportOptions) => importNutAi(ws, path, o),
  },
};
export type FileImportSource = keyof typeof importSources;
export const fileImportSources = Object.keys(importSources) as [FileImportSource, ...FileImportSource[]];
export type ImportSource = FileImportSource | "finance";
const EXTENSIONS: Record<ImportSource, string[]> = {
  ...(Object.fromEntries(fileImportSources.map((id) => [id, importSources[id].extensions])) as Record<
    FileImportSource,
    string[]
  >),
  finance: [".csv", ".xml", ".xls", ".xlsx"],
};
const UPLOAD = new RegExp(
  `^\\.kaitu/cache/uploads/[a-f0-9-]+\\.(${[...new Set(Object.values(EXTENSIONS).flat())].map((ext) => ext.slice(1)).join("|")})$`,
);
export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

/** Verify the existing parent before Workspace creates any missing directories. */
export function attachmentPath(ws: Workspace, file: string, createParent = false): string {
  const internal = file.startsWith(".kaitu/");
  const target = ws.resolve(file, { internal });
  const state = internal ? stateDirectory(ws.root, ws.isICloud) : ws.root;
  const root = state === join(ws.root, ".kaitu") ? ws.root : state;
  const rel = relative(root, target);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new KaituError("附件位置无效，请重新选择文件", "OUT_OF_SCOPE");
  const expected = join(realpathSync(root), rel);
  const directory = dirname(expected);
  let parent = directory;
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
  if (realpathSync(parent) !== parent) throw new KaituError("附件位置已变化，请重新选择文件", "OUT_OF_SCOPE");
  if (createParent && parent !== directory) {
    mkdirSync(directory, { recursive: true });
    if (realpathSync(directory) !== directory)
      throw new KaituError("附件位置已变化，请重新选择文件", "OUT_OF_SCOPE");
  }
  const entry = lstatSync(expected, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new KaituError("附件位置已变化，请重新选择文件", "OUT_OF_SCOPE");
  return expected;
}

/** Read at most the checked length, even if the file changes after opening. */
function withAttachmentFile<T>(path: string, limit: number, use: (fd: number, size: number) => T): T {
  const entry = lstatSync(path);
  if (!entry.isFile()) throw new KaituError("请选择普通文件", "INVALID_ATTACHMENT");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino || realpathSync(path) !== path)
      throw new KaituError("附件位置已变化，请重新选择文件", "OUT_OF_SCOPE");
    if (info.size > limit) throw new KaituError("附件过大，请选择较小的文件", "TOO_LARGE");
    const result = use(fd, info.size);
    if (fstatSync(fd).size !== info.size) throw new KaituError("附件已变化，请重新选择文件", "CONFLICT");
    return result;
  } finally {
    closeSync(fd);
  }
}

function readFully(fd: number, bytes: Buffer): Buffer {
  let offset = 0;
  while (offset < bytes.length) {
    const count = readSync(fd, bytes, offset, bytes.length - offset, null);
    if (!count) throw new KaituError("附件已变化，请重新选择文件", "CONFLICT");
    offset += count;
  }
  return bytes;
}

export function readAttachmentFile(path: string, limit: number): Buffer {
  return withAttachmentFile(path, limit, (fd, size) => readFully(fd, Buffer.allocUnsafe(size)));
}

export function stageUpload(ws: Workspace, source: ImportSource, name: string, bytes: Uint8Array): string {
  const ext = extname(name).toLowerCase();
  if (!Object.hasOwn(EXTENSIONS, source) || !EXTENSIONS[source].includes(ext)) {
    throw new KaituError("文件类型与导入来源不匹配", "BAD_ARGS");
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new KaituError("上传文件过大", "TOO_LARGE");
  const file = `.kaitu/cache/uploads/${randomUUID()}${ext}`;
  attachmentPath(ws, file, true);
  ws.writeText(file, bytes, { internal: true, mode: 0o600 });
  return file;
}
export function discardUpload(ws: Workspace, file: string): void {
  rmSync(resolveUpload(ws, file), { force: true });
}
export function resolveUpload(ws: Workspace, file: string): string {
  assertUpload(file);
  return attachmentPath(ws, file);
}
function assertUpload(file: string): void {
  if (!UPLOAD.test(file)) throw new KaituError("无效的上传文件", "BAD_ARGS");
}
export function importUpload(
  ws: Workspace,
  source: ImportSource,
  file: string,
  dryRun: boolean,
  originalName?: string,
) {
  return withImportUpload(ws, source, file, originalName, undefined, (run) => run(dryRun));
}

type ImportRun = Promise<Awaited<ReturnType<(typeof importSources)[FileImportSource]["run"]>>>;

/** Path-based importers share one private copy of the bytes read from the checked descriptor. */
export async function withImportUpload<T>(
  ws: Workspace,
  source: ImportSource,
  file: string,
  name: string | undefined,
  expectedDigest: string | undefined,
  use: (run: (dryRun: boolean) => ImportRun) => Promise<T>,
): Promise<T> {
  if (!Object.hasOwn(importSources, source)) throw new KaituError("未知导入来源", "BAD_ARGS");
  const staged = resolveUpload(ws, file);
  const directory = mkdtempSync(join(tmpdir(), "kaitu-import-"));
  try {
    const path = join(directory, basename(file));
    withAttachmentFile(staged, MAX_UPLOAD_BYTES, (fd, size) => {
      const hash = expectedDigest === undefined ? undefined : createHash("sha256");
      const output = openSync(path, "wx", 0o600);
      try {
        const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
        for (let remaining = size; remaining > 0; remaining -= buffer.length) {
          const chunk = readFully(fd, buffer.subarray(0, remaining));
          hash?.update(chunk);
          writeFileSync(output, chunk);
        }
      } finally {
        closeSync(output);
      }
      if (hash && hash.digest("hex") !== expectedDigest)
        throw new KaituError("文件已变化，请重新预览", "CONFLICT");
    });
    return await use((dryRun) => importSources[source as FileImportSource].run(ws, path, { dryRun, name }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
