import { readdirSync } from "node:fs";
import { normalizeHandoff } from "./doc-input.js";
import { parseFrontmatter } from "./frontmatter.js";
import { deepFreeze } from "./frozen.js";
import { schemas } from "./schema.js";
import type { Workspace } from "./workspace.js";

export interface Handoff {
  file: string;
  agent: string;
  at: string;
  /** 「当前下一步」里的顶层列表项；已勾选的不算。 */
  steps: string[];
  decisions: string[];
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

function pendingDecisions(body: string): string[] {
  const heading =
    /^##[ \t]+(?:未决(?:事项)?(?:[ \t]*[／/][ \t]*需要用户)?|需要用户|(?:unresolved(?: items)?|open questions?|pending(?: decisions?)?)(?:[ \t]*\/[ \t]*needs? user(?: input)?)?|needs? user input)[ \t]*[:：]?[ \t]*\r?$/im;
  const section = body
    .split(heading)[1]
    ?.split(/^#{1,2}[ \t]+/m)[0]
    ?.trim();
  if (!section) return [];
  // A lead-in before a list describes the list; only its entries are decisions.
  // Without list markers, keep the original paragraphs.
  const firstItem = section.search(/^ ?(?:[-*+]|\d+[.)])[ \t]+/m);
  const content = firstItem < 0 ? section : section.slice(firstItem);
  const items = content.split(/\r?\n[ \t]*\r?\n|\r?\n(?= ?(?:[-*+]|\d+[.)])[ \t]+)/);
  const none =
    /^(?:无|暂无|没有|(?:暂?无)未决事项|无需用户(?:决定|确认)|none|n\/a|no open questions?|no pending decisions?)[。.!！]?$/i;
  const decisions = new Set<string>();
  for (const block of items) {
    const item = block.trim().replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "");
    if (/^\[[xX]\]/.test(item)) continue;
    const question = item.replace(/^\[ \][ \t]*/, "").trim();
    if (question && !none.test(question)) decisions.add(question);
  }
  return [...decisions];
}

/** handoffs/ 根目录下格式合格的交接，按 at 的时刻从新到旧；格式错误交给 validate 报告。 */
export function readHandoffs(ws: Workspace): Handoff[] {
  const entries: Handoff[] = [];
  if (!ws.exists("handoffs")) return entries;
  let timeZone: string;
  try {
    timeZone = ws.timeZone();
  } catch {
    // 和读取单份交接时一样，规则中的时区无法解析时跳过交接。
    return entries;
  }
  for (const entry of readdirSync(ws.resolve("handoffs"), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = `handoffs/${entry.name}`;
    const handoff = ws.scanParsed(file, `handoff:${timeZone}`, (text) => {
      try {
        const parsed = parseFrontmatter<{ agent: string; at: string }>(text);
        const data = normalizeHandoff(parsed.data, file, timeZone) as { agent: string; at: string };
        if (schemas().builtin("handoff.schema.json")(data))
          return deepFreeze({
            file,
            agent: data.agent,
            at: data.at,
            steps: nextSteps(parsed.body),
            decisions: pendingDecisions(parsed.body),
          });
      } catch {
        // 格式错误交给 validate 报告，不阻断读取。
      }
    });
    if (handoff) entries.push(handoff);
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.file.localeCompare(a.file));
}
