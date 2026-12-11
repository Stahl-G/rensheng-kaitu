import { isAbsolute } from "node:path";
import { initWorkspace } from "./init.js";
import { upgradeWorkspace } from "./upgrade.js";
import { Workspace, defaultRoot } from "./workspace.js";

// The host can terminate this process even when File Provider stalls a synchronous syscall.
process.once("message", async ({ root }: { root?: string }) => {
  try {
    let ws = new Workspace(root ?? defaultRoot(), { deferOverview: true });
    if (
      !ws.exists(".kaitu/config.json") &&
      !ws.isUnavailable(".kaitu/config.json") &&
      ws.exists("WORKSPACE-MOVED.md")
    ) {
      const target = /^当前位置：(.+)$/m.exec(ws.readText("WORKSPACE-MOVED.md"))?.[1];
      if (target && isAbsolute(target)) ws = new Workspace(target, { deferOverview: true });
    }
    if (ws.isUnavailable(".kaitu/config.json")) throw new Error("工作区配置尚未从云盘下载");
    if (ws.exists(".kaitu/config.json")) await upgradeWorkspace(ws);
    else ws = await initWorkspace(ws.root, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    process.send?.({ root: ws.root, cloud: ws.isCloud, icloud: ws.isICloud });
  } catch (error) {
    process.send?.({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    process.disconnect();
  }
});
