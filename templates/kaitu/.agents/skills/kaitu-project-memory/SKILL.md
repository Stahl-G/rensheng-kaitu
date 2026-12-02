---
name: kaitu-project-memory
description: 开始或结束代码项目工作时，按当前代码仓库读取开图项目状态及日志，再把改动、失败尝试、阻塞和下一步记回现有项目日志。
---

# 开图项目记忆

下列命令中的 `--dir <开图工作区>` 指向用户指定的工作区。使用当前默认工作区时省略这个参数。

开始：运行 `kaitu project memory --from <当前代码仓库绝对路径> --dir <开图工作区> --json-out`。
用 GitHub 远端或已关联的本机 repo 路径匹配已有项目。没有匹配时先说明；多个匹配让用户从 matches 选择，再加 `--project <slug>`。
读取返回的 project.body、project.data.next 和 project.log；需要依据时沿来源读取，不把旧猜测当结论。

结束：用现有 `kaitu project log <slug> --text '<本次开发记录>' --by agent --dir <开图工作区>` 追加一条短记录，几句话写清：做成了什么、为什么这样做、卡在哪、建议下一步，附 PR 或提交号。
只写 GitHub 看不出来的东西：决定的理由、失败尝试、阻塞和还没做完的；提交和 PR 列表不用抄，每日复盘会统一读 GitHub。这一段没有实际进展就不写。下一步只是建议，不据此自动改目标或 STATUS。
再用 `kaitu project show <slug> --dir <开图工作区>` 读回，确认记录在项目页“最近日志”可见。
只有工作区已启用 GitHub 备份时才运行 `kaitu backup sync --dir <开图工作区>`。检查返回的 lastSync、conflicts 及命令错误；冲突保留双方，不强推。无本机 kaitu 的远端 Agent 可直接读原样 Markdown/JSONL，写入仍按 AGENT-README.md 的接力约定。

仅在用户明确指定代码仓库并要求安装时，运行 `kaitu project memory --from <代码仓库> --install --dir <开图工作区>`。
它在本代码仓库写入 `.agents/skills/kaitu-project-memory/SKILL.md` 和 `.claude/skills/kaitu-project-memory/SKILL.md`，保留 AGENTS.md、CLAUDE.md 和已有不同内容的同名技能。
