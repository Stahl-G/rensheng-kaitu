import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, Menu, app, dialog, shell } from "electron";
import { prepareWithProgress, showBackupProgress } from "../kaitu-backup-progress.mjs";
import { DSH_VERSION, rollback, selectPayload } from "../kaitu-loader.mjs";
import { backupStateRoot } from "../kaitu-state-backup.mjs";
import { desktopPaths } from "./kaitu-environment.mjs";

// 在原主进程导入和单实例锁之前设置，包括 Electron 的 relaunch 路径。
const progressOnly = process.env.KAITU_BACKUP_PROGRESS === "1";
const { state } = progressOnly ? { state: null } : desktopPaths();
process.env.KAITU_HOST_RESOURCES = process.resourcesPath;
const embedded = process.env.KAITU_EMBEDDED_AI === "1";
if (state) {
  if (process.env.DSH_HOME && process.env.DSH_HOME !== state)
    process.env.KAITU_INSTALLED_DSH_HOME ??= process.env.DSH_HOME;
  process.env.DSH_HOME = state;
}
app.setName("人生开图");
// Do not await Electron readiness at module top level: ready follows ESM evaluation.
if (progressOnly) {
  void showBackupProgress({ app, BrowserWindow });
} else {
  // The progress window lives in another process: waiting here cannot deadlock its ready event.
  // Keep this host before-ready until preflight completes, including embedded DSH startup.
  let failure;
  try {
    await prepareWithProgress(backupStateRoot(state, process.env.KAITU_BACKUP_ROOT), DSH_VERSION);
  } catch (error) {
    failure = error;
  }
  void boot(failure);
}

async function boot(error) {
  if (error) {
    // Never fall through to payload initialization or DSH after a failed preflight.
    await app.whenReady();
    dialog.showErrorBox("开图内核升级未完成 / Kaitu engine upgrade stopped", String(error));
    app.exit(1);
    process.exit(1);
    return;
  }
  for (const name of ["userData", "sessionData", "logs", "crashDumps"]) {
    const directory = join(
      state,
      !embedded && ["userData", "sessionData"].includes(name)
        ? "workbench-userData"
        : name === "sessionData"
          ? "userData"
          : name,
    );
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    app.setPath(name, directory);
  }
  if (embedded) {
    let visible = process.env.KAITU_AI_BACKGROUND !== "1";
    void app.whenReady().then(() => app.dock?.hide());
    app.on("kaitu:host-ready", (target) => {
      const url = URL.parse(target);
      if (url?.protocol === "http:" && url.hostname === "127.0.0.1" && url.searchParams.has("token"))
        process.stdout.write(`${JSON.stringify({ type: "kaitu:web", url: url.href })}\n`);
    });
    app.on("browser-window-created", (_event, window) => {
      window.on("show", () => {
        if (!visible) window.hide();
      });
    });
    process.on("message", (message) => {
      if (message?.type === "kaitu:focus") {
        visible = true;
        const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
        const window = windows.find((window) => window.isVisible()) ?? windows.at(-1);
        if (window) {
          if (window.isMinimized()) window.restore();
          window.show();
          window.focus();
        }
      }
      if (message?.type === "kaitu:quit") app.emit("kaitu:quit");
    });
    process.once("disconnect", () => app.emit("kaitu:quit"));
    await import("./lib/main.js");
  } else {
    // Electron emits ready only after its ESM entry finishes evaluating.
    void startWorkbench();
  }
}

async function startWorkbench() {
  try {
    const payload = selectPayload(state, process.resourcesPath);
    await import(pathToFileURL(join(payload, "dist/initialize.mjs")).href);
    const { startDesktop } = await import(pathToFileURL(join(payload, "dist/local.mjs")).href);
    await startDesktop({ app, BrowserWindow, Menu, shell, dialog });
  } catch (error) {
    await app.whenReady();
    const answer = await dialog.showMessageBox({
      type: "error",
      message: "开图启动未完成",
      detail: String(error),
      buttons: ["退出", "恢复上一版并重启"],
      defaultId: 0,
      cancelId: 0,
    });
    if (answer.response === 1) {
      try {
        rollback(state);
        app.relaunch();
      } catch (failure) {
        dialog.showErrorBox("恢复失败", String(failure));
      }
    }
    app.exit(1);
  }
}
