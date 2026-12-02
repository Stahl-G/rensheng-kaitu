---
name: project-review
description: 每天收工或用户问「这个项目今天怎么样」时，按代码仓库的 PR、issue、提交、Star 和路线图整理项目日报，写进项目日志并更新项目页视图。
---

# 项目日报

只整理绑定了 GitHub 或关联了代码仓库的项目。代码仓库只读：不改代码，不评论 PR / issue，不改目标。

## 1. 读事实

1. `kaitu project sync <slug>`：同步本机链接的指标并检查回执的 issues。绑定 GitHub 后另有 Star、Fork、开放 PR / issue 数、默认分支 CI 和最近提交；用 MCP `project_github`（slug）读取 latest、history 和 stale。`kaitu project show <slug> --json-out` 只读 STATUS 和日志，不返回视图。另行读取工作区里的 `projects/<slug>/view.json`；找不到才按缺省处理，读取失败不能当作没有视图。
2. 有 `gh` 且已登录时，把用户时区今天零点换算为 UTC 时间戳替换下列 <起点>。仓库名用项目绑定的 owner/repo；仅关联本机仓库时，先从该仓库确认对应的 GitHub 远端：
   - `gh pr list --repo <repo> --state merged --search "merged:>=<起点>" --json number,title,url,labels,mergedAt`
   - `gh pr list --repo <repo> --state open --json number,title,url,isDraft,createdAt,updatedAt`
   - `gh issue list --repo <repo> --state all --search "updated:>=<起点>" --json number,title,state,labels,url,createdAt,closedAt,updatedAt`
   按 mergedAt、createdAt、closedAt 核对当天合并、新开和关闭的事项。列表默认限制条数；达到上限时提高 `--limit` 或注明覆盖范围。没有 `gh` 或没权限时，只用已有快照和本机同步结果，注明明细缺口。
3. 路线图：读仓库里已有的路线图或交接文档（如 ROADMAP、HANDOFF、README 的里程碑），只用文档里写明的里程碑和完成情况，不自己编阶段。
4. 架构图要不要重画：只判断，不画。项目有架构图时（仓库里的 `docs/architecture/architecture.json`，或开图里的 `projects/<slug>/architecture.html`），拿今天合并的 PR、CHANGELOG 和提交对照图上已有的模块、服务、存储、外部依赖和数据流向。出现图上没有的模块或服务、去掉了图上的部分、换了存储或外部服务、主要数据流向变了，才算结构变化；改界面、修 bug、改文案、补测试都不算。有结构变化就在日志「变化」段写一句哪里和图不一样，并在「明天」建议「在项目页点『用 Archify 重画』」。没有架构图、或项目刚有了第一批代码时，建议点「用 Archify 画架构图」。不自己画图，也不替用户启动重画。

## 2. 写一条日志

`kaitu project log <slug> --text '…' --by agent`，一条，分四段，每项注明出处：代码变更引用 PR / issue 号或提交，仓库计数和 CI 引用对应快照，卡点可以引用当天的项目日志：

- 今天：合了哪些 PR、修了哪些 bug、新开了什么；
- 变化：Star / Fork 增减、CI 由绿变红或由红变绿、和架构图不一样的结构变化；
- 卡点：还开着的阻塞问题、红着的 CI；
- 明天：建议先做什么（只是建议，不写进 STATUS 的 next）。

写之前先读最近日志（`project show`），把当天开发 Agent 收工时写的短记录当作“为什么、卡在哪”的来源，不再自己去猜。和当天已有的日报相比没有新增，就不写；有新增只追加新增的那几行。`project log` 只会追加，不会改已有条目，不要声称“已更新今天的日报”。

## 3. 更新项目页视图

先读取 `projects/<slug>/view.json` 的完整内容。若已有 `{html}` 视图，原样保留整个文件，不添加日报积木、不转成积木视图；日报只追加到项目日志。若 JSON 解析失败或视图形式不支持，也不覆盖文件，在交付时说明未更新视图。

只有既有积木视图，才只更新 id 以 `daily-` 开头的积木；保留其他顶层属性、用户和别的 Agent 的积木内容与相对顺序。确认文件不存在时才新建积木视图，标题用项目名。写入前重新读取并和开始时比较；期间发生变化就停止视图写入，保留他人的修改。

- `daily-today`（note）：今天的一句话总结，结尾写日期；
- `daily-roadmap`（milestones）：路线图里程碑，`done` 按文档；
- `daily-fixes`（table）：列 `number` 编号、`title` 标题、`kind` 类型（bug / 功能 / 文档）、`state` 状态，只放今天合并或关闭的；
- `daily-open`（table）：同样的列，放还开着的 PR，草稿标「草稿」；
- `daily-links`（links）：今天提到的 PR / issue 链接，只用 HTTP / HTTPS。架构图不放进视图，项目页自带架构图卡片。

格式见 project 技能的「自定义项目视图」。用 MCP `project_view_write`（slug、完整 view）写入时会校验视图，成功后读回文件核对 daily- 积木与保留内容。直接写文件时逐项核对积木格式，并到项目页确认显示；`kaitu validate` 只检查它支持的工作区格式，未覆盖 view.json。

## 交付

用三句话告诉用户：今天做成了什么、卡在哪、明天建议先做什么，并说明哪些信息因为没权限没读到。
