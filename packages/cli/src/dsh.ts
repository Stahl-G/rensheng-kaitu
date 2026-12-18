import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DSH_PATCH_END as END, KaituError, DSH_PATCH_START as START, type Workspace } from "@kaitu/core";

const DSH_VERSION = "0.3.0-rc.2";
const defaultPlugin = () => fileURLToPath(new URL("../../dsh-plugin/dist/index.js", import.meta.url));

function entry(
  workspace: string,
  plugin: string,
  flow: boolean,
  standalone = false,
  automation = true,
  protectFiles = standalone,
): string {
  if (!existsSync(plugin) || !existsSync(join(dirname(plugin), "client.js")))
    throw new KaituError("插件尚未构建，请在仓库运行 pnpm build", "NOT_BUILT");
  // 开图 App 自己的 profile 关掉 DSH 的账号、遥测和开发者侧栏，并换上开图品牌；装进 DSH 当插件时只加开图。
  const disabled = standalone
    ? [
        "ui-brand-official",
        "ui-settings-account",
        "desktop-product-telemetry",
        "product-analytics",
        "remote-config",
        "action-cards",
        "creation-recommendations",
        "plugin-recommendations",
        "session-telemetry-otel",
        "session-log-deepseek",
        "plugin-package-inventory-deepseek",
        "ui-settings-session-log",
        "ui-open-in-app",
        "ui-subagent",
        "ui-agent-preset",
        "ui-sidebar-terminal",
        "ui-sidebar-browser",
        "ui-sidebar-files",
      ]
    : [];
  const enabled = protectFiles ? ["fs-observation-policy"] : [];
  const config = { workspace, ...(automation ? {} : { automation }), ...(standalone ? { brand: true } : {}) };
  if (flow) {
    return [
      ...disabled.map((id) => ({ id, disabled: true })),
      { id: "tool-skill", disabled: false },
      ...enabled.map((id) => ({ id, disabled: false })),
      ...(standalone ? [{ id: "ui-settings-models", config: { credentialOnboarding: false } }] : []),
      { insert: [{ id: "kaitu", name: plugin, config }] },
    ]
      .map((row) => JSON.stringify(row))
      .join(",\n");
  }
  return [
    ...disabled.flatMap((id) => [`- id: ${id}`, "  disabled: true"]),
    "- id: tool-skill",
    "  disabled: false",
    ...enabled.flatMap((id) => [`- id: ${id}`, "  disabled: false"]),
    ...(standalone ? ["- id: ui-settings-models", "  config:", "    credentialOnboarding: false"] : []),
    "- insert:",
    "    - id: kaitu",
    `      name: ${JSON.stringify(plugin)}`,
    "      config:",
    ...Object.entries(config).map(([key, value]) => `        ${key}: ${JSON.stringify(value)}`),
    "",
  ].join("\n");
}

// CLI 与独立桌面应用共用受管段；定时任务由固定版本的 DSH 宿主提供。
export function renderDshPatch(
  text: string,
  options: { home: string; workspace: string; plugin?: string; standalone?: boolean; automation?: boolean },
): string {
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start >= 0 !== end >= 0 || (start >= 0 && end <= start))
    throw new KaituError("开图配置段标记不完整，请先修复 kaitu:start / kaitu:end", "INVALID_DSH_PATCH");
  // The default DSH profile is an empty flow sequence. Insert *inside* its
  // brackets so every original byte outside the managed block is preserved.
  const emptyFlow = /^\[[ \t]*\](?=[ \t]*(?:#.*)?$)/m.exec(text);
  // 受管段前面也可能有别的条目（如 Kaitu.app 的 webserver 行，以逗号结尾），仍属 flow 序列。
  const flow = start >= 0 ? /[[,]$/.test(text.slice(0, start).trimEnd()) : emptyFlow !== null;
  const block = `${START}\n${entry(options.workspace, options.plugin ?? defaultPlugin(), flow, options.standalone, options.automation).trimEnd()}\n${END}`;
  let next: string;
  if (start >= 0) {
    next = text.slice(0, start) + block + text.slice(end + END.length);
  } else if (emptyFlow) {
    const at = emptyFlow.index + 1;
    next = `${text.slice(0, at)}\n${block}\n${text.slice(at)}`;
  } else {
    next = `${text}${text.endsWith("\n") ? "" : "\n"}${block}\n`;
  }
  return next;
}

// 写进 DeepSeek Harness 桌面应用的 profile；重复运行只替换开图这一段。
export function installDsh(ws: Workspace, automation = true): string {
  const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
  const patch = join(home, "profiles", "desktop", "cordis.patch.yml");
  if (!existsSync(patch))
    throw new KaituError(`没找到 ${patch}，请先安装并打开一次 DeepSeek Harness 桌面应用`, "NO_DSH");
  writeFileSync(patch, renderDshPatch(readFileSync(patch, "utf8"), { home, workspace: ws.root, automation }));
  return `已把开图插件写入 ${patch}。重启 DeepSeek Harness 桌面应用后，侧栏点「开图」查看总览，新建会话可记录（桌面应用需为 ${DSH_VERSION}）。`;
}

export function dshCommand(ws: Workspace): string {
  const file = ".kaitu/cache/dsh/cordis.yml";
  ws.writeText(file, entry(ws.root, defaultPlugin(), false, false, true, true), {
    internal: true,
  });
  const patch = ws.resolve(file, { internal: true }).replace(/'/g, "'\\''");
  return `npx @deepseek-ai/dsh@${DSH_VERSION} web --patch '${patch}'`;
}
