import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { ValidateFunction } from "ajv";
import { normalizeHandoff, normalizeNow, normalizeStatus } from "./doc-input.js";
import { hasFrontmatter, parseFrontmatter } from "./frontmatter.js";
import { normalizedMemory } from "./memory.js";
import { listModules, listRecordTypes, recordFilePattern } from "./modules.js";
import { projectStatusFiles } from "./projects.js";
import { recordLines } from "./records.js";
import { formatErrors, schemas } from "./schema.js";
import { isUserProfile, placeholderOriginal } from "./sync-files.js";
import { localMonth, parseTs } from "./time.js";
import type { Workspace } from "./workspace.js";

export interface Issue {
  file: string;
  line?: number;
  message: string;
}

function walk(ws: Workspace, dir: string, out: string[]): void {
  const root = ws.root;
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const name = entry.name;
    if (entry.isSymbolicLink()) continue;
    if (name === ".git" || name === "node_modules") continue;
    const rel = dir ? `${dir}/${name}` : name;
    if (isUserProfile(rel) || ws.conflictCopy(rel) || placeholderOriginal(rel)) continue;
    if ([".kaitu/cache", ".kaitu/history.git", "handoffs/archive"].includes(rel)) continue;
    if (entry.isDirectory()) walk(ws, rel, out);
    else out.push(rel);
  }
}

function check(fn: ValidateFunction, data: unknown, file: string, issues: Issue[], line?: number): void {
  if (!fn(data)) {
    for (const e of formatErrors(fn.errors)) issues.push({ file, line, message: `${e.path} ${e.message}` });
  }
}

/** 按 schema 校验整个工作区；给了 path 只报告该路径（文件或目录）下的问题。 */
export function validateWorkspace(ws: Workspace, path?: string): Issue[] {
  const reg = schemas();
  const issues: Issue[] = [];
  const files: string[] = [];
  walk(ws, "", files);
  const prefix = path ? relative(ws.root, join(ws.root, path)).replace(/\\/g, "/") : "";
  const inScope = (f: string) => !prefix || f === prefix || f.startsWith(`${prefix}/`);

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
  try {
    tz = ws.timeZone();
  } catch (e) {
    issues.push({ file: "me/rules.md", message: (e as Error).message });
  }

  // module.json
  const modules = listModules(ws);
  for (const m of modules) {
    const f = `${m.dir}/module.json`;
    check(reg.builtin("module.schema.json"), m.def, f, issues);
    if (m.def.id !== m.dir) issues.push({ file: f, message: `id「${m.def.id}」应与目录名「${m.dir}」一致` });
    for (const [type, def] of Object.entries(m.def.records ?? {})) {
      try {
        reg.forModule(m.def.id, join(ws.root, m.dir), def.schema);
      } catch (e) {
        issues.push({ file: f, message: `记录类型 ${type}：${(e as Error).message}` });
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
  const base = reg.builtin("record-base.schema.json");
  for (const ref of listRecordTypes(ws)) {
    const other = seenTypes.get(ref.type);
    if (other)
      issues.push({
        file: `${ref.module.dir}/module.json`,
        message: `记录类型 ${ref.type} 与 ${other} 模块重复`,
      });
    seenTypes.set(ref.type, ref.module.dir);
    let fn: ValidateFunction;
    try {
      fn = reg.forModule(ref.module.def.id, join(ws.root, ref.module.dir), ref.def.schema);
    } catch {
      continue;
    }
    const tomb = reg.builtin("tombstone.schema.json");
    const { match } = recordFilePattern(ref);
    let lines: ReturnType<typeof recordLines>;
    try {
      lines = recordLines(ws, ref);
    } catch (error) {
      issues.push({ file: `${ref.module.dir}/module.json`, message: (error as Error).message });
      continue;
    }
    let previousFile: string | undefined;
    let fileMonth: string | undefined;
    for (const l of lines) {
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

  for (const { file } of projectStatusFiles(ws)) {
    if (file.startsWith(".kaitu/") && !files.includes(file)) files.push(file);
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
