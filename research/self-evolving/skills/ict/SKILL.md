---
name: ict-sweep-ob-trader
description: AI 分析主体的 ICT 扫流动性→OB 回踩规则（按文件名排序拼接同目录 txt 作为 system 提示词）
---

# ICT 扫流动性 → OB 回踩交易规则

本目录对标参考项目 `knowledge/seed/`：AI 的规则与知识以纯文本外置，不内嵌在代码中。
运行时按文件名排序拼接本目录所有 `.txt`（`00_*` 人设与思维、`01_*` 逐棒检查单、`02_*` 规则与输出契约、`cycle_*` 五个周期模板），作为 system 提示词传入模型；超长时按字符预算压缩（决策 12,000 字、复盘 6,000 字）。

修改规则只改对应 `.txt`，无需改代码；也可用 `--skill <path>` 或 `SELF_EVOLVING_SKILL` 指向自定义目录/文件。
