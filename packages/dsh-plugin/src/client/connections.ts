import type { Locale } from "./i18n.js";

export function aiHandover(workspace: string, prompt = "", locale: Locale = "zh-CN") {
  if (locale === "en")
    return `Continue from my Kaitu workspace: ${workspace}\nRead AGENT-README.md and OVERVIEW.md first, then read the relevant handover notes.${prompt ? `\nTask: ${prompt}` : ""}`;
  return `请接续我的开图工作区：${workspace}\n先读 AGENT-README.md 和 OVERVIEW.md，再读相关交接。${prompt ? `\n这次要处理：${prompt}` : ""}`;
}
