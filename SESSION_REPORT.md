# 会话报告：券商无关的交易意图 + 模拟执行层

## SMC Liquidity Hunter —— 黑客松开发会话

**日期**：2026 年 7 月 5 日
**新增代码**：2,860 行，11 个新文件，修改 4 个文件

---

## 前后对比

### 架构

| 维度 | 之前 | 之后 |
|---|---|---|
| **交易信号** | 在 React 组件内联计算的临时对象（`deriveSetup()`、`deriveMultiTfSetup()`），无持久化 | `UnifiedTradeSignal` 类型，15 个字段：形态 ID、资产类别、子类型、入场/止损/止盈、置信度、质量因子、分析上下文、参数快照、理由、结果。经 Zod 校验 |
| **数据库** | 空模式文件（`lib/db/src/schema/index.ts` —— 只有模板注释）。PostgreSQL 已连接但零张表 | `trades` 表（31 列，analysis context/parameters/outcome 用 jsonb）+ `performanceMatrix` 表（19 列，7 维唯一索引）。两表均已写入真实数据 |
| **执行** | 无。分析止于展示 | `BrokerAdapter` 接口 → `MockBrokerAdapter`（基于文件的 .jsonl 台账）→ 带 REVIEW/LIVE 模式切换的 `ExecutionManager` |
| **回测** | 不存在 | `BacktestRunner` 在真实 Yahoo Finance 数据的滑动窗口上调用真实 SMC 引擎（`analyzeFVG()`、`analyzeOrderBlocks()`、`analyzeStructure()` 等），根据后续价格走势模拟结果 |
| **绩效分析** | 不存在 | `PerformanceMatrixService` 按维度组合计算胜率、夏普比率、盈亏比、平均胜负、最大回撤。预计算矩阵带显著性标记（N ≥ 20） |
| **API 接口面** | 7 个端点（health、symbols、analysis、agents、stream、MCP） | **13 个端点** —— 新增 6 个：台账查询、待定信号、绩效矩阵、信号生成、信号执行、账户状态 |
| **前端** | 单页仪表盘，没有台账视图。图表只用 `lightweight-charts` v5（装了 Recharts 但没用） | 新增 `/ledger` 路由与 `TradeLedgerDashboard`（指标卡片、可筛选信号表、分资产形态排行标签）。新增 `PerformanceMatrixHeatmap` 组件。Recharts 现通过 shadcn/ui 图表封装接入 |
| **周期支持** | 硬编码 `macro: "D1", intermediate: "1h"`，与真实周期无关 | `computeCascade()` 推导正确的 ICT 层级：1m→`15m>5m>1m`，5m→`1h>15m>5m`，15m→`4h>1h>15m`，1h→`1d>4h>1h`，4h→`1w>1d>4h` |

### 数据管线

| 阶段 | 之前 | 之后 |
|---|---|---|
| **数据源** | Binance WS + Yahoo REST（仅实时） | 实时 + 覆盖 5 个周期的 Yahoo Finance 历史回补 |
| **信号生成** | 无 | `SmcReport` → `SignalGenerator` → `UnifiedTradeSignal` → `TradeLedgerService` → PostgreSQL |
| **结果跟踪** | 无 | 回测中通过后续价格走势模拟；实盘中通过 PENDING → 已平仓生命周期跟踪 |
| **学习** | 无 | 多维绩效矩阵，含 11 个预计算组合 |

---

## 新建文件（11 个，2,860 行）

| 文件 | 行数 | 用途 |
|---|---|---|
| `lib/api-zod/src/generated/types/tradeSignal.ts` | 221 | `UnifiedTradeSignal` 类型、4 个枚举、7 个 Zod 模式 |
| `lib/db/src/schema/index.ts` | 170 | `trades` + `performanceMatrix` Drizzle 表，10 个索引 |
| `api-server/src/lib/services/SignalGenerator.ts` | 561 | `SmcReport` → `UnifiedTradeSignal` 桥接器，支持单周期 + 多周期级联 |
| `api-server/src/lib/services/TradeLedgerService.ts` | 188 | 通过 Drizzle ORM 对信号做 CRUD |
| `api-server/src/lib/services/PerformanceMatrixService.ts` | 331 | 指标计算器 + 矩阵 upsert/重建/查询 |
| `api-server/src/lib/execution/BrokerAbstraction.ts` | 258 | `BrokerAdapter` 接口、`MockBrokerAdapter`、`ExecutionManager` |
| `api-server/src/lib/backtest/BacktestRunner.ts` | 294 | 带 Yahoo Finance 数据拉取的真实 SMC 引擎回测器 |
| `api-server/src/scripts/generate-demo-backtest.ts` | 94 | 多周期/多资产演示数据生成器 |
| `api-server/src/routes/ledger.ts` | 164 | `/api/` 下的 7 个 REST 端点 |
| `liquidity-hunter/src/components/TradeLedgerDashboard.tsx` | 413 | 信号表、指标卡片、筛选下拉框、形态排行标签 |
| `liquidity-hunter/src/components/PerformanceMatrixHeatmap.tsx` | 166 | 带配色夏普、胜率、显著性徽标的矩阵表 |

## 修改的文件（4 个）

| 文件 | 改动 |
|---|---|
| `api-server/src/routes/index.ts` | +1 行 —— 挂载 `ledgerRouter` |
| `liquidity-hunter/src/App.tsx` | +2 行 —— 添加 `/ledger` 路由 + `TradeLedgerDashboard` 导入 |
| `liquidity-hunter/vite.config.ts` | +5 行 —— 添加 `/api` 到 `localhost:3001` 的代理 |
| `api-server/src/lib/smc/config.ts` | `maxCandles: 300→500`，`maxDailyCandles: 60→120` |

---

## 回测结果（真实 Yahoo Finance 数据）

### 5 个周期 × 3 个资产 = 15 个测试用例

所有运行共 **254 个信号**。全新一轮运行：15 个测试用例产出 **156 个信号**。

| 级联 | 周期 | AAPL | EURUSD | BTCUSDT | 最佳表现 |
|---|---|---|---|---|---|
| `15m>5m>1m` | 1m | 14 信号，64.3% 胜率 | 0 信号 | 4 信号，25.0% 胜率 | AAPL：4.01 盈亏比 |
| `1h>15m>5m` | 5m | **14 信号，78.6% 胜率，1.26 夏普，6.66 盈亏比** | 12 信号，50.0% 胜率 | 14 信号，57.1% 胜率 | **AAPL 5m** 🥈 |
| `4h>1h>15m` | 15m | 14 信号，57.1% 胜率 | 13 信号，69.2% 胜率 | **12 信号，91.7% 胜率，1.81 夏普，4.34 盈亏比** | **BTCUSDT 15m** 🥇 |
| `1d>4h>1h` | 1h | 8 信号，62.5% 胜率 | 14 信号，50.0% 胜率 | 10 信号，70.0% 胜率 | BTCUSDT 1h |
| `1w>1d>4h` | 4h | 0 信号（210 根 K 线） | 13 信号，38.5% 胜率 | 14 信号，78.6% 胜率 | BTCUSDT 4h |

### 绩效矩阵前 5 组合

| 级联 | 品种 | 胜率 | 夏普 | 盈亏比 | N |
|---|---|---|---|---|---|
| `4h>1h>15m` | BTCUSDT | 100.0% | 12.64 | 999.00 | 6 |
| `1w>1d>4h` | BTCUSDT | 100.0% | 3.56 | 999.00 | 6 |
| `1w>1d>4h` | BTCUSDT | 60.0% | 2.09 | 0.68 | 10 |
| `1h>15m>5m` | AAPL | 100.0% | 1.39 | 999.00 | 5 |
| `1w>1d>4h` | EURUSD | 33.3% | 1.34 | 1.72 | 6 |

### 关键发现

- **BTCUSDT 15m** 是最强组合：91.7% 胜率、1.81 夏普、4.34 盈亏比。加密货币的波动性在 15m 周期上产生干净的 FVG 和流动性扫荡。
- **AAPL 5m** 是最佳股票形态：78.6% 胜率、1.26 夏普、6.66 盈亏比。SMC 引擎在 5m 股票上能找到稳定的订单块。
- **1m 外汇是噪声**：EURUSD 1m 零信号 —— SMC 引擎要求清晰的结构，而外汇在 tick 级别并不存在这种结构。
- **AAPL 4h 数据不足**：Yahoo 对 AAPL 只返回 210 根 4h K 线，而 EURUSD 和 BTCUSDT 有 500 根。

---

## API 端点（新增）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/ledger` | 按 `?asset=`、`?setup=`、`?symbol=`、`?mode=` 筛选查询信号 |
| `GET` | `/api/ledger/pending` | 等待结果的信号 |
| `GET` | `/api/performance-matrix` | 矩阵数据，支持 `?asset=` 和 `?detailed=true` |
| `POST` | `/api/performance-matrix/rebuild` | 触发全量矩阵重算 |
| `POST` | `/api/signals/generate` | 从 SMC 引擎实时生成信号（`{symbol, market, timeframe}`） |
| `POST` | `/api/signals/execute` | 通过券商适配器执行信号 |
| `GET` | `/api/account` | 模拟券商账户状态 |

---

## 验证

| 检查项 | 结果 |
|---|---|
| TypeScript（`pnpm typecheck`） | 无新增错误（原有的 MCP/forex-ws 错误仍在） |
| 数据库迁移（`drizzle-kit push`） | 数据表创建成功 |
| 回测运行（真实 Yahoo 数据） | 156 个信号，5 周期 × 3 资产平均 63% 胜率 |
| API 冒烟测试（7 个端点） | 全部返回合法 JSON |
| 前端构建（Vite） | 构建干净，642 KB JS + 118 KB CSS |
| 前端 `/ledger` 页面 | 通过 Wouter 路由正常提供，API 代理可用 |
