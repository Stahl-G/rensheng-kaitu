# Agent 入口

## 先读什么

开图初始化过的文件夹，按根目录 AGENTS.md 的常见任务表读；只读这次要用的项目和相关交接，不先读全部资料。
还没被开图初始化、缺技能文件时，告诉用户缺什么；项目上的活照样可以做，只读目标项目的 STATUS.md 和相关日志，需要全局现状才读 OVERVIEW.md。

## 写入

- 做了某个项目的事，就更新这个项目：`projects/<项目>/STATUS.md` 的正文（做到哪、卡在哪）和 `next`，在 `log.md` 记一条，写明对应哪份交接。只改自己做过的项目。
- 档案、偏好、目标、规则（`me/`、`memory/`）不直接改；想法和建议写进 `inbox/agents/`，等用户确认。用户明确让你改的，照做。
- 结束前新建一份交接；能运行 `kaitu` 就在工作区根目录跑 `kaitu phone run --as <你的名字> --dir .` 更新手机内容。

交接文件 `handoffs/<YYYYMMDDTHHMM>-<agent>.md`：

```markdown
---
agent: example-agent
at: 2026-10-19T09:30:00+08:00
follows: handoffs/20261019T0900-previous-agent.md
---
## 做了什么
## 当前下一步
- <一件事的下一步>

## 未决 / 需要用户
```

`follows` 有前一份相关交接时才写。用户原话存成唯一命名的 `inbox/agents/<agent>-<时间>.note.md`，它只是原文，不会被记成餐食。餐食写成 `*.records.jsonl`；放进去后告诉用户已经放进收件箱，开图处理并读回核对后才说记好了。字段拿不准就查该类型的格式。

## Git

在记忆目录操作。通过开图恢复并已连接 GitHub 同步时，开始和结束工作时运行 `kaitu backup sync --dir .`。通过 Git 克隆时，改之前先 `git pull`，结束时只提交自己改过和新建的文件。遇到冲突保留两边。
