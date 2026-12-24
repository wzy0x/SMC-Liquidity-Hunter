# K 线结构标注思路 · 社区参考目录

目标：找出可以替代当前「±lookback 极值 + ZigZag 式摆动点」的思路，以及更聚焦「流动性位置」的标注方法。下面按方向整理社区里可查证、可落地的开源实现与资料，并给出与本项目的适配建议。

## 目录

- [A. 缠论「笔 / 分型」——替代 ZigZag 的主线](#a-缠论笔--分型替代-zigzag-的主线)
- [B. 流动性 / 量能标注（ICT·SMC + Volume Profile）](#b-流动性--量能标注ictsmc--volume-profile)
- [C. 自动趋势线与结构滤波](#c-自动趋势线与结构滤波)
- [D. 与本项目对照：推荐落地顺序](#d-与本项目对照推荐落地顺序)

---

## A. 缠论「笔 / 分型」——替代 ZigZag 的主线

缠论的结构化和 ZigZag 最大的区别：**先做 K 线包含关系合并，再按顶/底分型定义笔**，笔的端点必须由反向分型确认，且笔与笔之间方向交替、满足最小间隔；因此不会像百分比 ZigZag 那样因为阈值回撤而反复重画。

| 参考 | 语言 / 许可 | 看点 | 链接 |
|---|---|---|---|
| **waditu/czsc** | Rust 核心 + Python，自定义许可（商用需核对） | 社区最活跃的缠论工具（约 6.7k star）：`FX` 分型 / `BI` 笔 / `ZS` 中枢、`check_bi`、`remove_include`；自带 `lightweight-charts` 可视化 | https://github.com/waditu/czsc |
| **Allanli1011/chan-theory** | Python | 按《缠论 108 课》逐课对应实现，模块拆分非常清晰：`cmerge.py` 包含处理 → `fractal.py` 分型 → `bi.py` 笔 → `segment.py` 线段 → `zhongshu.py` 中枢；`FRAMEWORK.md` 给出课程出处对照 | https://github.com/Allanli1011/chan-theory |
| **liverpooler001/chanlun_go** | Go（MIT 倾向，见仓库） | 工程严谨度最高：每个结构对象带 `ConfirmedAt`（确认 K 线），逐根 `OnBar` 增量、事件日志可回放，内置「重画审计 / 前缀不变性」；笔提供 `old / new / strict` 三种定义可对比 | https://github.com/liverpooler001/chanlun_go |
| **chanlunym666/chanlun-engine** | Rust，MIT | 五级递归（分型→笔→线段→大段→高级段）+ 「三被一破 / 三不破一」轨道线，可作为「多触点斜线 + 轨道」思路参考 | https://github.com/chanlunym666/chanlun-engine |
| **Ye-Yu-Mo/chanlun_pine** | Pine v6，GPL-3.0 | 参数口径写得最实用：笔最少 K 线数 ≥5、笔最小价格变化建议按 ATR/百分比过滤噪音笔；附带笔方向/时间顺序不变量检查 | https://github.com/Ye-Yu-Mo/chanlun_pine |
| **terry-an-investor/tl-fractal** | Python | 精简实现：包含处理 + 顶底分型 + 笔（`MIN_DIST=4`）+ Lightweight Charts 交互图，适合直接抄算法骨架 | https://github.com/terry-an-investor/tl-fractal |
| 缠中说禅原文备份 | 文档 | 关键课：17/18（中枢、买卖点）、24（背驰）、62/65（分型、笔、线段）、67（线段划分） | http://www.fxgan.com 、http://chzhshch.blog |

**对本项目适配**：把 `structure.ts` 的 `±lookback 极值` 换成「包含合并 → 顶/底分型 → 笔」，笔端点天然是确认后的结构极值，可以直接作为流动性高低点和趋势线锚点；代价是确认滞后至少 1 根右侧 K 线，但换来无未来函数与更少的重画。

---

## B. 流动性 / 量能标注（ICT·SMC + Volume Profile）

| 参考 | 语言 / 许可 | 看点 | 链接 |
|---|---|---|---|
| **joshyattridge/smart-money-concepts** | Python，MIT | 最广泛使用的 SMC 基准库：`swing_highs_lows`、`bos_choch`、`ob`（含 `OBVolume`、量比强度）、`fvg`、`liquidity(range_percent)` 聚类等高/等低、`sessions` | https://github.com/joshyattridge/smart-money-concepts |
| **r464r64r/Frakt** | Python，MIT | 「Liquidity-first、分形结构、无滞后指标」；`LiquiditySweepStrategy` 以流动性扫荡为核心而非 OB/FVG | https://github.com/r464r64r/Frakt |
| **PineScript 开源 ICT 集合** | Pine，MPL-2.0 | 17 个可复制脚本，其中 `ICT Equal Highs and Lows`、`ICT Liquidity Sweep Pattern`、`ICT External & Internal Range Liquidity`、`ICT Liquidity Void / Void Fill`、`ICT Displacement Candles`、Market Profile 最贴合「放量高低点 + EQH/EQL」 | https://github.com/gh_mirrors/pin/PineScript |
| **forexr Pine Script 目录** | Pine 索引 | 可按「no repaint / open licence」筛选：`Auto Trendline [DojiEmoji]`（分形枢轴连线）、`Protected Highs & Lows [TFO]`、`Quantura - Liquidity Sweep & Run Levels`、`Liquidity Entry Zones`（扫荡后影线/实体/回抽确认） | https://forexr.com/pine-scripts/smc |
| **VPVR / POC / Value Area** | Pine / 文档 | 用可见区间成交量分布定位「高成交量节点（HVN）」与低量真空；POC 是价格磁吸位，VA(70%) 是流动性积累区；适合替代一部分机械 OB/FVG | https://cn.tradingview.com/script/KkKsTgSf 、https://prop-ledger.org/learn/paper/indicator-value-area-and-point-of-control |
| **CME Group: Understanding Volume Profile** | 教育资料 | 成交量分布方法论（POC / VA / HVN / LVN） | https://www.cmegroup.com/education/ |

**对本项目适配**：你当前的方向「只标突然放量的高低点 + EQH/EQL + 多触点平缓趋势线」实际更接近 **Frakt 的 liquidity-first + 成交量脉冲** 与 **Volume Profile 的 HVN 思路**；可以再补一个「扫荡后快速收回（sweep + reclaim）」确认，避免把一次性插针当成积累。

---

## C. 自动趋势线与结构滤波

| 参考 | 看点 | 链接 |
|---|---|---|
| `Auto Trendline [DojiEmoji]` | 分形枢轴自动连线、可配置分形周期与显示；本项目的 `trendlines.ts` 同类，但增加了「两锚点间影线不穿越 + 触碰计数 + 破线截断」 | https://forexr.com/pine-scripts/support-resistance |
| `ZigZag` (rubystar0512) | 百分比偏离 + pivot depth 的经典 ZigZag 库；可作为「被替代对象」的基准实现 | https://forexr.com/pine-scripts/support-resistance |
| 缠论「三被一破 / 三不破一」轨道 | 用多次触碰与破位行为给斜线分级，比单纯两点连线更稳健 | https://github.com/chanlunym666/chanlun-engine |
| `chanlun_go` 的审计设计 | 给每个结构对象记录 `ConfirmedAt`，并做重画审计 / 前缀不变性检查；很适合移植到 `verify-smc.ts` | https://github.com/liverpooler001/chanlun_go |

---

## D. 与本项目对照：推荐落地顺序

1. **先做流动性视图（已落地到当前可视化）**：成交量突增的局部高低点、EQH/EQL、多触点且平缓的斜向趋势线；默认关掉 OB/FVG/摆动点，成交柱子图不放 MA。
2. **用缠论「笔」替换 ZigZag 摆动点**：按 `合并K线 → 分型 → 笔` 重做 `structure.ts` 的锚点层，再用笔端点做流动性聚类；保留 `ConfirmedAt` 与不变量校验（`bi` 交替、时间递增、最小间隔）。
3. **加扫荡确认**：对放量的高低点加「影线穿透 + 收盘收回 / 次日不延续」判定，区分「真流动性积累」与「快速下探」。
4. **可选：成交量分布侧栏**：参照 Volume Profile 的 POC/VA 给出当前可见区间的密集成交区，取代一部分 OB/FVG 的噪音。

> 说明：以上均为开源技术参考资料，不构成交易建议；商用前请核对各自许可证（czsc 为自定义协议，chanlun_pine 为 GPL-3.0）。
