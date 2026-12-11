import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { initWorkspace, syncInstalledDshWorkspace } from "@kaitu/core";
import { expect, it } from "vitest";
import { renderDshPatch } from "../src/dsh.js";

it("桌面初始化保留带前置注释的 flow/block patch，添加可解析且幂等的独立端口", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-desktop-patch-"));
  const { parse } = createRequire(new URL("../../core/package.json", import.meta.url))("yaml");
  const dist = join(root, "payload/dist");
  mkdirSync(dist, { recursive: true });
  for (const file of ["index.js", "client.js"]) writeFileSync(join(dist, file), "export {};\n");
  const source = readFileSync(new URL("../../desktop/initialize.mjs", import.meta.url), "utf8")
    .replace('"../cli/dist/dsh.js"', JSON.stringify(new URL("../dist/dsh.js", import.meta.url).href))
    .replace(
      '"./environment.mjs"',
      JSON.stringify(new URL("../../desktop/environment.mjs", import.meta.url).href),
    );
  const initializer = join(dist, "initialize.mjs");
  writeFileSync(initializer, source);
  try {
    for (const [format, initial] of [
      ["flow", "# profile\n# custom settings\n[]\n"],
      ["block", "# profile\n- id: custom\n  config: { keep: true }\n"],
    ]) {
      const state = join(root, format);
      const profile = join(state, "profiles/desktop");
      mkdirSync(profile, { recursive: true });
      const file = join(profile, "cordis.patch.yml");
      writeFileSync(file, initial);
      const initialize = () =>
        promisify(execFile)(process.execPath, [initializer], {
          env: {
            ...process.env,
            KAITU_APP_HOME: state,
            KAITU_DIR: join(root, "workspace"),
            KAITU_APP_PORT: "0",
          },
        });
      await initialize();
      const first = readFileSync(file, "utf8");
      const entries = parse(first);
      expect(first).toContain("# profile");
      if (format === "block")
        expect(entries.find((entry: { id: string }) => entry.id === "custom").config.keep).toBe(true);
      const servers = entries.filter((entry: { id: string }) => entry.id === "webserver");
      expect(servers).toHaveLength(1);
      expect(servers[0].config.port).toBe(0);
      await initialize();
      expect(readFileSync(file, "utf8")).toBe(first);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("dsh 插件安装只加开图、保留 DSH 品牌，重复安装保留用户段且不重复追加", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-dsh-install-"));
  try {
    const workspace = join(root, "workspace");
    await initWorkspace(workspace);
    const home = join(root, "dsh");
    const profile = join(home, "profiles/desktop");
    mkdirSync(profile, { recursive: true });
    const file = join(profile, "cordis.patch.yml");
    const before = "# user before\n- id: custom\n  config: { keep: true }\n";
    const after = "\n# user after\n- id: other\n  disabled: false\n\n";
    writeFileSync(
      file,
      `${before}# kaitu:start（由 kaitu dsh --install 维护）\n- insert: []\n# kaitu:end${after}`,
    );
    const install = () =>
      promisify(execFile)(
        process.execPath,
        ["packages/cli/dist/main.js", "dsh", "--install", "--dir", workspace],
        { env: { ...process.env, DSH_HOME: home } },
      );
    await install();
    const installed = readFileSync(file, "utf8");
    await install();
    expect({
      prefix: installed.slice(0, installed.indexOf("# kaitu:start")),
      suffix: installed.slice(installed.indexOf("# kaitu:end") + "# kaitu:end".length),
      brandKept: !installed.includes("ui-brand-official") && !installed.includes("brand: true"),
      overviewRegistered: installed.includes("- id: kaitu\n"),
      repeated: readFileSync(file, "utf8"),
    }).toEqual({
      prefix: before,
      suffix: after,
      brandKept: true,
      overviewRegistered: true,
      repeated: installed,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("切换工作区只替换已安装插件的 workspace 值", () => {
  const home = mkdtempSync(join(tmpdir(), "kaitu-installed-dsh-"));
  const profile = join(home, ".dsh/profiles/desktop");
  const file = join(profile, "cordis.patch.yml");
  const workspace = join(home, '新资料 #1 "a"');
  const sync = () => syncInstalledDshWorkspace(workspace, { HOME: home });
  try {
    expect(sync()).toBe(false);
    mkdirSync(profile, { recursive: true });
    const plugin = join(home, "index.js");
    for (const path of [plugin, join(home, "client.js")]) writeFileSync(path, "");
    for (const source of ["# user\r\n[]\r\n", "- id: user\n  config: { workspace: /old }\n"]) {
      const installed = renderDshPatch(source, {
        home,
        plugin,
        workspace: "/old",
        standalone: true,
        automation: false,
      });
      writeFileSync(file, installed);
      expect(sync()).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(installed.replace('"/old"', JSON.stringify(workspace)));
      expect(sync()).toBe(false);
    }
    const wrapped = [
      "# user before",
      "# kaitu:start（由 kaitu dsh --install 维护）",
      "- insert:",
      "    - id: kaitu",
      '      name: "/tmp/index.js"',
      "      config:",
      '        workspace: "/Users/test/Library/CloudStorage/GoogleDrive-user@gmai\\',
      '          l.com/我的云端硬盘/kaitu"',
      "        automation: false",
      "# kaitu:end",
      "# user after",
      "",
    ].join("\n");
    writeFileSync(file, wrapped);
    expect(sync()).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(
      wrapped.replace(
        '"/Users/test/Library/CloudStorage/GoogleDrive-user@gmai\\\n          l.com/我的云端硬盘/kaitu"',
        JSON.stringify(workspace),
      ),
    );
    expect(sync()).toBe(false);
    const old = "/Users/test/Library/CloudStorage/GoogleDrive-user@gmail.com/我的云端硬盘/kaitu";
    const quoted = wrapped.split("workspace: ")[1]?.split("\n        automation")[0];
    if (!quoted) throw new Error("missing fixture path");
    for (const novelRoot of [old, "/independent"]) {
      const novel = [
        "- insert:",
        "    - id: novel-workspace",
        "      name: '/opt/novel/dist/index.js'",
        "      config:",
        `        workspace: '${novelRoot}' # 写作资料`,
        "    - id: sf-consistency",
        `      config: { workspace: '${old}' }`,
      ].join("\n");
      const dual = `${novel}\n${wrapped}`.replaceAll("\n", "\r\n");
      writeFileSync(file, dual);
      const update = () => syncInstalledDshWorkspace(workspace, { HOME: home }, old);
      expect(update()).toBe(true);
      const expectedNovel =
        novelRoot === old ? novel.replace(`'${old}' #`, `${JSON.stringify(workspace)} #`) : novel;
      expect(readFileSync(file, "utf8")).toBe(
        `${expectedNovel}\n${wrapped.replace(quoted, JSON.stringify(workspace))}`.replaceAll("\n", "\r\n"),
      );
      expect(update()).toBe(false);
    }
    for (const source of [
      "- id: user\n",
      "# kaitu:start（由 kaitu dsh --install 维护）\n[broken\n# kaitu:end\n",
    ]) {
      writeFileSync(file, source);
      expect(sync()).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(source);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
