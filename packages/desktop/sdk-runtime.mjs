import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

import { KaituError } from "../core/dist/index.js";
import { assertDesktopIsolation } from "./environment.mjs";
import {
  connectionInfo,
  credentialRef,
  extendProviders,
  providerPatch,
  providers,
  selection,
} from "./sdk-providers.mjs";
import {
  nativeSearchInfo,
  searchProviders,
  searchSettings,
  webRuntimePatch,
} from "./sdk-search-settings.mjs";

export function sdkRuntimePatch({
  workspace,
  plugin,
  hostPlugin,
  mode,
  connection = "local-ask",
  textOnly = false,
  capabilities = false,
  hostSavesRecordVersions = false,
}) {
  const toolConfig = { workspace, connection, hostSavesRecordVersions };
  // 不挂产品埋点，也不让 RC1 新增的宿主任务、展示和提问能力扩大问问的工具范围。
  const siwc = { insert: [{ id: "chatgpt-siwc", name: join(dirname(hostPlugin), "chatgpt-siwc.mjs") }] };
  const privacy = [
    "session-telemetry-otel",
    "session-log-deepseek",
    "plugin-package-inventory-deepseek",
    "schedule",
    "tool-schedule",
    "present",
    "tool-ask-user",
  ].map((id) => ({ id, disabled: true }));
  // RC1 默认关闭此策略；保留原宿主的先读和外部修改保护。
  const defaults = [...privacy, { id: "fs-observation-policy", disabled: false }];
  // 目录中这几项是资料工具插件；账号与禁用工具的请求不启动它们，也不改已保存的启用设置。
  const workspacePlugins =
    capabilities || textOnly
      ? ["kaitu-novel-workspace", "kaitu-sf-consistency", "kaitu-fortune", "kaitu-auday"].map((id) => ({
          id,
          disabled: true,
        }))
      : [];
  // 账号服务与资料无关：不加载工作区、资料工具、技能、联网工具或会话 RPC。
  if (capabilities)
    return [
      ...defaults,
      ...workspacePlugins,
      siwc,
      { id: "sdk-jsonrpc-server", disabled: true },
      { id: "agent-instructions", disabled: true },
      { id: "skill-filesystem", disabled: true },
      { insert: [{ id: "kaitu-sdk-support", name: join(dirname(hostPlugin), "sdk-support.mjs") }] },
    ];
  // 只收发文字：不开网页和技能工具；万一还有工具被调用，宿主插件在执行前拒绝（KAITU_AGENT_TOOLS=none）。
  const web = textOnly
    ? [
        { id: "time-context", disabled: true },
        { id: "tool-web", disabled: true },
        { id: "tool-skill", disabled: true },
      ]
    : [
        ...webRuntimePatch(hostPlugin),
        {
          insert: [
            { id: "kaitu-session-reference", name: "@deepseek-ai/dsh-session-reference" },
            { id: "kaitu-file-reference", name: "@deepseek-ai/dsh-file-reference-local" },
          ],
        },
      ];
  if (mode === "full" && !textOnly)
    return [
      ...defaults,
      siwc,
      ...web,
      { id: "sdk-jsonrpc-server", disabled: true },
      { id: "sandbox-policy", config: { mode: "danger-full-access", workspaceRoot: workspace } },
      { id: "approval", config: { policy: "never" } },
      {
        insert: [
          { id: "kaitu-sdk-rpc", name: join(dirname(hostPlugin), "sdk-rpc.mjs") },
          { id: "kaitu-tools", name: plugin, config: toolConfig },
        ],
      },
    ];
  return [
    ...defaults,
    ...workspacePlugins,
    siwc,
    ...web,
    { id: "sdk-jsonrpc-server", disabled: true },
    { id: "sandbox", disabled: true },
    { id: "fs-sandbox", disabled: true },
    ...[
      "tool-bash",
      "tool-pwsh",
      "tool-jobs",
      "tool-subagent",
      "tool-subagent-fork",
      "tool-subagent-control",
      "tool-subagent-list-agents",
      "tool-workflow",
      "tool-plugin-manager",
      "bash-sandbox",
      "pwsh-sandbox",
      "shell-env",
      "ptc-runtime",
      "workflow-ptc",
    ].map((id) => ({ id, disabled: true })),
    {
      id: "skill-filesystem",
      config: {
        includeDefaultRoots: false,
        customSkillDirs: [join(workspace, ".agents/skills")],
        watch: false,
      },
    },
    {
      id: "agent-instructions",
      config: { maxBytes: 65536, projectRootMarkers: ["AGENTS.md"] },
    },
    // 只收发文字时不读工作区的 AGENTS.md 和技能，模型只看到这次给的材料。
    ...(textOnly
      ? [
          { id: "skill-filesystem", disabled: true },
          { id: "agent-instructions", disabled: true },
        ]
      : []),
    { id: "sandbox-policy", config: { mode: "workspace-write", workspaceRoot: workspace } },
    { id: "approval", config: { policy: "never" } },
    { id: "permission", disabled: true },
    { id: "tool-skill", disabled: textOnly },
    {
      insert: [
        { id: "kaitu-sdk-host", name: hostPlugin },
        { id: "kaitu-sdk-rpc", name: join(dirname(hostPlugin), "sdk-rpc.mjs") },
        { id: "kaitu-tools", name: plugin, config: toolConfig },
      ],
    },
  ];
}

// Node validates cached bytecode against the module source and its own runtime version.
// Keep this disposable data outside both the workspace and DSH's upgrade backups.
function sdkChildEnv(env, workspace) {
  if (env.NODE_COMPILE_CACHE !== undefined || env.NODE_DISABLE_COMPILE_CACHE === "1") return env;
  // Filling a fresh bytecode cache on Windows delays the first conversation.
  // Leave disk caching opt-in there for both SDK and credential helper processes.
  if (process.platform === "win32") return env;
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches")
      : env.XDG_CACHE_HOME || join(homedir(), ".cache");
  if (!isAbsolute(base)) return env;
  const cache = join(base, "kaitu-node-compile-cache");
  try {
    assertDesktopIsolation(workspace, cache);
    // Reject shared or linked directories.
    for (const dir of [base, cache]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o022)))
        return env;
    }
    return { ...env, NODE_COMPILE_CACHE: cache };
  } catch {
    return env;
  }
}

export function createSdkRuntime({
  executable,
  archive,
  home,
  workspace,
  plugin,
  hostPlugin,
  helper,
  hostSavesRecordVersions = false,
  modules = join(archive, "dsh/node_modules"),
  entry = join(modules, "@deepseek-ai/dsh-desktop-host/lib/cli.js"),
}) {
  assertDesktopIsolation(workspace, home);
  const settingsFile = join(home, "kaitu-ai.json");
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    DSH_HOME: home,
    KAITU_DSH_MODULES: modules,

    DSH_PRIMARY_RUNTIME: "",
    DSH_PERMISSION_MODE: "workspace-write",
  };
  // A desktop launch must not inherit a developer shell's model credential.
  for (const key of Object.keys(env)) if (/(?:API_KEY|AUTH_TOKEN)$/.test(key)) delete env[key];
  let childEnv;
  const getChildEnv = () => {
    childEnv ??= sdkChildEnv(env, workspace);
    return childEnv;
  };
  const readSettings = () =>
    existsSync(settingsFile)
      ? JSON.parse(readFileSync(settingsFile, "utf8"))
      : { choice: undefined, provider: "deepseek-official", model: "" };
  let directory;
  const loadDirectory = async () => {
    directory ??= credential("catalog")
      .then((entries) => {
        extendProviders(entries);
        return entries;
      })
      .catch((error) => {
        directory = undefined;
        throw error;
      });
    return directory;
  };
  const loadSettings = async (stored = readSettings()) => {
    // ChatGPT SIWC is a built-in route; it does not need the pi-ai catalog
    // subprocess before a conversation can start.
    if (stored.provider !== "chatgpt-siwc") await loadDirectory();
    if (stored.provider && !providers.some((item) => item.id === stored.provider)) await savedProviders();
    return { choice: stored.choice, ...selection(stored) };
  };
  const credential = (operation, input) =>
    new Promise((resolve, reject) => {
      const child = spawn(executable, [helper, operation], {
        env: getChildEnv(),
        stdio: ["pipe", "pipe", "ignore"],
      });
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new KaituError("AI 凭据读取超时，请重试", "AI_CREDENTIALS"));
      }, 20000);
      child.once("error", () => clearTimeout(timer));
      child.once("exit", () => clearTimeout(timer));
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.once("error", () => reject(new KaituError("无法访问 AI 凭据存储", "AI_CREDENTIALS")));
      child.once("exit", (code) => {
        if (code !== 0) reject(new KaituError("无法访问 AI 凭据存储", "AI_CREDENTIALS"));
        else {
          try {
            resolve(JSON.parse(output));
          } catch {
            reject(new KaituError("无法访问 AI 凭据存储", "AI_CREDENTIALS"));
          }
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input ? JSON.stringify(input) : "");
    });
  const searchFile = join(home, "kaitu-search.json");
  const preferredSearch = () =>
    existsSync(searchFile) ? JSON.parse(readFileSync(searchFile, "utf8")).provider : undefined;
  const describeSearch = async () => {
    const settings = await loadSettings();
    const info = await credential("search-status", { ref: credentialRef(settings.provider) });
    return searchSettings(info.search, preferredSearch(), nativeSearchInfo(settings, info.configured));
  };
  const configureSearch = async (input) => {
    const entry = searchProviders.find((item) => item.id === input?.provider);
    if (!entry) throw new KaituError("请选择网络搜索服务", "AI_CONFIG");
    if (input.remove === true) await credential("unset", { ref: entry.ref });
    else if (input.apiKey !== undefined) {
      if (typeof input.apiKey !== "string" || !input.apiKey.trim() || input.apiKey.length > 4096)
        throw new KaituError("请输入有效的搜索 API Key", "AI_KEY");
      await credential("save", { ref: entry.ref, apiKey: input.apiKey.trim() });
    } else if (!(await credential("status", { ref: entry.ref })).configured)
      throw new KaituError("请先添加这个搜索服务的 API Key", "AI_SEARCH_KEY");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(searchFile, JSON.stringify({ provider: entry.id }), { mode: 0o600 });
    return describeSearch();
  };
  // 已添加的服务商存在 DSH 的 profile 里（可以有多个）；自定义服务各自一个 id，按地址区分。
  const savedProviders = async () => {
    const rows = await api.support("providers");
    extendProviders(
      rows
        .filter((row) => row.baseURL && !providers.some((item) => item.id === row.provider))
        .map((row) => ({
          id: row.provider,
          name: new URL(row.baseURL).hostname,
          api: row.api,
          baseURL: row.baseURL,
        })),
    );
    return rows.map((row) => ({
      ...row,
      name: providers.find((item) => item.id === row.provider)?.name ?? row.provider,
    }));
  };
  const saveProvider = (settings) => api.support("saveProvider", { patch: providerPatch(settings) });
  let capabilityRuntime;
  let capabilityAbort;
  let connectionStatus;
  const activeSiwcRuntimes = new Set();
  let siwcIdentity;
  let siwcModels = [];
  let siwcGeneration = 0;
  let signingOut;
  let onboardingWarmup;
  let warmupClosing = Promise.resolve();
  const closeOnboardingWarmup = (id) => {
    const warmup = onboardingWarmup;
    if (!warmup || (id !== undefined && warmup.id !== id)) return warmupClosing;
    onboardingWarmup = undefined;
    clearTimeout(warmup.timer);
    warmup.controller.abort();
    warmupClosing = warmup.runtime.then((runtime) => runtime?.close());
    return warmupClosing;
  };
  const keepOnboardingWarmup = (warmup, idleMs = 0) => {
    clearTimeout(warmup.timer);
    // The renderer can coalesce input. Expiry still follows the last actual edit.
    const elapsed = Number.isFinite(idleMs) ? Math.max(0, idleMs) : 0;
    warmup.timer = setTimeout(
      () => void closeOnboardingWarmup(warmup.id).catch(() => {}),
      Math.max(0, 600_000 - elapsed),
    );
    warmup.timer.unref();
  };
  const onboardingWarmupRequest = ({ action, id, idleMs }) => {
    if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) return null;
    if (action === "close") return closeOnboardingWarmup(id);
    if (onboardingWarmup?.id === id) {
      if (action === "input" && !onboardingWarmup.claimed) keepOnboardingWarmup(onboardingWarmup, idleMs);
      return null;
    }
    if (action !== "open") return null;
    const stored = readSettings();
    if (stored.choice !== "builtin" || !stored.model) return null;
    // SIWC status is owned by its account host. Reuse an existing host for the check.
    if (stored.provider === "chatgpt-siwc" && !capabilityRuntime) return null;
    const closing = closeOnboardingWarmup();
    const controller = new AbortController();
    const warmup = {
      id,
      controller,
      settings: JSON.stringify(stored),
      runtime: closing
        .then(() => {
          controller.signal.throwIfAborted();
          if (warmup.settings === JSON.stringify(readSettings()))
            return api.runtime("scoped", false, "local-ask", true, controller.signal);
        })
        .catch(() => undefined),
    };
    onboardingWarmup = warmup;
    keepOnboardingWarmup(warmup);
    return null;
  };
  const siwcReady = async () => {
    const status = await api.support("siwc/status");
    return { configured: status.authenticated && status.planEnabled };
  };
  const requestSupport = async (method, input) => {
    if (!capabilityRuntime) {
      const controller = new AbortController();
      capabilityAbort = controller;
      capabilityRuntime = api
        .runtime("scoped", true, "local-ask", false, controller.signal)
        .then((runtime) => {
          runtime.onNotification((method) => {
            if (method === "runtime.exit" && capabilityAbort === controller) {
              capabilityAbort = undefined;
              capabilityRuntime = undefined;
              connectionStatus = undefined;
            }
          });
          return runtime;
        })
        .catch((error) => {
          if (capabilityAbort === controller) {
            capabilityAbort = undefined;
            capabilityRuntime = undefined;
          }
          throw error;
        });
    }
    const result = await (await capabilityRuntime).request(`kaitu/${method}`, input);
    if (method.startsWith("siwc/") && typeof result.authenticated === "boolean") {
      const identity = JSON.stringify([result.authenticated, result.planEnabled, result.activeAccountId]);
      if (siwcIdentity !== undefined && identity !== siwcIdentity) {
        connectionStatus = undefined;
        void closeOnboardingWarmup().catch(() => {});
      }
      siwcIdentity = identity;
      if (!result.authenticated) siwcModels = [];
    }
    if (method === "siwc/models") siwcModels = result;
    if (
      ["siwc/beginSignIn", "siwc/cancelSignIn", "siwc/signOut", "saveProvider"].includes(method) ||
      (method === "authPoll" && result.status !== "running")
    )
      connectionStatus = undefined;
    return result;
  };
  const api = {
    async support(method, input = {}) {
      if (method === "onboardingWarmup") return onboardingWarmupRequest(input);
      if (["siwc/beginSignIn", "siwc/cancelSignIn", "siwc/signOut"].includes(method))
        await closeOnboardingWarmup();
      if (method !== "siwc/signOut") return requestSupport(method, input);
      if (!signingOut) {
        siwcGeneration++;
        signingOut = (async () => {
          await Promise.all([...activeSiwcRuntimes].map((close) => close()));
          return requestSupport(method, input);
        })().finally(() => {
          signingOut = undefined;
          connectionStatus = undefined;
        });
      }
      return signingOut;
    },
    closeOnboardingWarmup,
    async onboardingRuntime(id) {
      const warmup = onboardingWarmup;
      if (warmup?.id === id && !warmup.claimed) {
        warmup.claimed = true;
        const runtime = await warmup.runtime;
        if (
          onboardingWarmup === warmup &&
          runtime?.alive() &&
          warmup.settings === JSON.stringify(readSettings())
        ) {
          onboardingWarmup = undefined;
          clearTimeout(warmup.timer);
          return runtime;
        }
        await closeOnboardingWarmup(id);
      }
      return api.runtime("scoped", false, "local-ask", true);
    },
    async closeSupport() {
      const closingWarmup = closeOnboardingWarmup();
      const running = capabilityRuntime;
      capabilityAbort?.abort();
      capabilityAbort = undefined;
      capabilityRuntime = undefined;
      connectionStatus = undefined;
      if (running)
        await running.then(
          (runtime) => runtime.close(),
          () => {},
        );
      await closingWarmup;
    },
    async models(input) {
      const previous = await loadSettings();
      const settings = selection(input, previous);
      if (settings.provider === "chatgpt-siwc") {
        return api.support("siwc/models");
      }
      if (settings.auth === "dsh") {
        const models = await api.support("models", { provider: settings.provider });
        return models.map((item) => ({
          id: item.id,
          name: item.name,
          image: item.inputModalities?.includes("image"),
          ...(item.reasoning?.efforts?.length ? { reasoning: item.reasoning } : {}),
        }));
      }
      const result = await credential("models", {
        settings,
        ref: credentialRef(settings.provider),
        apiKey: input.apiKey,
        useStoredKey: settings.provider !== "kaitu-custom" || settings.baseURL === previous.baseURL,
      });
      if (result.code) throw new KaituError(result.message, result.code);
      return result.models;
    },
    async settings(resolveImages = false) {
      // SIWC 状态由能力进程读取并缓存；其他服务只查本机凭据，不读模型目录。
      connectionStatus ??= (async () => {
        const settings = readSettings();
        const info =
          settings.provider === "chatgpt-siwc" && settings.choice === "builtin"
            ? await siwcReady()
            : settings.choice === "builtin"
              ? await credential("status", { ref: credentialRef(settings.provider), settings })
              : { configured: false };
        return {
          ...connectionInfo({
            ...settings,
            configured: settings.choice === "builtin" && info.configured,
          }),
          supportsImages: settings.supportsImages,
          providerName: providers.find((entry) => entry.id === settings.provider)?.name ?? settings.provider,
        };
      })().catch((error) => {
        connectionStatus = undefined;
        throw error;
      });
      const current = await connectionStatus;
      if (
        resolveImages &&
        current.configured &&
        current.supportsImages === undefined &&
        current.provider !== "chatgpt-siwc"
      ) {
        const info = await credential("model-status", { settings: readSettings() });
        current.supportsImages = info.supportsImages ?? false;
      }
      return current;
    },
    async catalogSettings(includeSaved = false) {
      // 仅 AI 设置和模型选择器显式读取完整目录；失败不能假装没有已保存服务商。
      await loadDirectory();
      let settings;
      let modelCapabilityError;
      try {
        settings = await api.settings();
      } catch {
        settings = connectionInfo({ ...(await loadSettings()), configured: false });
        modelCapabilityError = true;
      }
      const saved =
        includeSaved || !providers.some((entry) => entry.id === settings.provider)
          ? await savedProviders()
          : undefined;
      let models = siwcModels;
      if (settings.provider === "chatgpt-siwc" && !modelCapabilityError) {
        try {
          models = await api.models({ provider: "chatgpt-siwc" });
        } catch {
          modelCapabilityError = true;
        }
      }
      if (saved) {
        if (models.length)
          saved.push({
            provider: "chatgpt-siwc",
            name: "ChatGPT 计划",
            models: models.map((model) => model.id),
          });
      }
      let modelCapabilities = settings.provider === "chatgpt-siwc" && !modelCapabilityError ? models : [];
      if (settings.provider !== "chatgpt-siwc" && settings.auth === "dsh") {
        try {
          modelCapabilities = await api.models({ provider: settings.provider, auth: "dsh" });
        } catch {
          modelCapabilityError = true;
        }
      }
      return {
        ...settings,
        providers,
        ...(saved ? { saved } : {}),
        ...(modelCapabilities.length ? { modelCapabilities } : {}),
        ...(modelCapabilityError ? { modelCapabilityError } : {}),
        search: await describeSearch(),
      };
    },
    async configure(input) {
      await closeOnboardingWarmup();
      connectionStatus = undefined;
      await loadDirectory();
      if (input.search !== undefined) return configureSearch(input.search);
      if (input.choice !== "builtin" && input.choice !== "external")
        throw new KaituError("请选择 AI 连接方式", "AI_CONFIG");
      let settings;
      try {
        settings = { choice: input.choice, ...selection(input, await loadSettings()) };
      } catch (error) {
        throw new KaituError(error.message, "AI_CONFIG");
      }
      if (input.choice === "builtin") {
        if (!settings.model) throw new KaituError("请选择或填写模型 ID", "AI_MODEL");
        if (settings.provider === "kaitu-custom") {
          const host = new URL(settings.baseURL).hostname;
          const id = `custom-${host.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}`;
          extendProviders([{ id, name: host, api: settings.api, baseURL: settings.baseURL }]);
          settings = { ...settings, provider: id };
        }
        if (
          input.apiKey !== undefined &&
          (typeof input.apiKey !== "string" || !input.apiKey.trim() || input.apiKey.length > 4096)
        )
          throw new KaituError("请输入有效 API Key", "AI_KEY");
        if (
          settings.provider === "kaitu-custom" &&
          settings.baseURL !== (await loadSettings()).baseURL &&
          !input.apiKey
        )
          throw new KaituError("更换 Base URL 后请填入该服务的 API Key", "AI_KEY");
        if (settings.provider === "chatgpt-siwc") {
          const models = await api.support("siwc/models");
          const model = models.find((item) => item.id === settings.model);
          if (!model) throw new KaituError("模型不在当前账号目录中，请刷新模型列表", "AI_MODEL");
          if (input.reasoningEffort === null) {
            const defaultEffort = model.reasoning?.defaultEffort;
            if (!defaultEffort) throw new KaituError("该模型未提供默认推理档位", "AI_MODEL");
            settings.reasoningEffort = defaultEffort;
          }
          if (
            settings.reasoningEffort &&
            !model.reasoning?.efforts?.some((effort) => effort.id === settings.reasoningEffort)
          )
            throw new KaituError("该模型没有提供所选推理档位", "AI_MODEL");
          settings.supportsImages = model.image;
          settings.auth = "dsh";
        } else {
          if (input.reasoningEffort !== undefined) {
            if (settings.auth !== "dsh") throw new KaituError("该服务未提供推理档位", "AI_MODEL");
            const model = (
              await api.models({ provider: settings.provider, model: settings.model, auth: "dsh" })
            ).find((item) => item.id === settings.model);
            if (input.reasoningEffort === null) {
              const defaultEffort = model?.reasoning?.defaultEffort;
              if (!defaultEffort) throw new KaituError("该模型未提供默认推理档位", "AI_MODEL");
              settings.reasoningEffort = defaultEffort;
            }
            if (!model?.reasoning?.efforts?.some((effort) => effort.id === settings.reasoningEffort))
              throw new KaituError("该模型没有提供所选推理档位", "AI_MODEL");
          }
          const ref = credentialRef(settings.provider);
          // 切回已添加过的服务商和模型时只确认 Key 还在，不再发验证请求。
          const known =
            !input.apiKey &&
            (await savedProviders()).some(
              (row) => row.provider === settings.provider && row.models.includes(settings.model),
            );
          const result =
            settings.auth === "dsh" || (known && !input.apiKey)
              ? await credential("status", { settings, ref })
              : await credential("validate", { settings, ref, apiKey: input.apiKey?.trim() });
          if (!result.configured)
            throw new KaituError(result.message ?? "请先完成此服务的登录", result.code ?? "AI_AUTH");
          if (input.apiKey) await credential("save", { ref, apiKey: input.apiKey.trim() });
          await saveProvider(settings);
        }
      }
      mkdirSync(home, { recursive: true, mode: 0o700 });
      writeFileSync(settingsFile, JSON.stringify(settings), { mode: 0o600 });
      // Another read can have cached the old connection while this save awaited validation.
      connectionStatus = undefined;
      return api.settings();
    },
    async runtime(
      mode = "scoped",
      capabilities = false,
      connection = "local-ask",
      textOnly = false,
      signal = undefined,
      useProfileRoute = true,
    ) {
      const siwcEpoch = siwcGeneration;
      if (!["scoped", "full"].includes(mode)) throw new Error("无效模式");
      // 能力进程只用来读写服务商和登录，不需要当前选中的模型。
      // configure() has already saved custom routes in the SDK profile. Ask the
      // conversation process to verify its live route before resolving the model.
      // Older settings and nonstandard profiles still use provider discovery.
      const stored = capabilities ? {} : readSettings();
      let settings;
      let profileRoute;
      if (
        useProfileRoute &&
        stored.choice === "builtin" &&
        stored.provider?.startsWith("custom-") &&
        stored.baseURL &&
        stored.api &&
        stored.auth !== "dsh"
      ) {
        try {
          const custom = selection({ ...stored, provider: "kaitu-custom" });
          settings = { choice: stored.choice, ...custom, provider: stored.provider };
          profileRoute = providerPatch(custom)[0].config.providers["kaitu-custom"];
          profileRoute.apiKeyEnv = credentialRef(settings.provider);
        } catch {
          // Old app settings may omit route details that the SDK profile can still resolve.
        }
      }
      // Older custom connections already store the entire route in the app settings.
      // A text-only turn can validate that route locally without loading the service catalog.
      if (textOnly && stored.choice === "builtin" && stored.provider === "kaitu-custom")
        settings = { choice: stored.choice, ...selection(stored) };
      settings ??= capabilities ? {} : await loadSettings(stored);
      if (!capabilities) {
        const info =
          settings.provider === "chatgpt-siwc"
            ? await siwcReady()
            : await credential("model-status", { ref: credentialRef(settings.provider), settings });
        settings.supportsImages ??= info.supportsImages;
        if (settings.choice !== "builtin" || !info.configured)
          throw new KaituError("请先连接内置 AI", "AI_CONNECTION");
      }
      const profile = join(
        home,
        `kaitu-sdk-${capabilities ? "capabilities" : `${mode}-${connection}${textOnly ? "-text" : ""}`}.patch.json`,
      );
      mkdirSync(home, { recursive: true, mode: 0o700 });
      writeFileSync(
        profile,
        JSON.stringify([
          ...(capabilities || profileRoute ? [] : providerPatch(settings)),
          ...sdkRuntimePatch({
            workspace,
            plugin,
            hostPlugin,
            mode,
            connection,
            textOnly,
            capabilities,
            hostSavesRecordVersions,
          }),
        ]),
        {
          mode: 0o600,
        },
      );
      const { JsonRpcLineTransport } = await import(
        pathToFileURL(createRequire(join(modules, "package.json")).resolve("@deepseek-ai/dsh-sdk-protocol"))
          .href
      );
      signal?.throwIfAborted();
      if (settings.provider === "chatgpt-siwc" && (signingOut || siwcEpoch !== siwcGeneration))
        throw new KaituError("ChatGPT 连接已退出，请重新连接", "AI_CONNECTION");
      const child = spawn(executable, ["--expose-internals", entry, "--profile", "sdk", "--patch", profile], {
        // 宿主只在本机程序目录启动；会话 cwd 由 initialize 明确传入，避免启动器读取资料里的 .env。
        cwd: home,
        env: {
          ...getChildEnv(),
          DSH_PERMISSION_MODE: mode === "full" && !textOnly ? "danger-full-access" : "workspace-write",
          KAITU_AGENT_MODE: capabilities ? undefined : textOnly ? "scoped" : mode,
          KAITU_AGENT_CONNECTION: capabilities ? undefined : connection,
          KAITU_AGENT_TOOLS: capabilities ? undefined : textOnly ? "none" : "",
          KAITU_DIR: capabilities ? undefined : workspace,
        },
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "ignore"],
      });
      const listeners = new Set();
      const active = new Set();
      const rpc = new JsonRpcLineTransport(child.stdout, child.stdin);
      let dead = false;
      let closing;
      child.stdin.on("error", () => {});
      const failed = () => {
        if (dead) return;
        dead = true;
        rpc.close();
        for (const sessionId of active)
          for (const listener of listeners)
            listener("session.status", {
              sessionId,
              status: "idle",
              error: "内置 AI 已退出，请重新连接后继续",
            });
        active.clear();
        for (const listener of listeners) listener("runtime.exit", {});
      };
      child.once("error", failed);
      child.once("exit", failed);
      rpc.onNotification((method, params) => {
        if (method === "session.status" && params.status === "idle") active.delete(params.sessionId);
        for (const listener of listeners) listener(method, params);
      });
      rpc.start();
      const close = () => {
        closing ??= (async () => {
          if (dead) {
            activeSiwcRuntimes.delete(close);
            return;
          }
          try {
            await rpc.request("shutdown", {}, AbortSignal.timeout(1500));
          } catch {
            /* EOF continues shutdown. */
          }
          child.stdin.end();
          const wait = (ms) =>
            new Promise((resolve) => {
              if (dead) return resolve();
              const done = () => {
                clearTimeout(timer);
                child.off("exit", done);
                resolve();
              };
              const timer = setTimeout(done, ms);
              child.once("exit", done);
            });
          await wait(4000);
          if (!dead) {
            if (process.platform === "win32") child.kill("SIGTERM");
            else process.kill(-child.pid, "SIGTERM");
            await wait(2000);
          }
          if (!dead) {
            if (process.platform === "win32") child.kill("SIGKILL");
            else process.kill(-child.pid, "SIGKILL");
            await wait(2000);
          }
          rpc.close();
          activeSiwcRuntimes.delete(close);
        })();
        return closing;
      };
      if (!capabilities && settings.provider === "chatgpt-siwc") activeSiwcRuntimes.add(close);
      try {
        const initialized = await rpc.request(
          "initialize",
          capabilities
            ? { capabilities: true }
            : {
                cwd: workspace,
                provider: settings.provider,
                model: settings.model,
                ...(profileRoute ? { profileRoute } : {}),
                ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
              },
          signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
        );
        if (profileRoute && initialized?.profileRouteChanged) {
          await close();
          return api.runtime(mode, capabilities, connection, textOnly, signal, false);
        }
      } catch {
        await close();
        throw new KaituError("内置 AI 未能初始化，请检查连接设置后重试", "AI_CONNECTION");
      }
      return {
        alive: () => !dead && !closing && child.exitCode === null && child.signalCode === null,
        request(method, params) {
          if (dead) throw new KaituError("内置 AI 已退出", "AI_RUNTIME_EXIT");
          if (method === "session/prompt") active.add(params.sessionId);
          return rpc.request(
            method,
            params,
            method === "session/wait" ? undefined : AbortSignal.timeout(20000),
          );
        },
        onNotification(listener) {
          listeners.add(listener);
          if (dead)
            queueMicrotask(() => {
              if (listeners.has(listener)) listener("runtime.exit", {});
            });
          return () => listeners.delete(listener);
        },
        close,
      };
    },
  };
  return api;
}
