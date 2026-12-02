# 在另一台设备或新 Agent 接上共享记忆

用用户的语言和用户交流、写入内容，本说明是中文也一样。

给 Agent 的步骤：

1. 用用户给的仓库地址；没给就看当前账号下的 `kaitu-ai-memory`。确认是私有仓库。
2. 本机已有开图时，用 `kaitu sync status` 查看工作区路径，用 `kaitu backup status` 核对已连接的仓库。已连接目标仓库就沿用该工作区。需要恢复时，用 `kaitu backup restore <仓库> --to <新目录> --via gh`。没有 kaitu 时，用 Git 克隆到 `~/kaitu-ai-memory`；如果那里已是同一仓库，就在里面运行 `git pull`，其他情况选新目录。
3. 读 `AGENT-README.md`，开图已生成短 `AGENTS.md` 时按其中当前任务路径读取相关摘要与技能；格式不确定时才读 `RECORDS.md`。共享记忆模板尚未由开图初始化时，按入口指针读取所需的目标项目或现状。
4. 用几条话告诉用户这次任务所需的已知情况、实际读到的来源和缺口。项目进度是空的，或明显比项目仓库的最新提交旧，就直说，并提出按 INSTALL 第 5 步补上。
5. 接着做用户给的事。做完更新你做过的那个项目的 `STATUS.md`（做到哪、卡在哪、`next`）和 `log.md`，再在 `handoffs/` 写一份交接；档案、偏好和目标不直接改，建议写进 `inbox/agents/`。然后更新手机：有 kaitu 就在仓库目录运行 `kaitu phone run --as <你的名字> --dir .`（尚未初始化时先运行 `kaitu init .`，它会补齐缺少的文件，重新生成 AGENTS.md、OVERVIEW.md，并在记忆条目均可读取时重建 memory/MEMORY.md）；没有 kaitu 就跳过，开图打开这个仓库时会自动生成。已连接开图备份的工作区运行 `kaitu backup sync --dir .`；纯 Git 克隆提交并推送自己的改动；有冲突保留两边，不强推。

仓库根目录没有 `kaitu-backup.json` 时，补一个 `{ "format": "kaitu-workspace", "version": 1, "text": true, "records": true }` 并推送，开图 App 才能接上。
