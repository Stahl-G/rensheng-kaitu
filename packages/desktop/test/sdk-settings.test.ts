import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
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
  writeFileSync(
    join(home, "kaitu-ai.json"),
    JSON.stringify({
      choice: "builtin",
      provider: "deepseek-official",
      model: "synthetic",
    }),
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

test("已保存的自定义路由每次核对实际 SDK 配置和本机凭据", () => {
  const home = mkdtempSync(join(tmpdir(), "kaitu-sdk-route-"));
  const profile = join(home, "profiles", "sdk");
  const modules = resolve("packages/cli/node_modules");
  const helper = resolve("packages/desktop/sdk-credentials.mjs");
  const settings = {
    provider: "custom-localhost",
    model: "example",
    baseURL: "http://localhost:10001/v1",
    api: "openai-completions",
    supportsImages: false,
  };
  const ref = "KAITU_CUSTOM_LOCALHOST_API_KEY";
  const run = (command: string, input: object) =>
    JSON.parse(
      execFileSync(process.execPath, [helper, command], {
        env: { ...process.env, DSH_HOME: home, KAITU_DSH_MODULES: modules },
        input: JSON.stringify(input),
        encoding: "utf8",
      }),
    );
  const inspect = () => run("model-status", { settings, ref, customRoute: true });
  const write = (route?: object) =>
    writeFileSync(
      join(profile, "cordis.patch.yml"),
      JSON.stringify([
        {
          id: "llm-pi-ai",
          name: "@deepseek-ai/dsh-llm-pi-ai",
          config: { providers: route ? { [settings.provider]: route } : {} },
        },
      ]),
    );
  try {
    mkdirSync(profile, { recursive: true });
    writeFileSync(
      join(profile, "package.json"),
      JSON.stringify({
        name: "dsh-profile-sdk",
        private: true,
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
      }),
    );
    const current = {
      baseURL: settings.baseURL,
      api: settings.api,
      apiKeyEnv: ref,
      models: [{ id: settings.model }],
    };
    write(current);
    expect(inspect()).toMatchObject({ configured: false });
    run("save", { ref, apiKey: "synthetic-loopback-key" });
    expect(inspect().route).toEqual({
      provider: settings.provider,
      api: current.api,
      baseURL: current.baseURL,
    });
    for (const update of [
      { baseURL: "http://localhost:10002/v1" },
      { api: "openai-responses" },
      { apiKeyEnv: "OTHER_KEY" },
      { models: [] },
    ]) {
      write({ ...current, ...update });
      expect(inspect().route).toBeUndefined();
    }
    write();
    expect(inspect().route).toBeUndefined();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
