import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import * as history from "@kaitu/core";
import { expect, test, vi } from "vitest";
import { clonedWorkspace, tmp } from "../../core/test/helpers.js";
import type { SkillProvider, SkillProviderControl, ToolDefinition } from "../src/dsh.js";
import { apply } from "../src/index.js";
// @ts-expect-error Desktop entry points are native ESM.
const { apply: applySdkTools } = await import("../../desktop/sdk-tools.mjs");

test.each([
  { name: "DSH", activate: apply },
  { name: "Ask", activate: applySdkTools },
])("$name 插件卸载等待已进入写队列的工作完成", async ({ activate }) => {
  const ws = await clonedWorkspace();
  const ctx = new Context();
  const tools = new Map<string, ToolDefinition>();
  ctx.provide("tools", {
    register: (tool: ToolDefinition) => {
      tools.set(tool.name, tool);
      return () => tools.delete(tool.name);
    },
  });
  ctx.provide("skills", { registerProvider: () => () => {} });
  ctx.provide("typert", { register: () => () => {} });
  await activate(ctx, { workspace: ws.root, automation: false });
  if (activate === apply)
    await vi.waitFor(async () => expect(await ctx.kaitu.workspacePath()).toBe(ws.root), { timeout: 3000 });
  let release!: () => void;
  let entered!: () => void;
  const gated = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const snapshot = vi.spyOn(history, "snapshot").mockImplementationOnce(() => {
    entered();
    return gated;
  });
  let disposed = false;
  const tool = tools.get("kaitu_workspace");
  if (!tool) throw new Error("Missing workspace tool");
  const job = tool.execute(
    { operation: "snapshot", message: "synthetic queued write" },
    { signal: new AbortController().signal },
  );
  await started;
  const disposing = ctx.fiber.dispose().then(() => {
    disposed = true;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(disposed).toBe(false);
  } finally {
    release();
    await job;
    await disposing;
    snapshot.mockRestore();
  }
  expect(disposed).toBe(true);
});

test
  .skipIf(process.platform === "win32")
  .each([
    "WORKSPACE-MOVED.md",
    ".kaitu/config.json",
    "me/module.json",
    ".agents/skills/life-portrait/SKILL.md",
  ])("云盘 %s 未下载时宿主仍可注册工具、技能和服务", async (file) => {
  const root = join(tmp(), "Library/CloudStorage/Box-test/kaitu");
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  truncateSync(path, 8192);
  if (file.endsWith("module.json") || file.endsWith("SKILL.md")) {
    mkdirSync(join(root, ".kaitu"), { recursive: true });
    writeFileSync(join(root, ".kaitu/config.json"), "{}");
  }
  const ctx = new Context();
  const controller = new AbortController();
  const tools = new Map<string, ToolDefinition>();
  let skills: SkillProvider | undefined;
  ctx.provide("tools", { register: (tool: ToolDefinition) => tools.set(tool.name, tool) });
  ctx.provide("skills", {
    registerProvider(create: (control: SkillProviderControl) => SkillProvider) {
      skills = create({ signal: controller.signal, invalidate() {} });
    },
  });
  ctx.provide("typert", { register: () => () => {} });
  try {
    await apply(ctx, { workspace: root });
    await vi.waitFor(async () => expect((await ctx.kaitu.home()).error).toBeTruthy(), { timeout: 3000 });
    expect(ctx.kaitu).toBeDefined();
    expect(ctx.kaituFinance).toBeDefined();
    expect(tools.has("kaitu_status")).toBe(true);
    expect(await skills?.list({})).toEqual([]);
    expect(statSync(path).blocks).toBe(0);
    if (file === "WORKSPACE-MOVED.md") expect(existsSync(join(root, ".kaitu/config.json"))).toBe(false);
    if (file === "WORKSPACE-MOVED.md" || file === ".kaitu/config.json")
      expect(await tools.get("kaitu_status")?.execute({}, { signal: controller.signal })).toMatchObject({
        code: "CLOUD_UNAVAILABLE",
      });
  } finally {
    controller.abort();
    await ctx.fiber.dispose();
  }
});

test.skipIf(process.platform === "win32")("配置读取阻塞时先注册工具，限时停用工作区", async () => {
  const root = tmp();
  const file = join(root, ".kaitu/config.json");
  mkdirSync(dirname(file));
  execFileSync("mkfifo", [file]);
  // Keep the kernel read pending. An old synchronous implementation can still finish and fail the assertion.
  const writer = spawn(
    process.execPath,
    [
      "-e",
      "const fs = require('node:fs'); const fd = fs.openSync(process.argv[1], 'w'); setTimeout(() => fs.closeSync(fd), 4200)",
      file,
    ],
    { stdio: "ignore" },
  );
  const ctx = new Context();
  const tools = new Map<string, ToolDefinition>();
  ctx.provide("tools", { register: (tool: ToolDefinition) => tools.set(tool.name, tool) });
  ctx.provide("skills", { registerProvider: () => () => {} });
  ctx.provide("typert", { register: () => () => {} });
  try {
    const at = performance.now();
    await apply(ctx, { workspace: root });
    const result = await tools.get("kaitu_status")?.execute({}, { signal: new AbortController().signal });
    expect(result).toMatchObject({ code: "CLOUD_UNAVAILABLE" });
    expect(performance.now() - at).toBeLessThan(1000);
    await vi.waitFor(
      async () =>
        expect(await ctx.kaitu.home()).toMatchObject({
          loading: false,
          error: expect.any(String),
        }),
      { timeout: 3200 },
    );
  } finally {
    writer.kill("SIGKILL");
    await ctx.fiber.dispose();
  }
});
