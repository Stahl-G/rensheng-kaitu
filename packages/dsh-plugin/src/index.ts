import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type { TypertContribution } from "@deepseek-ai/dsh-typert-registry";
import { CollectorService } from "@kaitu/channels/collectors";
import { startPhoneSnapshots } from "@kaitu/core";
import {
  KaituError,
  Workspace,
  startProjectGithubSync,
  startWeatherSync,
  startWorkspaceBackup,
} from "@kaitu/core";
import { TYPERT as contribution } from "../lib/typert.host.js";
import { startCalendarLoop } from "./calendar-loop.js";
import type { MutationQueue, SkillContext, Context as ToolContext } from "./dsh.js";
import { KaituFinanceService } from "./finance-service.js";
import { startInboxLoop } from "./inbox-loop.js";
import { KaituOverviewService } from "./overview-service.js";
import { setupSchedules } from "./schedules.js";
import { registerSkills } from "./skills.js";
import { type Config, apply as applyTools } from "./tools.js";

export { KaituFinanceService } from "./finance-service.js";
export { KaituOverviewService } from "./overview-service.js";
export type { Config } from "./tools.js";
export const name = "kaitu";
export const inject = ["tools", "systemPrompt", "skills", "typert"];

export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  if (config.workspace !== undefined && !isAbsolute(config.workspace))
    throw new Error("workspace 必须是绝对路径");
  let ws: Workspace | undefined;
  let failure: string | null = null;
  const workspace = () => {
    if (!ws) throw new KaituError(failure ?? "正在打开开图工作区", "CLOUD_UNAVAILABLE");
    return ws;
  };
  const queue = applyTools(ctx as unknown as ToolContext, config, workspace);
  ctx.effect(() => () => queue(async () => {}));
  ctx.typert.register(contribution as TypertContribution);
  let collectors: CollectorService | undefined;
  const getCollectors = () => {
    collectors ??= new CollectorService(workspace());
    return collectors;
  };
  const overview = new KaituOverviewService(ctx, config, workspace, queue, getCollectors, {}, () =>
    ws ? undefined : { loading: failure === null, data: null, error: failure },
  );
  new KaituFinanceService(ctx, config, workspace, queue);
  const refreshSkills = registerSkills(ctx as unknown as SkillContext, () => ws);
  const unavailable = (reason: string) => {
    failure = `开图工作区暂不可用，请确认资料已下载后重新加载插件。
${reason}`;
    ctx.logger.warn(failure);
    overview.notifyHome();
  };
  // Both locations are in the installation. Never probe the configured workspace in the host.
  const entry = ["./workspace-startup.js", "../../core/dist/workspace-startup.js"]
    .map((path) => new URL(path, import.meta.url))
    .find((url) => existsSync(url));
  if (!entry) {
    unavailable("缺少工作区启动组件");
    return;
  }
  const child = fork(fileURLToPath(entry), [], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  let active = true;
  const stop = () => {
    if (!active) return;
    active = false;
    clearTimeout(deadline);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  const fail = (reason: string) => {
    if (!active) return;
    stop();
    unavailable(reason);
  };
  const deadline = setTimeout(() => fail("打开工作区超时"), 2500);
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  ctx.effect(() => () => {
    stop();
    // A killed process may still be stuck in the kernel. Disposal must release the host too.
    return new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 250);
      void closed.then(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  });
  child.once("error", (error) => fail(error.message));
  child.once("exit", () => fail("工作区启动进程已退出"));
  child.once("message", (result: { root?: string; cloud: boolean; icloud: boolean; error?: string }) => {
    if (!active) return;
    if (!result.root) return fail(result.error ?? "无法打开工作区");
    stop();
    ws = new Workspace(result.root, { prepared: result });
    overview.notifyHome();
    refreshSkills();
    try {
      if (config.automation !== false) startAutomation(ctx, ws, config, queue, getCollectors());
    } catch (error) {
      ctx.logger.warn(`开图自动化初始化失败：${String(error)}`);
    }
  });
  child.send({ root: config.workspace }, (error) => {
    if (error) fail(error.message);
  });
}

function startAutomation(
  ctx: Context,
  ws: Workspace,
  config: Config,
  queue: MutationQueue,
  collectors: CollectorService,
) {
  ctx.effect(() => startWorkspaceBackup(ws));
  ctx.effect(() => startProjectGithubSync(ws));
  ctx.effect(() => startWeatherSync().stop);
  ctx.effect(() => startPhoneSnapshots(ws, (error) => ctx.logger.warn(String(error)), queue));
  collectors.start();
  ctx.effect(() => () => collectors.stop());
  ctx.effect(() => startCalendarLoop(ws, queue));
  const stop = startInboxLoop(ws, 60000, queue);
  ctx.effect(() => stop);
  ctx.inject(["schedule", "sessionController", "sessions"], (services) => {
    services.effect(() => {
      let pending: Promise<void> | undefined;
      const run = () => {
        if (pending) return;
        pending = setupSchedules(
          services as unknown as Parameters<typeof setupSchedules>[0],
          ws,
          config.enableAutomation,
        )
          .then(() => {
            if (process.env.KAITU_EMBEDDED_AI === "1")
              process.stdout.write(`${JSON.stringify({ type: "kaitu:automation", ready: true })}\n`);
          })
          .catch((error: unknown) => {
            if (process.env.KAITU_EMBEDDED_AI === "1")
              process.stdout.write(`${JSON.stringify({ type: "kaitu:automation", ready: false })}\n`);
            services.logger.warn(`开图自动化初始化失败：${String(error)}`);
          })
          .finally(() => {
            pending = undefined;
          });
      };
      const timer = setInterval(run, 5000);
      timer.unref();
      run();
      return async () => {
        clearInterval(timer);
        await pending;
      };
    });
  });
}
