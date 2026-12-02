import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import * as core from "@kaitu/core";
import { afterEach, expect, test, vi } from "vitest";
import type { AskService } from "../../cli/src/ui/ask.js";
import { startUi } from "../../cli/src/ui/server.js";
import { clonedWorkspace } from "../../core/test/helpers.js";
import type { ToolDefinition } from "../src/dsh.js";
// @ts-expect-error Desktop entry points are native ESM.
const { apply } = await import("../../desktop/sdk-tools.mjs");

function context() {
  const ctx = new Context();
  const tools = new Map<string, ToolDefinition>();
  ctx.provide("tools", {
    register: (tool: ToolDefinition) => {
      tools.set(tool.name, tool);
      return () => tools.delete(tool.name);
    },
  });
  ctx.provide("systemPrompt", { section: () => () => {} });
  return { ctx, tools };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test.each([false, true])(
  "SDK registration and shutdown do not open or discover data (explicit root: %s)",
  async (explicit) => {
    const locate = vi.spyOn(core, "defaultRoot").mockImplementation(() => {
      throw new Error("synthetic unavailable data location");
    });
    const open = vi.spyOn(core.Workspace.prototype, "root", "set").mockImplementation(() => {
      throw new Error("synthetic stalled or invalid data");
    });
    const { ctx, tools } = context();
    try {
      apply(ctx, explicit ? { workspace: join(tmpdir(), `kaitu-missing-${randomUUID()}`) } : {});
      expect(tools.has("kaitu_workspace")).toBe(true);
      expect(tools.has("kaitu_add_record")).toBe(true);
      await ctx.fiber.dispose();
      expect(locate).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    } finally {
      await ctx.fiber.dispose();
    }
  },
);

test("first data tool opens the selected workspace once and preserves file and connection permissions", async () => {
  const selected = await clonedWorkspace();
  const other = await clonedWorkspace();
  other.writeText("me/sdk-outside.md", "synthetic outside content");
  core.setFinanceAccess(selected, "phone-ask", false);
  vi.stubEnv("KAITU_DIR", other.root);
  const open = vi.spyOn(core.Workspace.prototype, "root", "set");
  const { ctx, tools } = context();
  const call = async (name: string, args: unknown) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Missing tool: ${name}`);
    return tool.execute(args, { signal: new AbortController().signal });
  };
  try {
    apply(ctx, { workspace: selected.root, connection: "phone-ask" });
    expect(open).not.toHaveBeenCalled();
    expect(
      await call("kaitu_workspace", {
        operation: "write",
        files: [{ path: other.resolve("me/sdk-outside.md"), content: "rejected" }],
      }),
    ).toMatchObject({ ok: false });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(selected.root);
    expect(await call("kaitu_status", { type: "workout" })).toMatchObject({
      ok: true,
      workspace: selected.root,
    });
    expect(await call("kaitu_workspace", { operation: "read", path: "finance/STATUS.md" })).toMatchObject({
      ok: false,
    });
    expect(other.readText("me/sdk-outside.md")).toBe("synthetic outside content");
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    await ctx.fiber.dispose();
  }
});

test("hosted records survive a stopped SDK and are versioned in the source workspace on activation", async ({
  onTestFailed,
}) => {
  const steps = ["clone source workspace"];
  onTestFailed(() => console.error("Test steps in order:", steps));
  const source = await clonedWorkspace();
  steps.push("clone destination workspace");
  const next = await clonedWorkspace();
  const record = async (date: string) => {
    const { ctx, tools } = context();
    try {
      apply(ctx, { workspace: source.root, hostSavesRecordVersions: true });
      steps.push(`execute synthetic SDK record ${date}`);
      return (await tools.get("kaitu_add_record")?.execute(
        {
          type: "workout",
          fields: {
            ts: date,
            exercise: "synthetic",
            sets: 1,
            reps: 1,
            weight_kg: 5,
            session_id: "synthetic",
          },
        },
        { signal: new AbortController().signal },
      )) as { ok: boolean; id: string; file: string; version: string | null; versionPending?: boolean };
    } finally {
      steps.push(`dispose SDK for record ${date}`);
      await ctx.fiber.dispose();
    }
  };
  // The original survives even if the previous host exited before its scheduled snapshot.
  steps.push("record before SDK stop");
  const first = await record("2031-03-03T10:00:00+08:00");
  expect(first).toMatchObject({ ok: true, version: null, versionPending: true });
  expect(source.readText(first.file)).toContain(first.id);
  steps.push("check initial unversioned record");
  expect(await core.isTracked(source, first.file)).toBe(false);
  const active = new core.Workspace(source.root);
  let finalRecord: Promise<Awaited<ReturnType<typeof record>>> | undefined;
  const ask = {
    // Simulate the last accepted tool finishing while its SDK is being stopped.
    prepareRelocation: async () => {
      steps.push("finish accepted record during SDK stop");
      finalRecord = record("2031-04-04T10:00:00+08:00");
      await finalRecord;
      steps.push("complete workspace activation after SDK shutdown");
    },
    relocate: () => {},
    close: async () => {},
  } as AskService;
  steps.push("start host for source");
  const ui = await startUi(active, { port: 0, open: false, ask, snapshotDelayMs: 20 });
  try {
    steps.push("track first record in source history");
    await expect.poll(() => core.isTracked(source, first.file), { message: steps.at(-1) }).toBe(true);
    steps.push("activate destination workspace");
    const activate = await fetch(`${ui.url}/api/product/workspaceBackup`, {
      method: "POST",
      headers: { "X-Kaitu": "1", Origin: ui.url },
      body: JSON.stringify(["activate", { root: next.root }]),
    });
    expect(activate.status).toBe(200);
    expect(active.root).toBe(next.root);
    if (!finalRecord) throw new Error("SDK shutdown did not finish the accepted tool");
    steps.push("read final SDK record");
    const second = await finalRecord;
    expect(second).toMatchObject({ ok: true, version: null, versionPending: true });
    steps.push("check final record in source history");
    expect(await core.isTracked(source, second.file)).toBe(true);
    expect(source.readText(second.file)).toContain(second.id);
    expect(next.exists(second.file)).toBe(false);
  } finally {
    steps.push("close host");
    await ui.close();
  }
});
