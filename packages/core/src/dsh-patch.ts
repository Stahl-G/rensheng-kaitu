import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Node, isMap, isScalar, isSeq, parseDocument } from "yaml";

export const DSH_PATCH_START = "# kaitu:start（由 kaitu dsh --install 维护）";
export const DSH_PATCH_END = "# kaitu:end";

/** Edit the installed plugin in place, keeping user YAML, comments and plugin options verbatim. */
export function syncInstalledDshWorkspace(workspace: string, env = process.env, previous?: string): boolean {
  const patch = join(
    env.DSH_HOME ?? join(env.HOME || homedir(), ".dsh"),
    "profiles/desktop/cordis.patch.yml",
  );
  try {
    if (!existsSync(patch)) return false;
    const original = readFileSync(patch);
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(original);
    const markers = [...source.matchAll(/^# kaitu:(?:start（由 kaitu dsh --install 维护）|end)(?=\r?$)/gm)];
    const [start, end] = markers;
    if (markers.length !== 2 || start?.[0] !== DSH_PATCH_START || end?.[0] !== DSH_PATCH_END) return false;
    const doc = parseDocument<Node>(source);
    if (doc.errors.length || !isSeq(doc.contents)) return false;
    const fields = [];
    for (const row of doc.contents.items) {
      if (!isMap(row)) continue;
      const managed = row.range && row.range[0] >= start.index && row.range[1] <= end.index;
      const insert = row.get("insert");
      for (const plugin of [row, ...(isSeq(insert) ? insert.items : [])]) {
        if (!isMap(plugin)) continue;
        const id = plugin.get("id");
        const main = managed && id === "kaitu";
        if (!main && id !== "novel-workspace" && id !== "kaitu-novel-workspace") continue;
        const config = plugin.get("config");
        const field = isMap(config) && config.get("workspace", true);
        if (isScalar(field) && typeof field.value === "string") fields.push({ main, field });
      }
    }
    const managed = fields.filter(({ main }) => main);
    if (managed.length !== 1) return false;
    const old = previous ?? managed[0]?.field.value;
    let next = source;
    for (const { main, field } of fields.sort(
      (a, b) => (b.field.range?.[0] ?? 0) - (a.field.range?.[0] ?? 0),
    )) {
      if ((!main && field.value !== old) || field.value === workspace) continue;
      if (!field.range || !["QUOTE_DOUBLE", "QUOTE_SINGLE", "PLAIN"].includes(field.type ?? "")) return false;
      const [from, to] = field.range;
      next = next.slice(0, from) + JSON.stringify(workspace) + next.slice(to);
    }
    if (next === source) return false;
    const temp = `${patch}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, next, { flag: "wx", mode: statSync(patch).mode });
      if (!readFileSync(patch).equals(original)) return false;
      renameSync(temp, patch);
    } finally {
      rmSync(temp, { force: true });
    }
    return true;
  } catch (error) {
    console.warn(`无法更新 DSH 的开图资料位置：${String(error)}`);
    return false;
  }
}
