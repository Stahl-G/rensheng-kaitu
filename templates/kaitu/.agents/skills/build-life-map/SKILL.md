---
name: build-life-map
description: 从用户记忆、档案或对话重建城市级人生地图，区分真实经历与计划。
---

# 从记忆建立人生地图

读取 memory/MEMORY.md、相关 memory/ 条目与 me/profile.md，需要时检索 chats/ 原文。
只提取属于用户本人的明确居住、工作、求学、旅行或到访。小说、转述他人、假设不写入。
用户自述用 user_reported；「想去」「准备去」用 planned，不把计划变成到访。

先从个人档案、记忆和相关对话识别家乡，引用用户自己的成长经历或明确陈述。
家乡与出生地、籍贯、当前居住地分别理解，不拿最早城市记录代替。没有依据时不猜。
有档案编辑权限且用户同意修改时，在 me/profile.md 的基本情况中维护一条「家乡：城市名」，保留原文依据路径在附近；
模型仅能间接推断时先提出「家乡（待核对）：城市名」，向用户说明依据并核对后再改为「家乡：城市名」。
遇到多候选或冲突先问用户，不写多个确定家乡。更新时保留档案其他内容及既有确认规则。
用 MCP 的 `place_resolve`（name、可选 country）或 DSH 的 `kaitu_life_map`（同参数）查询城市候选；家乡不补造出生时间或居住经历。

通过 MCP 的 `experience_add` 或 DSH 的 `kaitu_add_experience` 批量提交，把各条经历放进非空 items 数组。
每条提供 place（name 与可选两位大写国家代码 country）、event_type、fact_status、time_precision、source 原文路径。
有依据才填 start、end，保留年、月、日精度，未知时间不填，time_precision 用 unknown。
只给城市名与国家代码，坐标和 geonameid 由工具解析。同城多段经历分别提交，按来源、地点、起始时间和 event_type 去重。
工具不可用时向 inbox/agents/ 新建 *.records.jsonl，每行 type 为 experience，其他字段相同。

用户给了简历时，读书写 studied、工作写 worked，title 写「学校 · 专业 · 学位」或「公司 · 职位」，start、end 沿用简历实际精度，
source 写简历文件路径。个人档案的「经历」一节和导出的简历都由这些经历生成，不另存一份简历。

从写入回执读取 added、duplicates、excluded。需要核对时调用 MCP 的 `life_map` 或不带参数的 DSH `kaitu_life_map`，从地图的 review 查看待核对经历、从 experiences 查看来源（DSH 地图在 result 中）；歧义交给用户选择。
批量导入沿用工作区确认规则，写入结果与版本以工具回执为准。
