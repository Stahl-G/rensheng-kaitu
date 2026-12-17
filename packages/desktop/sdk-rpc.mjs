import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const resolveModule = createRequire(join(process.env.KAITU_DSH_MODULES, "package.json")).resolve;
const load = (name) => import(pathToFileURL(resolveModule(name)).href);
const [
  { JsonRpcLineTransport },
  { HarnessSdkJsonRpcServer },
  { setSandboxMode },
  { setApprovalPolicy },
  { admitEncodedImages, admitEncodedFile },
  { BlockAssembler },
] = await Promise.all([
  load("@deepseek-ai/dsh-sdk-protocol"),
  load("@deepseek-ai/dsh-sdk-jsonrpc-server"),
  load("@deepseek-ai/dsh-sandbox-policy"),
  load("@deepseek-ai/dsh-user-approval"),
  load("@deepseek-ai/dsh-attachment"),
  load("@deepseek-ai/dsh-llm"),
]);
export const name = "kaitu-sdk-rpc";
export const inject = [
  "sdkAppStartup",
  "loader",
  "agents",
  "workingDirectory",
  "sessionPersistence",
  "fs",
  "attachments",
];

export function apply(ctx) {
  const transport = new JsonRpcLineTransport(process.stdin, process.stdout);
  const sdk = new HarnessSdkJsonRpcServer(ctx, transport);
  const opened = new Set();
  const streams = new Map();
  // The SDK publishes durable messages; its live Agent frames need a separate bridge.
  ctx.on("agent/assistant-stream", ({ agent, frame }) => {
    const sessionId = String(agent.session.id);
    if (!opened.has(sessionId)) return;
    if (frame.type === "start") streams.set(sessionId, new BlockAssembler());
    else if (frame.type === "end") {
      streams.delete(sessionId);
      transport.notify("session.event", {
        sessionId,
        event: { type: "assistant/delta", seq: frame.revision, data: { text: "" } },
      });
    } else {
      const stream = streams.get(sessionId);
      if (!stream) return;
      stream.push(frame.chunk);
      if (frame.chunk.type !== "text-delta") return;
      transport.notify("session.event", {
        sessionId,
        event: {
          type: "assistant/delta",
          seq: frame.revision,
          data: {
            text: stream
              .blocks()
              .filter((block) => block.type === "text")
              .map((block) => block.text)
              .join("\n"),
          },
        },
      });
    }
  });
  let initialized = false;
  let shutdown;
  const close = () => {
    shutdown ??= (async () => {
      await sdk.shutdown();
    })();
    return shutdown;
  };
  const resume = async (sessionId, stored) => {
    if (stored && stored.header.cwd !== process.env.KAITU_DIR) throw new Error("会话不属于此工作区");
    const result = await sdk.handleRequest("session/resume", { sessionId });
    const session = ctx.agents.get(sessionId).session;
    setSandboxMode(
      session,
      process.env.KAITU_AGENT_MODE === "full" ? "danger-full-access" : "workspace-write",
    );
    setApprovalPolicy(session, "never");
    opened.add(sessionId);
    return result;
  };
  transport.onRequest(async (method, params) => {
    if (method === "initialize") {
      await ctx.loader.await();
      if (params.cwd !== process.env.KAITU_DIR) throw new Error("工作区不匹配");
      if (params.profileRoute) {
        const adapter = ctx
          .get("configEditor")
          ?.entries()
          .find((entry) => entry.options.id === "llm-pi-ai");
        const options = adapter?.options;
        const route = options?.config?.providers?.[params.provider];
        if (
          options?.name !== "@deepseek-ai/dsh-llm-pi-ai" ||
          adapter.disabled ||
          !isDeepStrictEqual(route, params.profileRoute)
        )
          return { profileRouteChanged: true };
      }
      const result = await sdk.initialize(params);
      initialized = true;
      return result;
    }
    if (method === "session/prompt") {
      if (!initialized || shutdown) throw new Error("AI 尚未就绪");
      const id = params.sessionId;
      if (typeof id !== "string" || !/^session-[\w-]+$/.test(id)) throw new Error("无效会话");
      // Admit a persisted identity once; the SDK owns restoration and Agent disposal.
      if (!opened.has(id)) {
        const stored = await ctx.sessionPersistence.stat(id);
        if (stored) await resume(id, stored);
        opened.add(id);
      }
      const blocks = params.contentBlocks;
      if (
        !Array.isArray(blocks) ||
        blocks.some(
          (block) =>
            !["text", "image", "file"].includes(block.type) ||
            (block.type === "text" ? typeof block.text !== "string" : typeof block.data !== "string"),
        )
      )
        throw new Error("消息内容无效");
      const imageBlocks = blocks.filter((block) => block.type === "image");
      const images = await admitEncodedImages(
        ctx.get("attachments"),
        imageBlocks.map((image) => ({
          data: image.data,
          mediaType: image.mimeType,
          name: image.name,
        })),
      );
      let imageIndex = 0;
      const content = [];
      for (const block of blocks) {
        if (block.type === "text") content.push(block);
        else if (block.type === "image") content.push({ type: "image", attachment: images[imageIndex++] });
        else {
          const attachment = await admitEncodedFile(ctx.get("attachments"), {
            data: block.data,
            name: block.name,
          });
          ctx.get("kaituAttachmentPaths")?.add(ctx.attachments.fileHostPath(attachment));
          content.push({ type: "file", attachment });
        }
      }
      return sdk.prompt({ ...params, contentBlocks: content });
    }
    if (method === "session/resume") {
      return resume(params.sessionId, await ctx.sessionPersistence.stat(params.sessionId));
    }
    if (method === "session/working-directory/get") {
      const result = await sdk.handleRequest(method, params);
      opened.add(params.sessionId);
      return result;
    }
    if (method === "session/cancel") {
      const agent = ctx.agents.get(params.sessionId);
      if (!agent) throw new Error("会话尚未打开");
      agent.cancel({ kind: "user" }, { keepInbox: true });
      return { accepted: true };
    }
    if (method === "session/wait") return sdk.handleRequest(method, params);

    if (method === "shutdown") {
      await close();
      const { Context } = await load("@deepseek-ai/cordis");
      setImmediate(() => {
        void transport
          .flush()
          .then(() => ctx[Context.root].fiber.dispose())
          .finally(() => process.exit(0));
      });
      return {};
    }
    throw new Error("未知 SDK 请求");
  });
  ctx.effect(() => {
    transport.start();
    return async () => {
      await close();
      transport.close();
    };
  });
}
