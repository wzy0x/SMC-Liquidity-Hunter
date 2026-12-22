---
name: ICT 引擎架构
description: SMC 引擎模块、关键的正确性修复、各模块新增字段以及重要的设计决策。
---

## 模块地图

`artifacts/api-server/src/lib/smc/`

| 文件 | 角色 | 关键决策 |
|------|------|---------------|
| `types.ts` | 全部共享类型 | 唯一事实来源；api-client-react 的模式必须手工同步（不通过代码生成触发） |
| `structure.ts` | 摆动点 + BOS/CHoCH | **关键修复**：摆动点检测绝不能按 K 线颜色过滤 —— 只用价格相对相邻 K 线的位置 |
| `order-blocks.ts` | OB 检测 | **关键修复**：看涨 OB 的 proximal = `candle.open`（不是 `candle.close`） |
| `liquidity.ts` | 流动性池 | `probabilityOfSweep` 在扫描时按池计算；高周期偏好加成在 report.ts 中应用 |
| `smt.ts` | SMT 背离 | 拒绝幅度 < 0.1% 的背离；使用对数尺度幅度 + 时间评分 |
| `daily-bias.ts` | 高周期偏好 | 结构优先（强度 0.55–0.88）；仅 SMA 的兜底强度上限 0.20 |
| `fvg.ts` | FVG 检测 | 本次升级未改动 |
| `pd-array.ts` | 溢价/折价 | 本次升级未改动 |
| `report.ts` | 汇总所有模块 | 高周期偏好在此处调整 OB 置信度（此处偏好已知）；叙事 + sessionState 也在此构建 |

## 新增字段（ICT 引擎升级）

**StructureResult**：`phase`、`narrative`、`evidence[]`
**LiquidityPool**：`probabilityOfSweep`
**OrderBlock**：`confidence`、`confidenceFactors[]`
**DailyBiasResult**：`evidence[]`
**DrawTarget**：`evidence[]`
**SmcReport**：`narrative`、`sessionState`

## 关键正确性修复

1. **摆动点颜色过滤 bug**（structure.ts）：原来是 `if (isHigh && c.close > c.open)` —— 这会错误地拒绝有效摆动点。ICT 摆动点只取决于价格结构，与 K 线颜色无关。已改为 `if (isHigh)`。

2. **看涨 OB 的 proximal**（order-blocks.ts）：原来是 `proximal = ob.close`。对一根阴线（即看涨脉冲之前的最后一根 K 线），实体的上边界是 `open` 而不是 `close`。已改为 `proximal = ob.open`。

## 阶段检测逻辑
- 扩张：与偏好同向的 BOS 有 2 次以上
- 延续：CHoCH → 沿偏好方向的 BOS
- 操纵：看涨 CHoCH（扫低点）
- 派发：看跌 CHoCH（扫高点）
- 吸筹：信号混杂或没有突破

## 缓存
`artifacts/api-server/src/routes/analysis.ts` 有一个 60 秒的进程内 Map 缓存，键为 `market|symbol|tf|corrSym`。到 500 条时自动淘汰。

## API 客户端类型
`lib/api-client-react/src/generated/api.schemas.ts` 是手工维护的（不是自动生成）。新字段以可选形式加到所有受影响的接口。必要时单独构建 dist 文件。

**原因**：生成的类型约束较松（用 string 而非枚举），手工扩展是安全的，也避免了重新代码生成的开销。
