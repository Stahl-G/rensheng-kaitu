import type { useT } from "./i18n.js";

// Localize Kaitu errors only. Diagnostics from other providers stay verbatim.
const english: Record<string, string> = {
  "操作未完成，请重试": "The request failed. Try again.",
  "AI 正在切换或搬迁，请稍后重试": "The AI connection is changing. Try again shortly.",
  对话不存在: "Conversation not found.",
  开图正在退出: "Kaitu is closing.",
  "AI 状态已变化": "The AI connection changed.",
  "内置 AI 未能启动，请检查 AI 连接后重试":
    "The built-in AI could not start. Check the connection and try again.",
  请等这次回复完成: "Wait for the current reply to finish.",
  无效的请求标识: "Invalid request ID.",
  "请先连接 AI，再开始对话": "Connect an AI to start a conversation.",
  "当前入口只支持开图资料权限，请使用支持该范围的 AI":
    "Choose an AI that can work with access limited to Kaitu files.",
  请求与对话不匹配: "This request belongs to another conversation.",
  "资料已迁移，请新建对话继续；原对话记录仍可查看":
    "The workspace moved. Start a new conversation to continue. Your previous conversation is still available.",
  "AI 连接已改变，请重新发送": "The AI connection changed. Send the message again.",
  "请先连接 AI，再发送消息": "Connect an AI to send a message.",
  "此资料连接不支持本机 Agent 完整能力；请用普通模型或在本机问问继续":
    "This connection does not support full local agent access. Use a standard model or continue in Ask on this computer.",
  "本机 Agent 只接收文字": "The local agent accepts text only.",
  请等当前回复完成后切换模式: "Wait for the reply before switching modes.",
  "请输入有效消息（最多十万字）": "Enter a message of up to 100,000 characters.",
  "每次最多添加 10 个附件，单个附件不超过 25MB": "Add up to 10 attachments, each up to 25 MB.",
  "当前连接未启用图片，请切换模型后重试":
    "This connection does not accept images. Switch models and try again.",
  "消息未发送，请检查 AI 连接后重试": "Message not sent. Check your AI connection and try again.",
  操作审批已处理或过期: "This approval request was handled or expired.",
  无效模式: "Invalid mode.",
  "对话能力由所选 AI 连接决定，请切换 AI 连接": "Switch AI connections to change the available capabilities.",
  请等回复完成后切换模式: "Wait for the reply before switching modes.",
  请等回复完成后更换资料位置或恢复版本: "Wait for the reply before moving files or restoring a version.",
  请等回复完成后修改连接: "Wait for the reply before changing the connection.",
};

export function askErrorText(message: string, t: ReturnType<typeof useT>) {
  return t(message, Object.hasOwn(english, message) ? (english[message] ?? message) : message);
}
