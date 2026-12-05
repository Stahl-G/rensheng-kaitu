import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AI_NETWORK_RULES } from "./ai-instructions.js";
import { templateDir } from "./assets.js";
import { parseFrontmatter } from "./frontmatter.js";
import { INBOX_FORMATS } from "./inbox-formats.js";
import { renderRecordReference } from "./record-reference.js";
import type { Workspace } from "./workspace.js";

const USER_SECTION = "<!-- 以下内容由你自己维护，重新生成时保留 -->";
// 改模板前保留旧官方正文的完整 SHA256 和来源；不要收录用户修改稿。
// 保留已交付的官方正文；信任表来自应用，不读工作区清单。
const portraitCandidates = new Set([
  "c7ba29142055a7ef8762715b5a6e9ff64b32c95029ac8fb3e8fa9dca33e6f957", // v1 ZIP 原稿
  "8a57eff594b3222f3b921f0c2046a85098b06ef2b6c12d03d212cc21392dd2ea", // RC5 模板适配稿
  "128a843f26cfc6b75d95b5d6a13c3013c36cd2185f4d40969bb632f02984e5cc", // 用户认可的 v3 创作提示词（2026-11-02）
  "b2e58271fee4477eff5842e3a4d66994ae3c8705210b992c9a7c4bf0c92b3a44", // v3 两句补充：明暗随人、事实规则留在幕后（2026-11-02）
]);

export function canWritePortraitSkill(ws: Workspace, path: string): boolean {
  return (
    !ws.exists(path) || portraitCandidates.has(createHash("sha256").update(ws.readBytes(path)).digest("hex"))
  );
}

const routes = [
  {
    request: "记一顿饭",
    use: "log-meal",
    read: "不用先读；字段不确定才查 meal",
    done: "工具返回了记录 id",
    skill: "log-meal",
    match: /log-meal|早餐|午餐|晚餐|加餐|吃了|记.*(?:饭|餐|饮食)|breakfast|lunch|dinner|log.*meal/i,
  },
  {
    request: "记训练",
    use: "log-workout",
    read: "上次同动作的一条",
    done: "记下了，并按上次给出下次建议",
    skill: "log-workout",
    match: /log-workout|训练|深蹲|卧推|硬拉|跑步|骑行|游泳|workout|log.*exercise/i,
  },
  {
    request: "加个待办",
    use: "kaitu task add --title 事项 --by agent --json-out",
    read: "不用先读",
    done: "建成待用户采纳的待办",
    skill: undefined,
    match: /待办|todo|to-do|task add/i,
  },
  {
    request: "整理项目今天的进展",
    use: "project-review",
    read: "该项目 STATUS、日志和 view.json；有 gh 时读当天 PR 和 issue",
    done: "日志里追加了今天的日报",
    skill: "project-review",
    match: /项目日报|项目.*今天|今天.*项目|project.*(?:review|today)|daily.*project/i,
  },
  {
    request: "项目推进了",
    use: "project",
    read: "该项目 STATUS.md，需要时读 log.md",
    done: "STATUS 或日志已更新",
    skill: "project",
    match: /项目|project/i,
  },
  {
    request: "存一篇文章去学 / 接着学",
    use: "learn-topic；命令行用 kaitu learning start 或 kaitu learning save，参数见技能",
    read: "该主题 STATUS 和 notes；新主题只读用户给的材料",
    done: "记下的理解来自用户原话",
    skill: "learn-topic",
    match: /学习|接着学|学一下|这篇文章|存.*文章|learn|article/i,
  },
  {
    request: "帮我做个决定",
    use: "decision",
    read: "decisions/ 下同名档案和相关记忆",
    done: "decision.md 和 STATUS.md 写好，等用户选",
    skill: "decision",
    match: /做.*决定|决策|拿主意|decide|decision/i,
  },
  {
    request: "说出事实、偏好或决定",
    use: "memory_capture（DSH：kaitu_memory_capture），按 import-chatgpt-memory 技能",
    read: "相关记忆；纠正时读原来那条",
    done: "工具返回 saved 或 duplicate",
    skill: "import-chatgpt-memory",
    match: /记住|偏好|remember|preference/i,
  },
  {
    request: "设目标或改规则",
    use: "先提具体改动，用户确认后再写",
    read: "me/goals.json 或 me/rules.md",
    done: "用户确认过，写入后读回一致",
    skill: undefined,
    match: /目标|规则|goal|rule/i,
  },
];

function skills() {
  const dir = join(templateDir(), ".agents/skills");
  return readdirSync(dir)
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name, "SKILL.md"), "utf8") }));
}

/** 文件入口与内置 Agent 注入共用；不附带用户档案或全量格式。 */
export function workspaceAgentGuide(): string {
  return `# 开图资料工作区

这里是用户的个人资料。时区按 me/rules.md 的 timezone，没有就用系统时区；时间写带时区偏移的 ISO 8601。

## 先读什么

只读这次要用的。问今天读 NOW.md；问近况读 USER.md。它缺失、没有 organizer 和 date，或日期早于昨天时，先看 handoffs/daily/ 最新一份开头的「用户近况」；仍没有近况，或 AGENT-README.md 写着 USER.md 没通过核对，再读 me/profile.md、me/goals.json 和 memory/MEMORY.md。有 reading_pack 工具或 kaitu reading-pack 命令时用它取近况。健康和财务的明细只用开图的工具取。

- me/：档案、目标、规则；NOW.md：最近的计划。
- memory/：记忆；带 ended 或已被别的条目替换的是旧事实。
- projects/、learning/、decisions/：项目、学习和决定。
- explore/、health/、feed/：方向与足迹、健康、资讯。
- inbox/agents/：新放进来的文件；handoffs/：交接。

## 常见任务

| 用户说 | 用 | 读什么 | 做完是指 |
|---|---|---|---|
${routes.map((route) => `| ${route.request} | ${route.use} | ${route.read} | ${route.done} |`).join("\n")}

技能在 .agents/skills/<技能>/SKILL.md（.claude/skills/ 是同一份），只读这次用到的那个。缺信息时只问会改变下一步的那一个问题。需要更多现状才读 OVERVIEW.md；整理员按 ORGANIZER.md 做。
字段不确定时用 kaitu record schema <类型>（DSH 用 kaitu_status 并传 type，MCP 用 record_types），类型列表用 kaitu record types。只有文件夹、没有命令时，按 folder-inbox 技能往 inbox/agents/ 放新文件；资讯按 feed/COLLECT.md。

## 规矩

1. 只写这个文件夹里的东西；.kaitu/、版本库和密钥由程序管。记录用开图的工具写，不直接改数据 JSONL；本文件由开图生成，不要改；USER.md 只由整理员按 ORGANIZER.md 写；项目链接的文件夹只读。
2. 用户说出的事实、偏好和决定直接记，不逐条问；纠正时关联原来那条，不覆盖。你的估算和建议标明是估算，不当成用户说过的话。敏感内容标 sensitive。用户说暂停就停。
3. 改目标或规则、写外部日历、批量导入、删模块或一次删 10 条以上，先问用户；批量导入先给预览。AI 提的待办和建议保持待采纳，用户采纳才生效。
4. 工具返回成功才说记好了，记录回执表示数据已写入，版本在后台保存。只往收件箱放了文件时，告诉用户已经放进收件箱，开图处理后才会记上。直接改了文档就校验并保存一个版本；对用户说版本、历史、恢复。
5. 标完成的待办在备注里写一行「完成结果：…」；STATUS 的下一步完成时填 result 和 completed。
6. 照片、视频只写引用 media:年/月/原始文件名，文件不放进工作区。
7. 文件还没从云盘下载就说明缺哪份，不要反复读；同一操作失败两次就停下说明，不换路子硬试。写入结果不确定时先查回执，不重复建记录。
8. ${AI_NETWORK_RULES}

工作区不在默认位置时加 --dir <绝对路径> 或设 KAITU_DIR；只 cd 进去不会切换工作区。健康只做记录、趋势和提醒。
`;
}

/** 只为明确匹配的一个常用任务补齐现有技能，歧义交给运行时的技能发现。 */
export function workspaceTaskSkill(request: string): { name: string; text: string } | undefined {
  const matches = routes.filter((route) => route.match.test(request));
  if (matches.length !== 1 || !matches[0]?.skill) return;
  const name = matches[0].skill;
  return {
    name,
    text: parseFrontmatter(
      readFileSync(join(templateDir(), ".agents/skills", name, "SKILL.md"), "utf8"),
    ).body.trim(),
  };
}

/** 分隔线以下是用户追加的内容，重新生成时原样保留。 */
export function renderAgentsMd(ws: Workspace): string {
  const old = ws.exists("AGENTS.md") ? ws.readText("AGENTS.md") : "";
  const index = old.indexOf(USER_SECTION);
  const userPart = index >= 0 ? old.slice(index + USER_SECTION.length) : "\n";
  return `${workspaceAgentGuide()}\n${USER_SECTION}${userPart}`;
}

export function writeAgentsMd(ws: Workspace): void {
  for (const skill of skills()) {
    for (const base of [".agents", ".claude"]) {
      const path = `${base}/skills/${skill.name}/SKILL.md`;
      if (skill.name === "life-portrait" && !canWritePortraitSkill(ws, path)) continue;
      ws.writeText(path, skill.text);
    }
  }
  ws.writeText(
    "RECORDS.md",
    `# 按需查询的记录格式\n\n按相关类型标题取字段与示例；这些参考由实际 schema 生成。修改模块或 schema 后运行 kaitu agents-md 刷新。\n\n${INBOX_FORMATS}\n\n${renderRecordReference(ws)}\n`,
  );
  if (ws.exists("feed/module.json"))
    ws.writeText("feed/COLLECT.md", readFileSync(join(templateDir(), "feed/COLLECT.md"), "utf8"));
  ws.writeText("AGENTS.md", renderAgentsMd(ws));
}
