import { readdirSync } from "node:fs";
import { normalizeHandoff } from "./doc-input.js";
import { parseFrontmatter } from "./frontmatter.js";
import { schemas } from "./schema.js";
import type { Workspace } from "./workspace.js";

export interface Handoff {
  file: string;
  agent: string;
  at: string;
  /** 「当前下一步」里的顶层列表项；已勾选的不算。 */
  steps: string[];
}

function nextSteps(body: string): string[] {
  // 按用户的语言写交接时，标题可能是英文。
  const heading = /^## (?:(?:当前)?下一步|(?:current )?next steps?)[^\S\n]*\r?\n/im;
  const section = body.split(heading)[1]?.split(/^## /m)[0] ?? "";
  const steps: string[] = [];
  for (const [, item] of section.matchAll(/^ ?(?:[-*+]|\d+[.)])[ \t]+(.+)$/gm)) {
    if (!item || /^\[[xX]\]/.test(item)) continue;
    const title = item
      .replace(/^\[ \][ \t]*/, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if (title && !steps.includes(title)) steps.push(title);
  }
  return steps;
}

/** handoffs/ 根目录下格式合格的交接，按 at 的时刻从新到旧；格式错误交给 validate 报告。 */
export function readHandoffs(ws: Workspace): Handoff[] {
  const entries: Handoff[] = [];
  if (!ws.exists("handoffs")) return entries;
  for (const entry of readdirSync(ws.resolve("handoffs"), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = `handoffs/${entry.name}`;
    const text = ws.scanText(file);
    if (text === undefined) continue;
    try {
      const parsed = parseFrontmatter<{ agent: string; at: string }>(text);
      const data = normalizeHandoff(parsed.data, file, ws.timeZone()) as { agent: string; at: string };
      if (!schemas().builtin("handoff.schema.json")(data)) continue;
      entries.push({ file, agent: data.agent, at: data.at, steps: nextSteps(parsed.body) });
    } catch {
      // 格式错误交给 validate 报告，不阻断读取。
    }
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.file.localeCompare(a.file));
}
