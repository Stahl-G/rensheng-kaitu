import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { ValidateFunction } from "ajv";
import { normalizeHandoff, normalizeNow, normalizeStatus } from "./doc-input.js";
import { hasFrontmatter, parseFrontmatter } from "./frontmatter.js";
import { normalizedMemory } from "./memory.js";
import { listModules, moduleAtDirectory, recordFilePattern, resolveRecordPath } from "./modules.js";
import { recordLines } from "./records.js";
import { SchemaRegistry, formatErrors, schemas } from "./schema.js";
import { isUserProfile } from "./sync-files.js";
import { localMonth, parseTs } from "./time.js";
import type { Workspace } from "./workspace.js";

export interface Issue {
  file: string;
  line?: number;
  message: string;
}

function skip(ws: Workspace, rel: string, name: string): boolean {
  return (
    name === ".git" ||
    name === "node_modules" ||
    isUserProfile(rel) ||
    ws.shouldSkipSyncFile(rel) ||
    [".kaitu/cache", ".kaitu/history.git", "handoffs/archive"].includes(rel)
  );
}

function walk(ws: Workspace, dir: string, out: string[]): void {
  for (const entry of readdirSync(join(ws.root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink() || skip(ws, rel, entry.name)) continue;
    if (entry.isDirectory()) walk(ws, rel, out);
    else out.push(rel);
  }
}

function scopedFiles(ws: Workspace, prefix: string): string[] {
  const files: string[] = [];
  if (prefix) {
    let rel = "";
    for (const part of prefix.split("/")) {
      rel = rel ? `${rel}/${part}` : part;
      if (part === ".." || skip(ws, rel, part)) return files;
      const stat = lstatSync(join(ws.root, rel), { throwIfNoEntry: false });
      if (!stat || stat.isSymbolicLink()) return files;
      if (!stat.isDirectory()) return rel === prefix ? [rel] : files;
    }
  }
  walk(ws, prefix, files);
  return files;
}

function check(fn: ValidateFunction, data: unknown, file: string, issues: Issue[], line?: number): void {
  if (!fn(data)) {
    for (const e of formatErrors(fn.errors)) issues.push({ file, line, message: `${e.path} ${e.message}` });
  }
}

/** 按 schema 校验整个工作区；给了 path 只报告该路径（文件或目录）下的问题。 */
export function validateWorkspace(
  ws: Workspace,
  path?: string,
  options: { includeDependents?: boolean; previousTimeZone?: string; checkTimeZoneDependents?: boolean } = {},
): Issue[] {
  const schemaChanged = options.includeDependents && path?.endsWith(".schema.json");
  const issues: Issue[] = [];
  const prefix = path ? relative(ws.root, join(ws.root, path)).replace(/\\/g, "/") : "";
  const files = scopedFiles(ws, prefix);
  const ownerDir = prefix.split("/")[0] ?? "";
  const moduleChanged = options.includeDependents && prefix === `${ownerDir}/module.json`;
  const reg = schemaChanged || moduleChanged ? new SchemaRegistry() : schemas();
  const affectedFiles = new Set<string>();
  const inScope = (f: string) =>
    !prefix || f === prefix || f.startsWith(`${prefix}/`) || affectedFiles.has(f);

  const json = (f: string): unknown => {
    try {
      const text = ws.scanText(f);
      return text === undefined ? undefined : JSON.parse(text);
    } catch (e) {
      issues.push({ file: f, message: `不是合法 JSON：${(e as Error).message}` });
      return undefined;
    }
  };
  const fm = (f: string): Record<string, unknown> | undefined => {
    const text = ws.scanText(f);
    if (text === undefined) return;
    if (!hasFrontmatter(text)) {
      issues.push({ file: f, message: "缺少 frontmatter" });
      return undefined;
    }
    try {
      return parseFrontmatter(text).data;
    } catch (e) {
      issues.push({ file: f, message: `frontmatter 不是合法 YAML：${(e as Error).message}` });
      return undefined;
    }
  };

  let tz: string | undefined;
  if (
    !prefix ||
    schemaChanged ||
    moduleChanged ||
    files.some((f) => f === "me/rules.md" || f.endsWith(".jsonl") || /^handoffs\/[^/]+\.md$/.test(f))
  ) {
    try {
      tz = ws.timeZone();
    } catch (e) {
      issues.push({ file: "me/rules.md", message: (e as Error).message });
    }
  }

  const zoneChanged =
    prefix === "me/rules.md" &&
    (options.checkTimeZoneDependents ||
      (options.previousTimeZone !== undefined && tz !== undefined && options.previousTimeZone !== tz));
  if (zoneChanged) {
    for (const dir of ["chats", "handoffs"]) {
      for (const file of scopedFiles(ws, dir)) {
        if ((dir === "chats" && file.endsWith(".jsonl")) || /^handoffs\/[^/]+\.md$/.test(file)) {
          files.push(file);
          affectedFiles.add(file);
        }
      }
    }
  }

  // module.json
  const hasManifest = files.some((f) => /^[^/]+\/module\.json$/.test(f));
  // Duplicate type names depend on all module definitions. An individual record only needs its owner.
  const needsModuleList = !prefix || hasManifest || zoneChanged;
  const modules = needsModuleList ? listModules(ws) : [];
  if (!needsModuleList && (schemaChanged || files.some((f) => f.endsWith(".jsonl")))) {
    const dir = ownerDir;
    try {
      const owner = !ws.conflictCopy(dir) && moduleAtDirectory(ws, dir);
      if (owner) modules.push(owner);
    } catch {
      // A malformed owner is reported when its module.json is in scope.
    }
  }
  for (const m of modules) {
    const f = `${m.dir}/module.json`;
    if (
      schemaChanged &&
      m.dir === ownerDir &&
      Object.values(m.def.records ?? {}).some((def) => `${m.dir}/${def.schema}` === prefix)
    )
      affectedFiles.add(f);
    if (!inScope(f)) continue;
    check(reg.builtin("module.schema.json"), m.def, f, issues);
    if (m.def.id !== m.dir) issues.push({ file: f, message: `id「${m.def.id}」应与目录名「${m.dir}」一致` });
    for (const [type, def] of Object.entries(m.def.records ?? {})) {
      try {
        reg.forModule(m.def.id, join(ws.root, m.dir), def.schema);
      } catch (e) {
        issues.push({
          file: schemaChanged && `${m.dir}/${def.schema}` === prefix ? prefix : f,
          message: `记录类型 ${type}：${(e as Error).message}`,
        });
      }
    }
  }
  // 顶层有 module.json 但读不出来的目录
  for (const f of files) {
    if (/^[^/]+\/module\.json$/.test(f) && !modules.some((m) => `${m.dir}/module.json` === f)) {
      const value = json(f);
      if (value !== undefined) check(reg.builtin("module.schema.json"), value, f, issues);
    }
  }

  // 记录：逐行校验，并检查是否放在 ts 本地月份对应的文件
  const seenTypes = new Map<string, string>();
  const refs = modules.flatMap((module) =>
    Object.entries(module.def.records ?? {}).map(([type, def]) => ({ module, type, def })),
  );
  for (const ref of refs) {
    const { module, def } = ref;
    const other = seenTypes.get(ref.type);
    if (other && moduleChanged && (other === ownerDir || module.dir === ownerDir))
      affectedFiles.add(`${module.dir}/module.json`);
    if (other)
      issues.push({
        file: `${ref.module.dir}/module.json`,
        message: `记录类型 ${ref.type} 与 ${other} 模块重复`,
      });
    seenTypes.set(ref.type, ref.module.dir);
    const { dir, match } = recordFilePattern(ref);
    const moduleInScope =
      !schemaChanged && (!prefix || prefix === module.dir || prefix === `${module.dir}/module.json`);
    const affectedRecords =
      zoneChanged ||
      (moduleChanged && module.dir === ownerDir) ||
      (schemaChanged && `${module.dir}/${def.schema}` === prefix);
    if (!moduleInScope && !affectedRecords && !inScope(dir) && !prefix.startsWith(`${dir}/`)) continue;
    let fn: ValidateFunction;
    try {
      fn = reg.forModule(ref.module.def.id, join(ws.root, ref.module.dir), ref.def.schema);
    } catch {
      continue;
    }
    const base = reg.builtin("record-base.schema.json");
    const tomb = reg.builtin("tombstone.schema.json");
    let lines: ReturnType<typeof recordLines>;
    try {
      if (moduleInScope || affectedRecords || inScope(dir)) {
        lines = recordLines(ws, ref);
      } else {
        const name = prefix.slice(dir.length + 1);
        if (!match.test(name) || !files.includes(prefix)) continue;
        resolveRecordPath(ws, ref, prefix);
        lines = (ws.scanText(prefix) ?? "")
          .split("\n")
          .flatMap((raw, i) => (raw.trim() ? [{ file: prefix, line: i + 1, raw }] : []));
      }
    } catch (error) {
      issues.push({ file: `${ref.module.dir}/module.json`, message: (error as Error).message });
      continue;
    }
    let previousFile: string | undefined;
    let fileMonth: string | undefined;
    for (const l of lines) {
      if (affectedRecords) affectedFiles.add(l.file);
      if (!inScope(l.file)) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(l.raw);
      } catch {
        issues.push({ file: l.file, line: l.line, message: "不是合法 JSON" });
        continue;
      }
      if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
        check(base, rec, l.file, issues, l.line);
        continue;
      }
      if (rec.deleted === true) {
        check(tomb, rec, l.file, issues, l.line);
        continue;
      }
      check(fn, rec, l.file, issues, l.line);
      check(base, rec, l.file, issues, l.line);
      if (tz && typeof rec.ts === "string") {
        try {
          const month = localMonth(parseTs(rec.ts), tz);
          if (l.file !== previousFile) {
            previousFile = l.file;
            fileMonth = match.exec(l.file.split("/").pop() ?? "")?.[1];
          }
          if (fileMonth && fileMonth !== month) {
            issues.push({
              file: l.file,
              line: l.line,
              message: `ts 属于 ${month}，却放在 ${fileMonth} 的文件里`,
            });
          }
        } catch (e) {
          issues.push({ file: l.file, line: l.line, message: (e as Error).message });
        }
      }
    }
  }

  const zone = tz ?? "UTC";
  // 其余已知格式的文件
  for (const f of files.filter(inScope)) {
    const name = f.split("/").pop() ?? "";
    if (/^handoffs\/daily\/[^/]+\.md$/.test(f)) {
      const d = fm(f);
      if (d) check(reg.builtin("daily.schema.json"), d, f, issues);
    } else if (/^handoffs\/[^/]+\.md$/.test(f)) {
      // 交接记录可以没有 frontmatter：agent 和时间从文件名补。只报告补完仍读不出的。
      const text = ws.scanText(f);
      if (text === undefined) continue;
      let d: Record<string, unknown> = {};
      try {
        d = parseFrontmatter(text).data;
      } catch (e) {
        issues.push({ file: f, message: `frontmatter 不是合法 YAML：${(e as Error).message}` });
        continue;
      }
      check(reg.builtin("handoff.schema.json"), normalizeHandoff(d, f, zone), f, issues);
    } else if (name === "STATUS.md") {
      const d = fm(f);
      if (d) check(reg.builtin("status.schema.json"), normalizeStatus(d), f, issues);
    } else if (f === "NOW.md") {
      const d = fm(f);
      if (d) check(reg.builtin("now.schema.json"), normalizeNow(d), f, issues);
    } else if (f === "me/rules.md") {
      const d = fm(f);
      if (d) check(reg.builtin("rules.schema.json"), d, f, issues);
    } else if (f === "me/ongoing.json") {
      const d = json(f);
      if (d !== undefined) check(reg.builtin("ongoing.schema.json"), d, f, issues);
    } else if (f === "me/goals.json") {
      const d = json(f);
      if (d !== undefined) check(reg.builtin("goals.schema.json"), d, f, issues);
    } else if (f.startsWith("memory/") && name.endsWith(".md") && name !== "MEMORY.md") {
      // frontmatter 可以不写；写了就得是合法 YAML，内容按读取时补齐后的样子校验。
      const text = ws.scanText(f);
      if (text !== undefined && hasFrontmatter(text)) {
        try {
          parseFrontmatter(text);
        } catch (e) {
          issues.push({ file: f, message: `frontmatter 不是合法 YAML：${(e as Error).message}` });
          continue;
        }
      }
      const memory = text === undefined ? undefined : normalizedMemory(ws, f.slice("memory/".length));
      if (memory) check(reg.builtin("memory.schema.json"), memory, f, issues);
    } else if (f.startsWith("chats/") && name.endsWith(".jsonl")) {
      const text = ws.scanText(f);
      if (text === undefined) continue;
      const lines = text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      if (lines.length === 0) issues.push({ file: f, message: "缺少对话头" });
      for (const [i, raw] of lines.entries()) {
        let row: unknown;
        try {
          row = JSON.parse(raw);
        } catch {
          issues.push({ file: f, line: i + 1, message: "不是合法 JSON" });
          continue;
        }
        check(reg.builtin("chat.schema.json"), row, f, issues, i + 1);
        const data = row as Record<string, unknown> | null;
        if (data?.type !== (i === 0 ? "chat" : "message")) {
          issues.push({
            file: f,
            line: i + 1,
            message: i === 0 ? "首行必须是对话头" : "对话头之后只能是消息",
          });
        }
        if (i === 0 && data?.type === "chat" && tz && typeof data.created === "string") {
          try {
            const month = localMonth(parseTs(data.created), tz).replace("-", "/");
            if (f !== `chats/${month}/${data.id}.jsonl`) {
              issues.push({ file: f, message: "路径应与对话 id 和创建时间的本地月份一致" });
            }
          } catch (e) {
            issues.push({ file: f, line: 1, message: (e as Error).message });
          }
        }
      }
    } else if (/^[^/]+\/data\/labs\/[^/]+\.json$/.test(f)) {
      const d = json(f);
      if (d !== undefined) check(reg.builtin("lab.schema.json"), d, f, issues);
    } else if (f === ".kaitu/config.json") {
      const d = json(f);
      if (d !== undefined) check(reg.builtin("config.schema.json"), d, f, issues);
    }
  }

  if (prefix && !existsSync(join(ws.root, prefix))) issues.push({ file: prefix, message: "路径不存在" });
  return issues.filter((i) => inScope(i.file));
}
