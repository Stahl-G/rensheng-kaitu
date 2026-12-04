---
name: log-meal
description: 用户提供饮食文字或照片时，估算并记录营养、误差及当天目标差距。
---

# 记录饮食

有开图工具时用下面的步骤；只能读写云盘时直接用「只能读写云盘时」小节，跳过 CLI 查询与安装。

## 步骤

1. 需要字段时只查 meal 单类型格式；需要模块特有规则才读 health/module.json，对照营养目标时才读 me/rules.md 的 nutrition。
2. 先按本餐信息准备记录。有重复投递风险时，写入前查询目标日期的 meal 并核对已有餐食。
3. 识别早、午、晚或加餐，拆出食物名称和已知份量。
4. 份量没说或看不清时，按常见份量估算 grams，并把热量误差幅度写进 uncertainty，不追问；记录后一句话说明假设，用户可再修正。
5. 区分包装标注、用户称重和目测，不冒充精确测量。
6. 估算热量 kcal、蛋白质 protein_g，可补 carbs_g、fat_g。
7. 文字和照片的估算都必须写 uncertainty，单位为 kcal 的合理误差幅度。
8. 不把 uncertainty 写成百分比或字符串。
9. source 写明 agent-estimate，包装标签可用 label。
10. 只在确实已保存图片时填写 photo，不写不存在的路径。
11. 示例命令：
```sh
kaitu record add meal --json '{"meal":"午","items":[{"name":"鸡肉饭","grams":400}],"kcal":650,"protein_g":35,"uncertainty":150,"source":"agent-estimate"}'
```
12. 补记时给带偏移的 ts；没有拍摄时间不读 EXIF 来猜。
13. 如需核对，运行 `kaitu record list meal --from YYYY-MM-DD --to YYYY-MM-DD --json-out`，两处日期都换成本餐当地日期。
14. 误记用回执中的 id 修正，例如 `kaitu record update meal <id> --json '{"kcal":600,"uncertainty":100}'`。
15. 回执有 id 即确认保存；只有用户要当天汇总或结果不确定时才查询当天 meal。
16. 用户要目标差距时，才读取 rules.md 的 nutrition 与当天汇总，对照 protein_g 范围。
17. 只有有当天总消耗时才计算热量缺口并与 deficit_kcal_max 对照。
18. 用 `kaitu ui` 打开健康的「饮食」页，可看近 7 天热量、蛋白质和最近餐食。

## 只能读写云盘时

用户要记餐食时，在 `inbox/agents/<你的名字>-<唯一时间>.records.jsonl` 新建文件，一行一个对象并以换行结束。例如：

```jsonl
{"type":"meal","meal":"午","items":[{"name":"鸡肉饭","grams":400}],"kcal":650,"protein_g":35,"uncertainty":150,"source":"agent-estimate"}
```

示例食物与数值要按本餐实际内容或明确说明的估算替换；补记给带时区的 ts，此例已覆盖普通餐食的字段，无需打开 `RECORDS.md`。
没有本机查询能力时，不编当天合计和目标差距。只想保存原话时用 `.note.md`；它只是原文，不会被记成餐食。
文件放进收件箱后，告诉用户已经放进去，开图处理后会记上。处理结果确认了 meal，或读回核对过，才说这餐记好了，并列出估算和误差。
核对不了就照实说，不换文件名重复交同一餐。

## 确认点

日常记录无需确认；调整营养目标先确认具体值。

## 交付

报告本餐估算与误差。用户需要且已核对当日数据时，再报告当天合计；已设置目标时再计算差距。
