---
name: morning-plan
description: 用户说早上好或要求安排今天时，按规则和已有日程生成待确认计划。
---

# 安排今天

## 步骤

1. 运行 `kaitu status --json-out`，读取今天已有块、各模块下一步和 tasks 中今天到期、已过期、今天提醒的待办。
   用 `kaitu task list --json-out` 查看已采纳且未完成（open）的待办，按用户时区把到期和提醒项排进今天计划，优先处理过期项。
   不占时间的待办从已有清单展示。需要安排时间时提出 pending 日程建议，module 用 me，ref 引用待办 id，避免重复。
2. 依次读 `me/rules.md`、`me/goals.json`、各模块 `STATUS.md` 的 next。
3. 按 rules.md 的 timezone 确定今天日期和当前时间。
4. 运行 `kaitu record list event --json-out`，按 start/end 与今天在用户时区的起止时间判断是否相交，包含早于昨天就开始的多日日程。
5. 只取事件与今天重叠的时段排入计划。
6. 运行 `kaitu record list sleep --json-out`，读昨晚实际睡眠与醒来时间。
7. 运行 `kaitu record list workout --json-out`，定位最近一次真实训练日期。
8. training.pattern 为 alternate-days 时，按最近训练日推算隔天训练和中间休息日。
9. 没有历史训练时，提出从哪天起算的建议，别声称今天必然是训练日。
10. daily、weekdays 按对应频率；custom 缺少具体规则时只提出候选。
11. 运行 `kaitu project list --json-out`，已设 work_hours 时按其时段与工作日安排 work 项目，并把 personal 项目放在工作时间外。
    按目标优先级与 next 的 priority、due、estimate 选择可执行任务。
12. 从当前时间起排。规则写了起床时间（sleep.end）或有实际醒来时间时，取这些已知时间的最晚值。
13. 设了 no_tasks_after 时不得越过该时间。避开已有日程和规则中固定占用时间。
14. 保留今天已有的块及其 id 和状态（confirmed、pending、done、skipped、rejected），避免重复提议。
15. 已有日历事件作为固定占用，以日历快照为准，保留计划里已有的事件块。新建时段只用于待确认建议。
16. 在 NOW.md 里，每个新建议块用唯一 id、title、kind: proposal、status: pending，并提供当地 HH:MM 的 start/end、module 与已知 ref。
17. NOW.md 的 date 用今天，generated_at 带时区偏移；正文解释训练日与睡眠的影响。
18. 不把建议直接改成已确认，不写外部日历。
19. 本机有文件编辑权限时，写完 `NOW.md` 后运行 `kaitu validate NOW.md`，通过后运行 `kaitu snapshot -m "Agent 提出了今天的计划"`。DSH 用 `kaitu_workspace` 的 write（files 中每项含 path 和 content），工具会校验并保存版本。
20. MCP 追加今天的建议用 `propose_block`，传 title、start、end，可附 module 和 ref。只有云盘投递权限时，在 `inbox/agents/` 新建唯一命名的 `.proposal.json`，填写今天的 date、title、start、end，可附 module 和 agent，等电脑处理。
21. 引导用户用 `kaitu ui` 在今天页确认或拒绝建议。

## 确认点

日程建议保留 pending，用户确认后才可写外部日历。

## 交付

给出今天重点、建议数量与冲突或资料缺口。
