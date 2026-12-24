# AI 分析自进化交易系统（研究分支）

分支 `research/self-evolving-trader`：把 [wtiaw/self-evolving-trader](https://github.com/wtiaw/self-evolving-trader) 的闭环思路接入本仓库的 SMC/ICT 引擎。
只借鉴架构思想，不拷贝其 Rust 代码。**AI 是分析决策主体，直接给出订单参数（action / side / entry / sl / tp1 / tp2），代码只提供结构证据、有界校验与执行。**

- `skills/ict/*.txt`：**AI 的 ICT 规则文档**（对标参考项目 `knowledge/seed/`，按文件名排序拼接为 system 提示词，不内嵌代码）
- `skills/pa/*.txt`：参考项目 PA 基线规则文档（对照）
- `knowledge/cards/`：静态经验卡（随仓库提交，对标参考项目 `knowledge/cards/`）
- `knowledge/cards_live/`：本机增量经验卡（gitignore，对标参考项目 `cards_live/`）
- `ict.ts`：**用户自己的 ICT 结构扫描器**（默认启用），把扫荡池、OB 区间、规则 1/2 路径与回踩状态整理成证据喂给 AI
- `pa.ts`：参考项目自带的 PA 风格上下文（EMA20 回踩 / 前高低突破），仅作对照基线

## 你的 ICT 做单规则（`skills/ict/`）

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
    ↓  buildReport() + describeIctContext()/describePaContext()
SMC 引擎摘要 + ICT 扫荡/OB/回踩结构证据（代码只提供事实）
    ↓  analyzeWithAi()                    OpenAI 兼容接口 / 离线分析桩
AI 自主分析并直接输出 JSON：action / side / entry / sl / tp1 / tp2 / setup_type / reason / strategy
    ↓  applyStrategyPatch()               范围 clamp + TP2 几何修正 + version 自增 + TTL
    ↓  validateAiOrder() + validateAndSize()
AI 订单参数校验（AI 给价被拒则不下单，不回退脚本候选）+ 确定性风控 + 名义价值×0.04% 手续费
    ↓  stepAccount()                      本地模拟盘
挂单成交、TP1 减仓保本、TP2 / SL / 时间平仓
    ↓  reviewTrade() + 经验卡             复盘对齐、证据入卡、按相关性与质量精选进下一轮 Prompt
下一版策略参数
```

## 与参考项目的思路映射

| 参考项目机制 | 本分支实现 |
|---|---|
| `knowledge/seed/*.txt`：启动时按文件名排序拼接为 system 提示词，决策 12,000 字 / 复盘 6,000 字压缩 | `llm.ts` 的 `loadSkill` / `compactSeedPrompt`：读取 `skills/<style>/*.txt` 排序拼接、按 mtime 热更新、字符预算压缩 |
| `build_prompt_with_stats`：20 根 K 线 + 经验统计 + 经验卡，AI 直接输出订单参数 | `llm.ts` 的 `buildAnalysisPrompt` / `analyzeWithAi`；ICT/PA 结构证据由 `describeIctContext` / `describePaContext` 提供，AI 自主决定 `hold` 或 `place_market / place_stop / place_limit` 与完整价格 |
| `validate_ai_order`：AI 给价被拒则不下单，不回退脚本候选 | `validateAiOrder` 校验方向、入场偏移、0.3–6 ATR 止损、几何、费用与净盈亏比后交 `risk.ts` 定仓 |
| 有版本、有 TTL 的 `StrategyParams` + 范围 clamp | `strategy.ts`，仅行为参数变化递增 `version`，过期信号不进订单 |
| 手续费按名义价值计、确定性风控 | `risk.ts` + `broker.ts`：币安 0.04% 单边 × 名义价值（本金 × 杠杆）；风险预算、杠杆、集中度 |
| 本地模拟盘、保护单、恢复对账 | `broker.ts`：本地 jsonl/json 账本、TP1 减仓保本、信号键幂等去重，不连接实盘 |
| `knowledge/cards/` 静态卡 + `cards_live/` 本机增量 | `cards.ts`：`knowledge/cards/` 随仓库提交、`knowledge/cards_live/` 仅 `--persist` 写入，两层按 id 去重合并 |
| 自动复盘、经验卡、精选样本进 Prompt | `review.ts` + `cards.ts`：按周期/品种/质量相关性筛选、episode 去重、卡片携带 ICT 证据与 setup 实绩 |
| 复盘形成下一版参数 | `reviewToStrategyPatch()`：负期望降风险、正期望恢复，再经 `strategy.ts` clamp |
| Token 统计与成本控制 | 只发送最近 20 根已收盘 K 线 + 压缩结构证据 + 精选经验卡；统计 prompt/completion/total |

## 快速开始

```bash
pnpm run research:test                         # 12 项核心不变量自测（含 AI 订单校验、ICT 规则与 Skill 加载）
pnpm run research:analyze                      # 对最新 500 根 5m K 线跑一次分析（默认 ICT）
pnpm run research:backtest -- --stride 10      # 顺序重放 499 根 K 线，跑 ICT 闭环
pnpm run research:backtest -- --style pa       # 切到参考项目 PA 基线做对照
pnpm run research:backtest -- --year 2026      # 拉取今年 5m 归档数据跑全年回测
pnpm run research:backtest -- --skill my_rules/    # 覆盖 AI 规则目录或单文件
pnpm run research:backtest -- --persist        # 持久化模拟账本与经验卡到本机
pnpm run research:status                       # 查看本机账本与经验统计
```

回测默认使用 `ict-visualizer/data/BTCUSDT-5m.json`（官方归档静态快照，非实时行情），可用 `--data <path>` 指定其他文件，默认不写本机账本。
`--stride 10` 表示每 10 根 K 线做一次 SMC + AI 分析，每根 K 线都推进挂单与持仓。
`--year 2026` 从币安官方归档拉取该年 5m 已收盘 K 线（fapi 优先、归档回退，缓存到 `.cache/binance-um/`），归档通常延迟至前天 UTC。
AI 规则默认读取 `skills/<style>/*.txt` 按文件名排序拼接（决策 12,000 字、复盘 6,000 字压缩；可用 `--skill <path>` 或 `SELF_EVOLVING_SKILL` 覆盖目录或单文件，按 mtime 热更新）；代码不内嵌交易规则。`knowledge/cards_live/` 与账本已清空，`--persist` 才会写入增量经验卡。

### 接入真实 AI

默认无模型配置时走 `offline_stub`（离线分析桩：按 ICT/PA 结构证据模拟 AI 直接输出订单 JSON，用于跑通闭环与校验链路，不代表真实 AI 判断）。配置后自动切换 `llm` 模式，由真实模型自主分析入场：

```bash
export SELF_EVOLVING_LLM_BASE="http://127.0.0.1:3425/v1"
export SELF_EVOLVING_LLM_MODEL="your-model"
export SELF_EVOLVING_LLM_KEY="your-key"
```

也可写入本机 `.trader_data/model_cfg.json`（`{ "base": "...", "model": "...", "key": "..." }`），该目录已加入 `.gitignore`。
请求失败或返回非 JSON 时回退离线分析桩，不会中断回测。

## 边界

- 只使用模拟账本，不读取或提交实盘交易凭据，不提供实盘下单接口。
- 经验卡、账本、模型配置均为本机运行数据，不纳入版本库。
- 本目录是交易研究框架，回测结果基于历史静态快照，不构成投资建议。

## 目录

```
research/self-evolving/
  skills/ict/*.txt      AI 的 ICT 规则（00 人设 / 01 检查单 / 02 规则契约 / cycle_* 周期模板）
  skills/pa/*.txt       AI 的 PA 对照基线规则
  knowledge/cards/      静态经验卡（随仓库提交）
  knowledge/cards_live/ 本机增量经验卡（gitignore）
  types.ts       数据契约
  strategy.ts    有界可版本化策略参数
  ict.ts         用户 ICT 结构扫描器（扫荡/OB/回踩证据，供 AI 分析）
  pa.ts          PA 基线上下文（EMA20 回踩 / 前高低突破）
  signals.ts     AI 压缩上下文
  risk.ts        ATR、订单几何、成本与动态定仓
  llm.ts         AI 主导分析（Prompt 构建、订单参数解析与校验、离线分析桩）
  broker.ts      模拟盘账本、保护单状态机、幂等对账
  cards.ts       经验卡读写、相关性筛选、实绩统计
  review.ts      自动复盘与复盘调参
  runner.ts      闭环编排与 CLI
  selftest.ts    核心不变量自测
```
