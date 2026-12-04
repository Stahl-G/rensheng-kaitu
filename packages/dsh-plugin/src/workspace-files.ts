import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, extname } from "node:path";
import {
  type Workspace,
  agentRelativePath,
  assertAgentWrite,
  proposeAgentDocument,
  readAgentFile,
  snapshot,
  validateWorkspace,
  withSnapshotWrites,
  writeAgentsMd,
} from "@kaitu/core";

function visiblePath(ws: Workspace, file: string): string {
  const normalized = agentRelativePath(ws.root, file);
  const path = ws.resolve(normalized);
  if (normalized.split(/[\\/]/).some((part) => part.startsWith("."))) throw new Error("不允许访问隐藏目录");
  return path;
}

export function listFiles(ws: Workspace, directory: string) {
  const path = directory === "" ? ws.root : visiblePath(ws, directory);
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
}

/** 文件编辑只开放文档和模块定义，结构化记录与记忆走 core 的专用写入接口。 */
export async function writeFiles(
  ws: Workspace,
  inputFiles: { path: string; content: string }[],
  confirmed: boolean,
) {
  const files = inputFiles.map((file) => ({
    ...file,
    path: assertAgentWrite(ws.root, file.path, confirmed, true),
  }));
  const previous = new Map<string, string | undefined>();
  for (const { path, content } of files) {
    visiblePath(ws, path);
    if (![".md", ".json"].includes(extname(path))) throw new Error("只允许写 Markdown / JSON");
    if (extname(path) === ".json") JSON.parse(content);
    if (previous.has(path)) throw new Error("一次写入不能包含重复路径");
    previous.set(path, ws.exists(path) ? readAgentFile(ws, path) : undefined);
  }
  let previousTimeZone: string | undefined;
  if (previous.has("me/rules.md")) {
    try {
      previousTimeZone = ws.timeZone();
    } catch {
      // A corrected rules file can restore a previously invalid time zone.
      previousTimeZone = "";
    }
  }
  // Several inputs can reach the same dependent file. Count each diagnostic's
  // multiplicity within one scope, without adding it again for overlapping scopes.
  const existing = new Map<string, number>();
  for (const { path } of files) {
    if (path !== "me/rules.md" && !/^[^/]+\/module\.json$/.test(path) && !path.endsWith(".schema.json"))
      continue;
    const counts = new Map<string, number>();
    for (const issue of validateWorkspace(ws, path, {
      includeDependents: true,
      checkTimeZoneDependents: true,
    })) {
      if (previous.has(issue.file)) continue;
      const key = JSON.stringify([issue.file, issue.line, issue.message]);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      existing.set(key, Math.max(existing.get(key) ?? 0, count));
    }
  }
  return withSnapshotWrites(ws, async () => {
    try {
      for (const { path, content } of files)
        ws.writeText(path, proposeAgentDocument(path, content, previous.get(path)));
      const issues = files.flatMap(({ path }) => {
        const remaining = new Map(existing);
        return validateWorkspace(ws, path, { includeDependents: true, previousTimeZone }).filter((issue) => {
          if (previous.has(issue.file)) return true;
          const key = JSON.stringify([issue.file, issue.line, issue.message]);
          const count = remaining.get(key) ?? 0;
          if (!count) return true;
          remaining.set(key, count - 1);
          return false;
        });
      });
      if (issues.length) throw new Error(JSON.stringify(issues));
    } catch (error) {
      for (const [path, content] of previous) {
        if (content === undefined) rmSync(ws.resolve(path), { force: true });
        else ws.writeText(path, content);
      }
      throw error;
    }
    if (files.some((file) => file.path.endsWith("/module.json"))) writeAgentsMd(ws);
    return {
      files: files.map((file) => file.path),
      version: await snapshot(ws, "DeepSeek 更新了工作区文档"),
    };
  });
}

export async function archiveHandoffs(ws: Workspace, files: string[], date: string) {
  for (const file of files) {
    if (!/^handoffs\/[^/]+\.md$/.test(file)) throw new Error("只归档 handoffs 根目录的交接记录");
    const target = `handoffs/archive/${date}/${file.slice("handoffs/".length)}`;
    visiblePath(ws, file);
    visiblePath(ws, target);
    if (ws.exists(target)) throw new Error(`归档已存在：${target}`);
  }
  for (const file of files) {
    const target = ws.resolve(`handoffs/archive/${date}/${file.slice("handoffs/".length)}`);
    mkdirSync(dirname(target), { recursive: true });
    renameSync(ws.resolve(file), target);
  }
  return { version: await snapshot(ws, "DeepSeek 归档了已整理交接") };
}
