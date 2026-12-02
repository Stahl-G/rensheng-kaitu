import type { ExplorationData } from "../types.js";
import type { Locale } from "./i18n.js";

const messages: Record<string, string> = {
  读资料: "Reading sources",
  搜索: "Searching",
  整理: "Organizing suggestions",
  "请先在 AI 与连接中连接 AI，再来生成方向": "Connect an AI to generate suggestions.",
  "生成建议超时，请重试或检查 AI 连接": "Generating suggestions timed out. Retry or check the AI connection.",
  "AI 没有返回可用方向，请重试": "AI returned no usable directions. Try again.",
  "AI 返回的建议格式不对，请重试": "AI returned an invalid suggestion format. Try again.",
  "建议未完成，请检查 AI 连接后重试": "Couldn’t generate suggestions. Check the AI connection and try again.",
  "AI 的回答读不出来，请再试一次": "Couldn’t read the AI response. Try again.",
  找不到方向或尝试记录: "Direction or experiment not found.",
  "记录已经更新，请重新读取后修改": "The record changed. Reload it before editing.",
  "记录已更改或正在保存。请读取最新版，核对后再修改。":
    "The record changed or is being saved. Reload the latest version and review it before editing.",
  关联资料必须是列表: "Provide linked sources as a list.",
  关联资料不完整: "The linked source is incomplete.",
  找不到关联决策: "Linked decision not found.",
  来源链接不能含登录信息: "Remove the credentials from the source URL.",
  关联来源超出范围: "The source is outside the workspace.",
  未知的关联资料类型: "Unknown linked source type.",
  "方向调整由用户决定，AI 可追加依据或建议":
    "Only you can change a direction. AI can add evidence or suggestions.",
  "先采纳或恢复方向，再安排新尝试": "Adopt or resume the direction before planning an experiment.",
  "先记录实际观察结果，再判断尝试或假设":
    "Record the observed result before assessing the experiment or hypothesis.",
  尝试不属于这个方向: "This experiment belongs to another direction.",
  找不到关联资料: "Linked source not found.",
};

export function directionMessage(message: string, locale: Locale): string {
  if (message === "建议已保存，请选择感兴趣的方向")
    return locale === "en" ? "Suggestions saved" : "建议已保存";
  return locale === "en" && Object.hasOwn(messages, message) ? (messages[message] ?? message) : message;
}

const history: Record<string, string> = {
  "AI 提议方向": "AI suggested a direction",
  建立方向: "Created direction",
  收藏方向: "Saved direction",
  取消收藏: "Removed from saved directions",
  调整方向: "Edited direction",
  "方向状态：AI 建议": "Direction status: AI suggestion",
  "方向状态：进行中": "Direction status: In progress",
  "方向状态：暂停": "Direction status: Paused",
  "方向状态：归档": "Direction status: Archived",
  "方向状态：已忽略": "Direction status: Dismissed",
  "假设判断：暂不判断": "Hypothesis not assessed",
  "假设判断：支持假设": "Supports hypothesis",
  "假设判断：反驳假设": "Refutes hypothesis",
  "假设判断：证据还不足": "Inconclusive",
  "尝试状态：计划中": "Experiment status: Planned",
  "尝试状态：进行中": "Experiment status: In progress",
  "尝试状态：已完成": "Experiment status: Completed",
  "尝试状态：已取消": "Experiment status: Cancelled",
};

export function directionTimelineText(
  entry: Pick<ExplorationData["timeline"][number], "kind" | "text">,
  locale: Locale,
): string {
  // Notes contain the author's exact words, even when they happen to match a generated history label.
  if (locale !== "en" || !["direction", "exploration_experiment"].includes(entry.kind)) return entry.text;
  if (entry.kind === "exploration_experiment") {
    if (entry.text.startsWith("安排尝试："))
      return `Planned experiment: ${entry.text.slice("安排尝试：".length)}`;
    if (entry.text.startsWith("尝试结果："))
      return `Experiment result: ${entry.text.slice("尝试结果：".length)}`;
  }
  return Object.hasOwn(history, entry.text) ? (history[entry.text] ?? entry.text) : entry.text;
}
