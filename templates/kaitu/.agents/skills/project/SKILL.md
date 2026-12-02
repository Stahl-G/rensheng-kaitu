---
name: project
description: 新建个人或工作项目、记录进展、更新下一步，或查询与回顾项目推进情况。
---

# 项目

关联的本机文件夹只读。项目状态、背景笔记、进展日志和视图保存在开图工作区；同步指标记录字数或提交数，绑定 GitHub 的项目还可有仓库快照。

## 新建与链接

先用 `kaitu project list --json-out` 检查已有项目。补齐标题、工作、学习还是个人、链接哪个文件夹；
写作项目还需明确正文子目录，避免把大纲、备份当作正文。已知的信息不重复询问。
工作项目用 `kaitu project new --title "标题" --kind work` 建档；学习、个人项目分别用 learning、personal。
用 `kaitu project link <slug> <绝对路径> --role folder` 添加链接；代码库用 repo，手稿用 manuscript。要限制纳入字数统计的手稿文件时，加 `--include "正文/**/*.md"`。
阅读链接文件夹里的 README、AGENTS.md 了解背景，遵守其读取约定，不修改其中的任何文件。

## 记录与下一步

用 `kaitu project log <slug> --text "实际进展"` 记录。背景、要点、相关人写入 `projects/<slug>/notes.md`。
只对目标项目用 `kaitu project show <slug> --json-out` 取得 STATUS 与需要的日志，不读其他项目。
更新 STATUS 的 progress、next、blocked、updated 时保留其他字段与正文，next 沿用通用格式。
直接更新 STATUS 后运行 `kaitu validate projects/<slug>/STATUS.md`，再用 `kaitu snapshot -m "更新项目状态"` 保存版本；专用命令回执已含版本时直接采用该结果，不重复校验和存版本。
要设置下一步，先保留仍需跟进的条目，再把完整列表传入；只有一项时用
`kaitu project set <slug> --next-json '[{"id":"p1","title":"具体动作","status":"todo"}]'` 更新。
阶段变更用 `kaitu project set <slug> --stage active`；按实际阶段把 active 换成 idea、paused 或 done。

## 查询与回顾

用户问「XX 推进到哪了」时，先 `kaitu project sync <slug>`，再用 `kaitu project show <slug> --json-out` 读该项目的 STATUS 和日志。需要近 7 天指标时，从 `kaitu project list --json-out` 的结果中提取相同 slug 的 recent7。
结合 STATUS、日志与近 7 天字数变化 / 提交数，说明进展、障碍、下一步及链接读取问题。
字数和提交数只代表对应活动量，完成判断以 STATUS、日志和用户说明为准。
每周项目回顾先 `kaitu project sync`，逐项核对工作、学习与个人项目，保留未解决的障碍与未完成的下一步。
代码项目的每日日报（PR、bug、Star、路线图）按 project-review 技能写。

## 自定义项目视图

可直接写 `projects/<slug>/view.json`，或用 MCP `project_view_write`（slug、view）；顶层 `{title?, blocks:[...]}` 或 `{title?, html}`。
积木公共字段 `id,type,title?`；progress 用 `source:"progress"`（现有目标），curve 用 `source:"metrics",kind:"words"|"commits"`（仅本项目指标）。
checklist 用 `items:[{text,checked,source?}]`；milestones 用 `items:[{title,date?,done,source?}]`；links 用 `items:[{title,url}]`（HTTP/HTTPS）。
note 用 `text,source?`（纯文本）；table 用 `columns:[{key,title}],rows:[{字段:字符串或数值}],source?`。
可选 source 指向本项目内已有相对文件，可用 `STATUS.md#progress` 引用字段；不写表达式或越界路径。HTML 在隔离 iframe 内显示。
例：`{"title":"写作进度","blocks":[{"id":"goal","type":"progress","source":"progress"},{"id":"next","type":"note","text":"本周写完下一节"}]}`。
