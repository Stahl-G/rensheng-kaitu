import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { initWorkspace } from "@kaitu/core";
import { expect, test, vi } from "vitest";
import { type AskEvent, createAskService } from "../../cli/src/ui/ask.js";
// @ts-expect-error Desktop adapters run as native ESM.
import { createSdkRuntime } from "../sdk-runtime.mjs";

// The real DSH subprocess talks only to this loopback provider with a synthetic key.
test.for(["matching", "changed"] as const)(
  "SDK streams and restores history with a %s custom route",
  async (route, { onTestFailed, onTestFinished, signal }) => {
    const started = performance.now();
    const stages: { stage: string; elapsedMs: number }[] = [];
    const mark = (stage: string) =>
      stages.push({ stage, elapsedMs: Math.round(performance.now() - started) });
    onTestFailed(() => console.error("Synthetic SDK lifecycle:", JSON.stringify(stages)));
    const running = exercise(signal, mark, route);
    // A Vitest body timeout does not join the asynchronous body. Join its real
    // shutdown before the suite-level HOME cleanup (Windows won't delete open handles).
    onTestFinished(async () => {
      try {
        await running;
      } catch (error) {
        // Ordinary failures already reach the body; preserve a distinct cleanup error after cancellation.
        if (signal.aborted && error !== signal.reason) throw error;
      }
    });
    await running;
    // Starts real DSH three times: about 12 s on a normal Windows runner, past 15 s on a slow one.
  },
  30_000,
);

async function exercise(signal: AbortSignal, mark: (stage: string) => void, route: "matching" | "changed") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kaitu-sdk-stream-")));
  const requests: Record<string, unknown>[] = [];
  const paths: string[] = [];
  let finish = () => {};
  const completed = Promise.withResolvers<void>();
  const streamed = Promise.withResolvers<void>();
  const stopWaiting = () => {
    streamed.resolve();
    completed.resolve();
    finish();
  };
  signal.addEventListener("abort", stopWaiting, { once: true });
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const part of request) raw += part;
    const body = JSON.parse(raw);
    requests.push(body);
    paths.push(request.url ?? "");
    mark(body.stream ? "provider.stream.request" : "provider.request");
    if (!body.stream) {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
      return;
    }
    response.setHeader("Content-Type", "text/event-stream");
    const chunk = (delta: object, finishReason: string | null = null) =>
      response.write(
        `data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
      );
    chunk({ role: "assistant", reasoning_content: "<signature>synthetic</signature>\nThought" });
    chunk({ content: "Synthetic " });
    mark("provider.first-chunks-written");
    finish = () => {
      if (response.writableEnded || response.destroyed) return;
      chunk({ content: "answer" });
      chunk({}, "stop");
      response.end("data: [DONE]\n\n");
    };
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const hostname = route === "matching" ? "127.0.0.1" : "localhost";
  const url = `http://${hostname}:${(server.address() as { port: number }).port}`;
  let ask: ReturnType<typeof createAskService> | undefined;
  let sdk: ReturnType<typeof createSdkRuntime> | undefined;
  try {
    const ws = await initWorkspace(join(root, "workspace"));
    mark("workspace.ready");
    const home = join(root, "app");
    const cli = createRequire(new URL("../../cli/package.json", import.meta.url));
    const make = () => {
      signal.throwIfAborted();
      sdk = createSdkRuntime({
        executable: process.execPath,
        modules: resolve("packages/cli/node_modules"),
        entry: cli.resolve("@deepseek-ai/dsh/lib/bin.js"),
        home,
        workspace: ws.root,
        plugin: resolve("packages/cli/dist/engine/sdk-plugin.mjs"),
        hostPlugin: resolve("packages/cli/dist/engine/sdk-host.mjs"),
        helper: resolve("packages/cli/dist/engine/sdk-credentials.mjs"),
      });
      return createAskService({
        state: home,
        workspace: ws.root,
        runtime: (mode, connection, textOnly) => sdk.runtime(mode, false, connection, textOnly, signal),
        settings: (images) => sdk.settings(images),
        configure: (input) => sdk.configure(input),
        dispose: () => sdk.closeSupport(),
      });
    };
    ask = make();
    await ask.configure({
      choice: "builtin",
      provider: "kaitu-custom",
      model: "synthetic-model",
      api: "openai-completions",
      baseURL: url,
      apiKey: "synthetic-loopback-key",
      supportsImages: true,
    });
    mark("configuration.saved");
    await ask.close();
    const settingsFile = join(home, "kaitu-ai.json");
    // The SDK profile still serves the originally configured endpoint.
    if (route === "changed") {
      const stored = JSON.parse(readFileSync(settingsFile, "utf8"));
      writeFileSync(settingsFile, JSON.stringify({ ...stored, baseURL: `${url}/obsolete` }));
    }
    const settings = readFileSync(settingsFile);
    const beforeRestart = paths.length;
    ask = make();
    const starts = vi.spyOn(sdk, "runtime");
    expect(await ask.settings()).toMatchObject({
      configured: true,
      model: "synthetic-model",
      baseURL: route === "matching" ? url : `${url}/obsolete`,
    });
    mark("settings.restored");
    const row = await ask.create();
    mark("session.created");
    expect(paths).toHaveLength(beforeRestart);
    const events: AskEvent[] = [];
    ask.subscribe(row.id, (event) => {
      events.push(event);
      mark(`event.${event.type}${event.type === "session.status" ? `.${event.data.status}` : ""}`);
      if (event.type === "assistant/delta" && event.data.text === "Synthetic ") streamed.resolve();
      if (event.type === "session.status" && event.data.status === "idle") completed.resolve();
    });
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await ask.send(row.id, "Synthetic question", [
      { data: png, mimeType: "image/png" },
      {
        kind: "file",
        data: Buffer.from("Synthetic attachment").toString("base64"),
        mimeType: "text/plain",
        name: "synthetic.txt",
      },
    ]);
    mark("send.accepted");
    // Observe the actual stream event rather than sleeping.
    await streamed.promise;
    signal.throwIfAborted();
    await expect(ask.send(row.id, "Another question")).rejects.toMatchObject({ code: "AI_CONNECTION" });
    await expect(ask.configure({ choice: "external" })).rejects.toMatchObject({ code: "AI_CONNECTION" });
    mark("first-delta.observed");
    finish();
    await completed.promise;
    signal.throwIfAborted();
    mark("session.completed");
    expect(paths.slice(beforeRestart)).toEqual(["/chat/completions"]);
    expect(ask.events(row.id).filter((event) => event.type === "user/message")).toHaveLength(1);
    if (route === "matching") expect(starts).toHaveBeenCalledTimes(1);
    else expect(starts.mock.calls.length).toBeGreaterThan(1);
    const answer = ask.events(row.id).find((event) => event.type === "assistant/message");
    expect(answer?.data.message).toMatchObject({
      content: [
        { type: "reasoning", text: "<signature>synthetic</signature>\nThought" },
        { type: "text", text: "Synthetic answer" },
      ],
    });
    expect(events.at(-1)?.data).toMatchObject({ status: "idle" });
    expect(JSON.stringify(requests.filter((body) => body.stream))).toMatch(
      /data:image\/(?:png|webp);base64,/,
    );
    expect(ask.events(row.id).find((event) => event.type === "user/message")?.data.content).toMatchObject([
      { type: "text", text: "Synthetic question" },
      { type: "image" },
      { type: "file", attachment: expect.objectContaining({ name: "synthetic.txt" }) },
    ]);
    const names = requests
      .filter((body) => body.stream)
      .flatMap((body) => (body.tools as { function?: { name?: string } }[] | undefined) ?? [])
      .map((tool) => tool.function?.name);
    expect(names).toContain("kaitu_status");
    expect(names).not.toContain("schedule_create");
    expect(names).not.toContain("schedule_list");
    expect(names).not.toContain("ask_user_question");
    const history = ask.events(row.id);
    await ask.close();
    ask = make();
    expect(ask.events(row.id)).toEqual(history);
    expect(ask.events(row.id).some((event) => event.type === "assistant/delta")).toBe(false);
    expect(readFileSync(join(home, "kaitu-ai.json"))).toEqual(settings);
    expect((await ask.settings()).configured).toBe(true);
  } finally {
    signal.removeEventListener("abort", stopWaiting);
    mark("cleanup.start");
    finish();
    await ask?.close();
    mark("cleanup.runtime-closed");
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  }
}
