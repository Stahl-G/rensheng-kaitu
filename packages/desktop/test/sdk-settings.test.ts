import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
// @ts-expect-error Desktop entry points are shipped as native ESM.
const { createSdkRuntime } = await import("../sdk-runtime.mjs");

test("连接状态不启动 SDK 或读目录，保存后失效；显式目录失败不伪装空列表", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-sdk-settings-"));
  const home = join(root, "app");
  const workspace = join(root, "workspace");
  mkdirSync(home);
  mkdirSync(workspace);
  const helper = join(root, "credentials.mjs");
  const calls = join(root, "calls.jsonl");
  writeFileSync(
    helper,
    `import {appendFileSync} from 'node:fs';
for await (const chunk of process.stdin) {}
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv[2])+'\\n');
process.stdout.write(process.argv[2] === 'catalog' ? '[]' : process.argv[2] === 'model-status' ? '{"configured":true,"supportsImages":true}' : '{"configured":true}');`,
  );
  const sdk = createSdkRuntime({
    executable: process.execPath,
    archive: root,
    home,
    workspace,
    plugin: join(root, "plugin"),
    hostPlugin: join(root, "host"),
    helper,
  });
  try {
    await sdk.support("onboardingWarmup", { action: "open", id: "unconfigured" });
    await sdk.closeSupport();
    expect(existsSync(calls)).toBe(false);
    writeFileSync(
      join(home, "kaitu-ai.json"),
      JSON.stringify({
        choice: "builtin",
        provider: "deepseek-official",
        model: "synthetic",
      }),
    );

    const schedule = vi.spyOn(globalThis, "setTimeout");
    try {
      const id = "delayed-input";
      const open = sdk.support("onboardingWarmup", { action: "open", id });
      const input = sdk.support("onboardingWarmup", { action: "input", id, idleMs: 43_000 });
      const close = sdk.support("onboardingWarmup", { action: "close", id });
      await Promise.all([open, input, close]);
      expect(schedule.mock.calls.map(([, delay]) => delay)).toEqual([600_000, 557_000]);
      expect(existsSync(calls)).toBe(false);
    } finally {
      schedule.mockRestore();
    }

    expect((await sdk.settings()).configured).toBe(true);
    expect((await sdk.settings()).supportsImages).toBeUndefined();
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual(['"status"']);
    expect((await sdk.settings(true)).supportsImages).toBe(true);
    expect((await sdk.settings()).supportsImages).toBe(true);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual(['"status"', '"model-status"']);
    // No SDK modules exist here: only the explicit catalogue may try to load them.
    await expect(sdk.catalogSettings(true)).rejects.toThrow();
    expect((await sdk.settings()).configured).toBe(true);
    await sdk.configure({ choice: "external", provider: "deepseek-official", model: "synthetic" });
    expect((await sdk.settings()).configured).toBe(false);
  } finally {
    await sdk.closeSupport();
    rmSync(root, { recursive: true, force: true });
  }
});

test("SDK 启动时不预读凭据；子进程遵循平台缓存默认值及 Node 的显式设置", async () => {
  const root = mkdtempSync(join(tmpdir(), "kaitu-sdk-cache-"));
  const app = join(root, "app");
  const workspace = join(root, "workspace");
  const cacheHome = process.platform === "darwin" ? join(root, "Library", "Caches") : join(root, "cache");
  const cache = join(cacheHome, "kaitu-node-compile-cache");
  const observation = join(root, "child.json");
  const helper = join(root, "helper.mjs");
  mkdirSync(app);
  mkdirSync(workspace);
  writeFileSync(join(app, "kaitu-ai.json"), JSON.stringify({ choice: "builtin", provider: "openai" }));
  writeFileSync(
    helper,
    `
    import { writeFileSync } from "node:fs";
    import { getCompileCacheDir } from "node:module";
    writeFileSync(${JSON.stringify(observation)}, JSON.stringify({
      directory: process.env.NODE_COMPILE_CACHE, enabled: Boolean(getCompileCacheDir())
    }));
    process.stdout.write('{"configured":true}');
  `,
  );
  const make = () =>
    createSdkRuntime({
      executable: process.execPath,
      archive: root,
      home: app,
      workspace,
      helper,
      plugin: join(root, "unused-plugin"),
      hostPlugin: join(root, "unused-host"),
    });
  try {
    vi.stubEnv("HOME", root);
    vi.stubEnv("XDG_CACHE_HOME", cacheHome);
    vi.stubEnv("LOCALAPPDATA", cacheHome);
    vi.stubEnv("NODE_COMPILE_CACHE", undefined);
    vi.stubEnv("NODE_DISABLE_COMPILE_CACHE", undefined);
    const sdk = make();
    expect(existsSync(observation)).toBe(false);
    expect(existsSync(cache)).toBe(false);
    await sdk.settings();
    const automatic = process.platform !== "win32";
    expect(existsSync(cache)).toBe(automatic);
    expect(JSON.parse(readFileSync(observation, "utf8"))).toEqual(
      automatic ? { directory: cache, enabled: true } : { enabled: false },
    );

    const explicit = join(root, "explicit-cache");
    vi.stubEnv("NODE_COMPILE_CACHE", explicit);
    await make().settings();
    expect(JSON.parse(readFileSync(observation, "utf8"))).toEqual({ directory: explicit, enabled: true });

    vi.stubEnv("NODE_DISABLE_COMPILE_CACHE", "1");
    await make().settings();
    expect(JSON.parse(readFileSync(observation, "utf8"))).toEqual({ directory: explicit, enabled: false });
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
