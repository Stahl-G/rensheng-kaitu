import { randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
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

/** Read a checked regular file through one descriptor, at most the length it had when opened. */
export function readAttachmentFile(path: string, limit: number): Buffer {
  const entry = lstatSync(path);
  if (!entry.isFile()) throw new KaituError("请选择普通文件", "INVALID_ATTACHMENT");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino)
      throw new KaituError("附件位置已变化，请重新选择文件", "OUT_OF_SCOPE");
    if (info.size > limit) throw new KaituError("附件过大，请选择较小的文件", "TOO_LARGE");
    const bytes = Buffer.allocUnsafe(info.size);
    for (let offset = 0; offset < bytes.length; ) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw new KaituError("附件已变化，请重新选择文件", "CONFLICT");
      offset += count;
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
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
  if (!Object.hasOwn(importSources, source)) throw new KaituError("未知导入来源", "BAD_ARGS");
  return importSources[source as FileImportSource].run(ws, resolveUpload(ws, file), {
    dryRun,
    name: originalName,
  });
}
