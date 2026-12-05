---
name: folder-inbox
description: 只有开图工作区文件夹时，投递待办、记忆、日程建议或原文。
---

在 inbox/agents/ 新建文件，以你的名字和唯一时间命名。根据当前任务选择一种后缀。

| 任务 | 后缀 | 内容示例 |
|---|---|---|
| 待办 | .records.jsonl | `{"type":"task","title":"买燕麦","status":"proposed"}`，每行一项，末尾换行。需要提醒时加 remind_at，使用带时区偏移的 ISO 8601。 |
| 用户偏好 | .memory.json | `[{"type":"preference","text":"喜欢晚间训练","agent":"example"}]`。敏感记忆须用户明确要求；替换只交 replaces 候选。 |
| 日程建议 | .proposal.json | `{"title":"散步","date":"2026-10-15","start":"15:00","end":"15:30"}`。用实际当地日期；当天等待确认，未来日期保留原文进待整理。 |
| 原文 | .note.md | 保留用户原话。 |

写完告诉用户已经放进收件箱，开图处理后才生效：待办等用户采纳，原文进待整理。餐食、训练分别读 log-meal、log-workout 的云盘示例；新闻见 feed/COLLECT.md。
