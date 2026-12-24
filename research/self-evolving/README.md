# AI 分析自进化交易系统（研究分支）

分支 `research/self-evolving-trader`：把 [wtiaw/self-evolving-trader](https://github.com/wtiaw/self-evolving-trader) 的闭环思路接入本仓库的 SMC/ICT 引擎。
只借鉴架构思想，不拷贝其 Rust 代码。策略逻辑分两个文件严格隔离：

- `ict.ts`：**用户自己的 ICT 做单规则**（默认启用，见下节）
- `pa.ts`：参考项目自带的 PA 风格逻辑（EMA20 回踩 / 前高低突破），仅作对照基线

## 你的 ICT 做单规则（`ict.ts`）

两条规则共用核心：**先获取流动性（sweep），再把「获取流动性的那一段」定义为 OB，等价格回踩进 OB 才入场**，不追扫荡 K 线。机构对 `report` 的 BOS/CHoCH、日线偏好、PD、SMT 只做共振加分；OB 区间由已收盘 K 线路径独立推导（引擎的 `analyzeOrderBlocks` 要求 FVG 共振，不等于「扫荡那一段」）。

| 规则 | 触发路径 | OB 定义 |
|---|---|---|
| `ict_sweep_retrace` | 扫荡流动性后快速反转离开 → 等回踩 | 扫荡段 `[扫荡最低点, 扫荡 K 线 open]`（做多；做空对称） |
| `ict_sweep_consolidate_reverse` | 扫荡后未快速反转，回到流动性处继续震荡 → 再次突破（二次扫荡）后立刻反转 → 等回调 | 二次扫荡段 `[二次扫荡最低点, 二次扫荡 K 线 open]` |

- 扫荡用影线刺穿判断（与 `liquidity.ts` 一致）；快速反转要求实体 ≥ 0.8 ATR 且收盘收复扫荡 K 线开盘。
- 规则**不加「几根 K 线内」的机械窗口**：快速反转 / 立马反转由价格位移实体判定，震荡由价格回到流动性附近判定，回踩有效直到 OB 远端被收盘击穿；阈值集中在 `ICT_RULES`，可按品种/周期调整。
- 结构止损放 OB 远端外侧，过窄时放宽到 ATR 比例；最终几何、手续费与仓位仍由 `risk.ts` 决定。

## 闭环

```
已收盘 K 线（币安 USDT-M 永续，本地静态快照）
    ↓  buildReport()                      现有 SMC/ICT 引擎（结构 / 偏好 / 共振）
    ↓  ict.ts（默认）或 pa.ts（对照）       脚本候选交易
SMC 报告 + 风格候选 → 候选交易
    ↓  decideWithAi()                     OpenAI 兼容接口 / 离线启发式
AI 判断市场状态、放行或否决候选、提交有界 StrategyPatch
    ↓  applyStrategyPatch()               范围 clamp + TP2 几何修正 + version 自增 + TTL
用新参数重算候选（entry / SL / TP1 / TP2）
    ↓  validateAndSize() + stepAccount()  确定性风控 + 本地模拟盘
挂单成交、TP1 减仓保本、TP2 / SL / 时间平仓
    ↓  reviewTrade() + 经验卡             复盘对齐、按相关性与质量精选进下一轮 Prompt
下一版策略参数
```

## 与参考项目的思路映射

| 参考项目机制 | 本分支实现 |
|---|---|
| 脚本生成候选、AI 判断市场状态 | `signals.ts` 按风格分派到 `ict.ts`（用户规则）或 `pa.ts`（基线）；`llm.ts` 返回 `marketState / verdict / strategy` |
| 有版本、有 TTL 的 `StrategyParams` + 范围 clamp | `strategy.ts`，仅行为参数变化才递增 `version`，过期信号不进订单 |
| 确定性风控先于 AI、AI 无法绕过 | `risk.ts`：入场几何、0.3–6 ATR 止损、手续费占比、净盈亏比、风险预算、杠杆、集中度；手续费按币安 0.04% 单边、**名义价值（本金 × 杠杆）× 0.04%** 计，开仓收一次、每次平仓按平仓名义价值各收一次 |
| 多市场模拟盘、保护单、恢复对账 | `broker.ts`：本地 jsonl/json 账本、TP1 减仓保本、信号键幂等去重，不连接实盘 |
| 自动复盘、经验卡、精选样本进 Prompt | `review.ts` + `cards.ts`：按周期/品种/质量相关性筛选、episode 去重、按 setup 汇总实绩 |
| 复盘形成下一版参数 | `reviewToStrategyPatch()`：负期望降风险、正期望恢复，再经 `strategy.ts` clamp |
| Token 统计与成本控制 | `llm.ts` 只发送最近 20 根已收盘 K 线 + 压缩 SMC 摘要 + 精选经验卡；统计 prompt/completion/total |

## 快速开始

```bash
pnpm run research:test                         # 10 项核心不变量自测（含 ICT 两条规则合成用例）
pnpm run research:analyze                      # 对最新 500 根 5m K 线跑一次分析（默认 ICT）
pnpm run research:backtest -- --stride 10      # 顺序重放 499 根 K 线，跑 ICT 闭环
pnpm run research:backtest -- --style pa       # 切到参考项目 PA 基线做对照
pnpm run research:backtest -- --year 2026      # 拉取今年 5m 归档数据跑全年回测
pnpm run research:backtest -- --persist        # 持久化模拟账本与经验卡到本机
pnpm run research:status                       # 查看本机账本与经验统计
```

回测默认使用 `ict-visualizer/data/BTCUSDT-5m.json`（官方归档静态快照，非实时行情），可用 `--data <path>` 指定其他文件，默认不写本机账本。
`--stride 10` 表示每 10 根 K 线做一次 SMC + AI 分析，每根 K 线都推进挂单与持仓。
`--year 2026` 从币安官方归档拉取该年 5m 已收盘 K 线（fapi 优先、归档回退，缓存到 `.cache/binance-um/`），归档通常延迟至前天 UTC。

### 接入真实 AI

默认无模型配置时走 `heuristic` 决策，保证离线可复现闭环。配置后自动切换 `llm` 模式：

```bash
export SELF_EVOLVING_LLM_BASE="http://127.0.0.1:3425/v1"
export SELF_EVOLVING_LLM_MODEL="your-model"
export SELF_EVOLVING_LLM_KEY="your-key"
```

也可写入本机 `.trader_data/model_cfg.json`（`{ "base": "...", "model": "...", "key": "..." }`），该目录已加入 `.gitignore`。
请求失败或返回非 JSON 时自动回退启发式决策，不会中断回测。

## 边界

- 只使用模拟账本，不读取或提交实盘交易凭据，不提供实盘下单接口。
- 经验卡、账本、模型配置均为本机运行数据，不纳入版本库。
- 本目录是交易研究框架，回测结果基于历史静态快照，不构成投资建议。

## 目录

```
research/self-evolving/
  types.ts       数据契约
  strategy.ts    有界可版本化策略参数
  ict.ts         用户 ICT 规则（扫流动性 → 回踩扫荡段 OB）
  pa.ts          参考项目 PA 基线（EMA20 回踩 / 前高低突破）
  signals.ts     风格分派入口 + AI 压缩上下文
  risk.ts        ATR、订单几何、成本与动态定仓
  llm.ts         OpenAI 兼容客户端 + 启发式回退
  broker.ts      模拟盘账本、保护单状态机、幂等对账
  cards.ts       经验卡读写、相关性筛选、实绩统计
  review.ts      自动复盘与复盘调参
  runner.ts      闭环编排与 CLI
  selftest.ts    核心不变量自测
```
