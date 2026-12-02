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
    read: "无需先读资料；字段不确定才查 meal",
    done: "写入回执有 id；云盘投递仍待处理",
    skill: "log-meal",
    match: /log-meal|早餐|午餐|晚餐|加餐|吃了|记.*(?:饭|餐|饮食)|breakfast|lunch|dinner|log.*meal/i,
  },
  {
    request: "记训练",
    use: "log-workout",
    read: "上次同动作一条",
    done: "回执有 id，并给有依据的下次建议",
    skill: "log-workout",
    match: /log-workout|训练|深蹲|卧推|硬拉|跑步|骑行|游泳|workout|log.*exercise/i,
  },
  {
    request: "加个待办",
    use: "kaitu task add --title 事项 --by agent --json-out",
    read: "无需先读资料",
    done: "回执有 record.id，状态为 proposed，尚待用户采纳",
    skill: undefined,
    match: /待办|todo|to-do|task add/i,
  },
  {
    request: "整理项目今天的进展",
    use: "project-review",
    read: "该项目 STATUS、日志与 view.json；有 gh 时读当天 PR 和 issue",
    done: "只追加新增日报；可安全更新的积木视图才写 daily- 积木",
    skill: "project-review",
    match: /项目日报|项目.*今天|今天.*项目|project.*(?:review|today)|daily.*project/i,
  },
  {
    request: "项目推进了",
    use: "project",
    read: "该项目 STATUS.md，必要时读 log.md",
    done: "所需 STATUS 或日志已更新；按回执报告版本",
    skill: "project",
    match: /项目|project/i,
  },
  {
    request: "存一篇文章去学 / 接着学",
    use: "learn-topic；命令行用 kaitu learning start --json 或 kaitu learning save --json，参数见技能",
    read: "该主题 STATUS 与 notes；新主题只读用户给的材料",
    done: "回执有 topic；记下的理解只来自用户原话",
    skill: "learn-topic",
    match: /学习|接着学|学一下|这篇文章|存.*文章|learn|article/i,
  },
  {
    request: "帮我做个决定",
    use: "decision",
    read: "decisions/ 下同名档案与相关记忆",
    done: "decision.md 与 STATUS.md 已写；用户选定前保持待决定",
    skill: "decision",
    match: /做.*决定|决策|拿主意|decide|decision/i,
  },
  {
    request: "自然说出事实、偏好或决定",
    use: "import-chatgpt-memory；memory_capture（DSH：kaitu_memory_capture）",
    read: "相关记忆；明确纠正时读原条",
    done: "回执为 saved 或 duplicate 且有 entry.file；可单条撤销",
    skill: "import-chatgpt-memory",
    match: /记住|偏好|remember|preference/i,
  },
  {
    request: "设目标或改规则",
    use: "先提具体改动，确认后写入",
    read: "me/goals.json 或 me/rules.md，必要时读相关状态",
    done: "用户确认、保存回执与读回一致",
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

这里是用户的个人资料。时区取 me/rules.md 的 timezone，缺省取系统时区；时间用带偏移的 ISO 8601，日期按用户时区切分。

## 按问题取资料

问今天的安排只读 NOW.md，核对日期与确认状态；记一笔直接到对应技能。只有需要个人近况时才读 USER.md（核对 date）。
USER.md 缺失、没有 organizer 与 date 或 date 早于昨天时，先看 handoffs/daily/ 最新一份开头的「用户近况」；若有 AGENT-README.md 且写着未通过核对，或仍没有近况，读 me/goals.json、me/profile.md 与 memory/MEMORY.md，再取必要的非敏感、未归档记忆；不把缺失当作没有资料。
有 reading_pack 工具或支持的 kaitu reading-pack 命令时，按当前连接权限现取近况；没有时直接读正本。USER.md 里健康和财务只有一句不带数字的概括，财务明细只经有权限的工具取得。
没有工具时，只往 inbox/agents/ 新建唯一命名的文件。普通原文、画像/目标/规则改动建议用 <agent>-<唯一时间>.note.md；替换记忆用 .memory.json 的 replaces 提议，等用户处理。
三条边界：① 不改 USER.md（整理员按 ORGANIZER.md 写）、生成指南或数据 JSONL；② 不把 AI 建议标成用户确认，纠正记忆用自动记录入口关联原条；③ 不写工作区之外、程序状态、版本库或密钥。

目录地图（只读本次需要的）：
- me/：档案、目标、规则与确认过的阶段；NOW.md：最近计划。
- memory/：记忆索引与条目；以索引/列表为当前状态；有 ended 或被其他活跃条目的 replaces 关联的是旧事实，不当作当前画像。
- 手机自然记忆仅在 phone/today.json 的 mobile.actions 声明 capture_memory 时投递，沿用相同来源/幂等/纠正规则；以回执 memory.file/status 核对共享库结果，未支持时不得声称已入共享库。
- projects/、learning/、decisions/：项目、学习与决定的状态及日志。
- explore/、health/、feed/：方向与足迹、健康、资讯，按模块说明取。
- sleep 可选 stages 只保存原始阶段 start/end/stage；缺失阶段不猜造，awake/in_bed 不计睡眠总时长，原始重叠按睡眠区间并集计一次。
- inbox/agents/：新投递；inbox/notes/：待处理原文；handoffs/：接续任务的交接。

## 按当前任务做

| 用户说 | 用 | 最多读什么 | 做完的标志 |
|---|---|---|---|
${routes.map((route) => `| ${route.request} | ${route.use} | ${route.read} | ${route.done} |`).join("\n")}

只加载这次任务的一个相关 Skill：正本在 .agents/skills/<技能>/SKILL.md，.claude/skills/ 是副本。缺口只问一个会改变下一步的问题，已知信息直接用。需要更多现状才读 OVERVIEW.md 的相关摘要；整理员按 ORGANIZER.md 执行。
字段不确定时用 kaitu record schema <类型>（DSH 用 kaitu_status 带 type；MCP 用 record_types）。类型从相关 module.json.records 或 kaitu record types 查。只有文件夹时，餐食、训练直接照对应技能的云盘示例；待办、记忆、日程建议和原文读 folder-inbox 技能，资讯读 feed/COLLECT.md。示例已覆盖的字段无需再查 RECORDS.md；其他类型缺字段才查完整参考。AGENT-README.md 供核对云盘边界和交接，其中近况回退仅用于需要近况的任务。

媒体引用写成 media:年/月/原始文件名，根目录由每台设备按工作区单独选择（默认工作区旁的 kaitu-media）；按本机绑定或默认目录解析，找不到文件时保留文字和引用，不把媒体放进工作区、版本库或资料包，不凭原片保留的位置字段推定允许外发。由媒体采集端把人工说明和标人写入同名 XMP 的 dc:description／Iptc4xmpExt:PersonInImage；无说明和标人时不新建 XMP。

## 边界

1. 只写工作区内；程序状态、版本库和密钥由程序管理。记录用专用工具写入，保留 ID 和追加修订，不直接改数据 JSONL；项目链接目录只读。
2. 改目标/规则/长期投入、外部日历、批量导入、删除模块或超过 10 条记录、自动任务先确认。普通个人记忆的自动保存、明确纠正与单条可恢复撤销无需重复确认。AI 待办提议保持 proposed，不自行填 by/user、source、confirmed 或 status 绕过；用户在界面采纳后才进入今天。其他 AI 提议保持 suggested/pending，用户采纳才生效。批量导入先预览；项目可见性变更须用户明确选择，云端旧副本由用户清理。
3. 日常个人事实、偏好、决定默认自动记录，不逐条确认；使用 memory_capture（DSH：kaitu_memory_capture），按 import-chatgpt-memory 技能填 scope=personal、来源、观察时间、原话和稳定的 idempotency_key。AI估算/建议标 origin 和 uncertainty，不升级为用户承诺；临时、引用、假设不作长期事实。纠正用 replaces/expected 追加关联原条；撤销在个人档案单条归档，保留历史。用户要求暂停时停止；提交敏感个人陈述时填 sensitive=true，不进入共享资料包。健康只做记录、趋势和提醒。activity 的 source_exported_at 由健康导入器保存来源导出时间，手工记录不填写或修改。
4. 新完成结果只写一行，任务沿用备注里的「完成结果：」「完成时间：」；STATUS 下一步使用可选 result/completed，不往正文写机器块。已有多行结果和其他字段原样保留，完成但未写结果不计推进。
5. 普通文档修改后校验相关路径并保存版本；对用户说版本、历史、恢复。回执有 id/file 才确认数据已保存，有版本才确认版本已保存；自动记忆由写入工具回读；其他记录只有结果不确定或用户要求核对时才读回。云盘新建文件只说「已投递」，note 只保存原文，不能当餐食入账。
6. 摘要可能不完整。CLOUD_UNAVAILABLE 表示未下载或暂不可读，不是文件不存在；说明缺口后停止读取。其他错误只用原工具重试一次，第二次失败就报告缺口，不换工具/别名/整目录扫描循环读取。写入结果未知时核对原回执或复用原幂等标识，不另建记录重试。
7. ${AI_NETWORK_RULES}

工作区不在默认位置时加 --dir <绝对路径> 或设置 KAITU_DIR；已经在目标工作区根目录时也可加 --dir .，仅切换当前目录不会切换工作区。工具与文件的实际权限继续生效；凭据留在本机，不写进资料或日志。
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
