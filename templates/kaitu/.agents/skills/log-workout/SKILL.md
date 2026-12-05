---
name: log-workout
description: 用户描述力量或有氧训练时，记录实际训练并对比上次同项目表现。
---

# 记录训练

## 只能读写云盘时

在 `inbox/agents/<你的名字>-<唯一时间>.records.jsonl` 新建文件，一行一个动作，末尾换行。同次力量训练共用 session_id。按用户实际组次、重量、距离、时长替换示例；补记时给带偏移的 ts。

```jsonl
{"type":"workout","modality":"strength","exercise":"深蹲","sets":3,"reps":8,"weight_kg":40,"session_id":"本次训练唯一标识"}
{"type":"workout","modality":"cardio","exercise":"跑步","duration_min":32,"distance_km":5}
```

字段齐了就直接放进收件箱，告诉用户已经放进去，开图处理后会记上。仅在用户要求比较时才读相关的上次训练。

## 有工具时

1. 直接使用下方本类型示例；字段不确定才用 `kaitu record schema workout`，模块特有规则需要时才读 health/module.json。
2. 运行 `kaitu record list workout --json-out`，查同项目、同训练方式的上次记录。
3. 「深蹲 3×12，60kg」按力量记录，modality 可省略；必填 exercise、sets、reps、weight_kg、session_id。
   同次力量训练共用 session_id，延续当前训练时复用已知标识，新训练用新标识。
   缺重量或次数会影响记录时才询问；徒手动作可用 weight_kg: 0。
   不把每组不同次数硬凑成统一 reps，必要时分条并写 notes。
4. 「跑步 5 公里 28 分钟」按有氧记录，设置 modality: cardio、exercise: 跑步、distance_km: 5、duration_min: 28。
   跑步、骑行、游泳、划船、步行等有氧必填 exercise、duration_min，缺时长才询问。
   已知时可填 distance_km、avg_hr、kcal、elevation_m、rpe、notes、session_id，不要求组次或重量。
5. 补记过去训练时给 ts，使用用户时区的带偏移时间。未说的数据不代填。
6. 示例命令：
```sh
kaitu record add workout --json '{"exercise":"深蹲","sets":3,"reps":12,"weight_kg":60,"session_id":"本次训练唯一标识"}'
kaitu record add workout --json '{"modality":"cardio","exercise":"跑步","duration_min":28,"distance_km":5}'
```
7. 力量训练对比上次同动作的目标组次和完成情况：达到计划且动作质量无问题时，下次建议增加 2.5kg；未达标则保持重量。
8. 有氧不给加重建议。距离大于零时按 duration_min / distance_km 对比上次同项目配速，并说明距离与环境差异；距离缺失或为零时对比时长。
9. 首次记录先建立基线。建议只是下次安排，不当成已经完成的记录。
10. 回执有 id 即确认保存；结果不确定或用户要求核对时才读回，日期按用户时区。
11. 需要时用 `kaitu ui` 的健康 → 训练查看重量变化，以及近 30 天训练记录里实际填写的有氧距离和时长。

## 确认点

日常训练记录直接写；要改变长期训练规则时先确认。

## 交付

报告实际训练数据、与上次的对比及有依据的下次建议。
