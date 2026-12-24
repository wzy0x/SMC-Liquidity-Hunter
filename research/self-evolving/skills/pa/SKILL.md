---
name: pa-price-action-trader
description: AI 分析主体的 PA 对照基线规则（按文件名排序拼接同目录 txt 作为 system 提示词）
---

# PA 价格行为交易规则（对照基线）

本目录对标参考项目 `knowledge/seed/`：AI 的规则以纯文本外置，不内嵌在代码中。
运行时按文件名排序拼接本目录所有 `.txt`（人设与思维、入场方式、输出契约与硬约束），作为 system 提示词传入模型；超长时按字符预算压缩（决策 12,000 字、复盘 6,000 字）。

修改规则只改对应 `.txt`，无需改代码；也可用 `--skill <path>` 或 `SELF_EVOLVING_SKILL` 指向自定义目录/文件。
