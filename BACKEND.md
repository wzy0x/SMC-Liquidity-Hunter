# 后端说明 — SMC Pulse Predict

## 概述

后端是一个无状态的 Node.js/Express 5 服务。它的职责是：

1. 通过 WebSocket 拉取实时 OHLCV 数据（加密货币：Binance US；外汇：Finnhub 或 Yahoo 轮询）
2. 从 Yahoo Finance 拉取 OHLCV 行情数据，用于首次加载 / 兜底
3. 在这些数据上运行 ICT/SMC 算法引擎
4. 将结果缓存 60 秒
5. 通过 SSE 向浏览器广播实时 K 线更新与重建后的 SMC 报告
6. 代理转发到大模型提供商的请求（Fireworks、AMD/vLLM、OpenAI、自定义），并以 SSE 流式返回响应
7. 提供 MCP（Model Context Protocol）服务，供外部 AI 智能体接入
8. 通过券商适配器执行交易（开发用 MockBroker，模拟盘用 AlpacaAdapter）

本服务不硬依赖数据库。即使没有 PostgreSQL 也能完整运行 —— 未设置 `DATABASE_URL` 时，交易台账和绩效矩阵接口返回空结果。

---

## 入口

### `src/index.ts`
进程入口。从环境变量读取 `PORT`，绑定 Express 应用，启动 HTTP 服务，并初始化实时连接：
- `binanceWs.subscribe("BTCUSDT", [...all 7 TFs])` —— 加密货币用 Binance US WebSocket
- `forexWs.subscribe("EURUSD=X", [...all 7 TFs])` —— 外汇用 Finnhub WS 或 Yahoo 轮询
- **MCP 服务** 监听 `MCP_PORT`（默认 3002），在 `/mcp` 上使用 HTTP 流式传输
- 收到 SIGTERM/SIGINT 时优雅关闭：关闭 WebSocket、停止轮询器、关闭 MCP 服务、关闭 Express

### `src/app.ts`
Express 应用工厂。配置：
- **Pino HTTP 中间件** —— 结构化 JSON 请求/响应日志
- **CORS** —— 允许所有来源（便于开发）
- **JSON 请求体解析** —— `express.json()` 处理 POST 请求体
- **路由挂载** —— 所有路由交给 `routes/index.ts`

---

## 路由

### `routes/index.ts`
中央路由挂载。在 `/api` 前缀下注册全部子路由：
```
/healthz           → routes/health.ts
/symbols           → routes/symbols.ts
/analysis/*        → routes/analysis.ts
/agents/*          → routes/agents.ts + agents-mcp.ts
/stream/*          → routes/stream.ts
/ledger/*          → routes/ledger.ts
/signals/*         → routes/ledger.ts
/broker/*          → routes/ledger.ts
/account           → routes/ledger.ts
```

---

### `routes/health.ts`
**GET /api/healthz**

返回 `{ status: "ok", timestamp }`。用于监控、Docker 健康检查和在线状态探测。

**输入**：无
**输出**：`{ status: "ok", timestamp: number }`

---

### `routes/symbols.ts`
**GET /api/symbols**

返回硬编码的支持品种列表（加密货币对与外汇对）。

**输入**：无
**输出**：
```json
{
  "crypto": [
    { "symbol": "BTCUSDT", "label": "BTC/USDT" },
    { "symbol": "ETHUSDT", "label": "ETH/USDT" },
    ...
  ],
  "forex": [
    { "symbol": "EURUSD=X", "label": "EUR/USD" },
    { "symbol": "GBPUSD=X", "label": "GBP/USD" },
    ...
  ]
}
```

---

### `routes/analysis.ts`
**GET /api/analysis/crypto** 与 **GET /api/analysis/forex**

核心分析接口。两者逻辑相同，只是数据源不同。

**查询参数**：
| 参数 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `symbol` | 是 | — | 交易品种（如 `BTCUSDT`、`EURUSD=X`） |
| `timeframe` | 否 | `4h` | K 线周期（`1m`、`5m`、`15m`、`1h`、`4h`、`1d`、`1w`） |
| `correlatedSymbol` | 否 | — | 用于 SMT 背离分析的第二个品种 |

**进程内缓存**：
- 缓存键：`"${market}|${symbol}|${timeframe}|${correlatedSymbol}"`（如 `"crypto|BTCUSDT|4h|ETHUSDT"`）
- TTL：60 秒
- 最大条目数：500（FIFO 淘汰）
- 实现：`Map<string, { data: unknown, expiresAt: number }>`

**请求流程**：
1. 校验必填参数
2. 查缓存 → 命中则立即返回
3. `Promise.all()` —— 并行拉取主 K 线、日线以及（如需要）关联品种 K 线
4. `buildReport()` —— 运行 SMC 引擎
5. 写入缓存
6. 返回 JSON

**错误处理**：拉取与构建包在 try/catch 中；失败时返回 `500` 及错误信息。

**性能**：未命中缓存时典型响应 150–300ms（主要耗时在外部 API 拉取）；命中缓存时 < 2ms。

---

### `routes/agents.ts`
**POST /api/agents/ask** 与 **POST /api/agents/pipeline**

AI 分析师接口。两者都通过 Server-Sent Events（SSE）流式返回。

**鉴权**：从环境变量读取 `FIREWORKS_API_KEY`，未设置时返回 500。

**模型**：`accounts/fireworks/models/deepseek-v4-pro`，地址 `https://api.fireworks.ai/inference/v1/chat/completions`

**`/agents/ask` 请求体**：
```json
{
  "question": "Where is the draw on liquidity?",
  "report": { ...SmcReport },
  "history": [{ "role": "user", "content": "..." }]
}
```

**`/agents/pipeline` 请求体**：
```json
{ "report": { ...SmcReport } }
```

**流式协议**：
- 设置 `Content-Type: text/event-stream`、`Cache-Control: no-cache`、`X-Accel-Buffering: no`
- 逐块读取 Fireworks 的 SSE 流
- 将每个 `delta.content` token 重新封装为一条 SSE 事件发出
- 妥善处理 `[DONE]` 结束标记和格式错误的 JSON 分块

完整的智能体流水线设计见 `AI_SYSTEM.md`。

---

### `routes/stream.ts`

**GET /api/stream/:symbol** 与 **GET /api/stream/status**

实时 SSE 流接口，用于推送实时 K 线数据和 SMC 报告更新。

**查询参数**：
| 参数 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `timeframes` | 否 | 全部 7 个 | 逗号分隔列表（如 `1m,5m,15m`） |

**流程**：
1. 将品种订阅到对应的实时数据源（加密货币走 Binance WS，外汇走 Finnhub/Yahoo）
2. 在 SSE 管理器中注册一个 SSE 客户端
3. 向浏览器推送 SSE 事件：`connected`（初始快照）、`candle_update`、`candle_closed`、`report_update`

**`/api/stream/status`**：返回调试信息 —— 已连接客户端数、各品种 K 线计数、活跃品种列表。

---

## 实时基础设施（`lib/realtime/`）

### `binance-ws.ts` —— 加密货币 WebSocket 管理器

连接 Binance US WebSocket（`wss://stream.binance.us:9443/ws`）获取实时 K 线数据。通过组合流在单个共享连接上支持多个品种。

**主要特性**：
- 多品种共享 WebSocket 连接（如 `btcusdt@kline_1m/ethusdt@kline_4h`）
- 遭遇地域限制（HTTP 451）时自动从 Binance US 回退到 Binance 全球站
- 指数退避重连：1s → 2s → 4s → 16s → 30s（有上限）
- 首次订阅时用 REST 回补历史数据（从 `GET /api/v3/klines` 拉 299 根已收盘 K 线）
- 把 Binance kline 事件映射为 `CandleUpdate` 并写入 `candleStore`

### `forex-ws.ts` —— 外汇实时管理器

双模式外汇数据管线。根据环境变量 `FINNHUB_API_KEY` 是否设置来选择模式：

| 模式 | 触发条件 | 行为 |
|---|---|---|
| **Finnhub** | 设置了 `FINNHUB_API_KEY` | Finnhub WebSocket 获取实时 tick 价格 + Finnhub REST 轮询获取 K 线数据 |
| **Yahoo 兜底** | 无密钥 | 每 15 秒轮询一次 Yahoo，覆盖所有已订阅周期 |

**品种映射**（Yahoo → Finnhub）：
| Yahoo | Finnhub |
|---|---|
| `EURUSD=X` | `OANDA:EUR_USD` |
| `GBPUSD=X` | `OANDA:GBP_USD` |
| `USDJPY=X` | `OANDA:USD_JPY` |

两种模式都汇入同一条管线：`candleStore → analysis-bridge → 缓存 + SSE report_update`。

### `candle-store.ts` —— 进程内 K 线累加器

线程安全的 `Map<"SYMBOL|TF", Candle[]>` 存储。通过 Node.js `EventEmitter` 发出事件：
- `candleUpdate` —— 未收盘 K 线的价格变化时（加密货币 1 分钟线约每秒一次）
- `candleClosed` —— K 线收盘并移入已收盘列表时

主要方法：`applyUpdate()`、`seedCandles()`（从 REST 回补批量加载）、`getCandles()`、`getSnapshot()`、`getStatus()`。

### `sse-manager.ts` —— SSE 广播管理器

管理浏览器的 SSE 客户端连接。监听 `candleStore` 事件并广播给订阅了对应品种的所有客户端；指定了周期时按周期过滤。

主要方法：`addClient()`、`broadcast()`、`broadcastReport()`（用于 `report_update` 事件）。

### `analysis-bridge.ts` —— K 线收盘 → SMC 报告重建

把实时 K 线管线接入 SMC 引擎。收到 `candleClosed` 时：
1. 从 `candleStore` 取出最新 K 线数组
2. 运行完整 SMC 引擎（`buildReport`）—— 耗时 < 50ms
3. 通过 `updateCachedReport()` 预热 REST 分析缓存
4. 通过 SSE `report_update` 把最新 `SmcReport` 推送给浏览器

能识别市场类型：根据品种命名约定判断是加密货币还是外汇，并调用相应的日线拉取函数。

---

## 数据拉取器

### `lib/fetchers/binance.ts`

从 Binance 公共 REST API 拉取 OHLCV 数据（行情数据无需 API 密钥）。

**`fetchBinanceCandles(symbol, timeframe)`**
- URL：`https://api.binance.com/api/v3/klines?symbol={symbol}&interval={tf}&limit=300`
- 将 Binance K 线数组 `[openTime, open, high, low, close, volume, ...]` 映射为 `Candle` 对象
- `time` 字段是 Unix 时间戳，单位 **秒**（由 Binance 毫秒值除以 1000）
- 最多返回 300 根 K 线

**`fetchBinanceDailyCandles(symbol)`**
- 同一端点，`interval=1d&limit=60`
- 仅用于日线偏好计算

**周期映射**：
| 应用周期 | Binance interval |
|---|---|
| `1m` | `1m` |
| `5m` | `5m` |
| `15m` | `15m` |
| `1h` | `1h` |
| `4h` | `4h` |
| `1d` | `1d` |
| `1w` | `1w` |

**错误处理**：响应非 `ok` 时抛出携带 Binance 错误信息的异常。

---

### `lib/fetchers/yahoo.ts`

从 Yahoo Finance REST API 拉取 OHLCV 数据（无需 API 密钥）。

**`fetchYahooCandles(symbol, timeframe)`**
- URL：`https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval={yf_interval}&range={range}`
- 将 Yahoo 的并行数组 `timestamp[]`、`quote.open[]`、`quote.high[]`、`quote.low[]`、`quote.close[]`、`quote.volume[]` 映射为 `Candle` 对象
- 过滤 null/undefined 值（Yahoo 在盘前盘后经常返回 null）

**Yahoo 周期映射**：
| 应用周期 | Yahoo interval | Range |
|---|---|---|
| `1m` | `1m` | `1d` |
| `5m` | `5m` | `5d` |
| `15m` | `15m` | `5d` |
| `1h` | `60m` | `60d` |
| `4h` | `4h` | `60d` |
| `1d` | `1d` | `1y` |
| `1w` | `1wk` | `5y` |

**局限**：Yahoo Finance 的 API 是非官方的，流量高峰时可能返回 HTTP 429。60 秒缓存可缓解重复请求。

---

## SMC 引擎

### `lib/smc/config.ts`

所有 SMC 模块共用的集中配置常量。修改这里的数值会一致地影响整个引擎。关键参数：

| 常量 | 取值 | 作用 |
|---|---|---|
| `pivotLookbackPerTf` | 各周期 2–5 | 回看 K 线越多，摆动点越少但越重要 |
| `atrPeriodPerTf` | 各周期 6–14 | 周期越短，对噪声过滤的反应越灵敏 |
| `equalLevelThreshold` | 0.001 | 0.1% —— 两个价位要多接近才算 EQH/EQL |
| `obLookForward` | 3 | 在位移之前向前回看多少根 K 线来寻找订单块 K 线 |
| `sessionWeights` | 见配置 | 流动性评分中的时段乘数 |
| `maxCandles` | 300 | 拉取的最大 K 线数 |
| `maxDailyCandles` | 60 | 用于高周期偏好的日线数量 |

---

### `lib/smc/types.ts`

全部共享 TypeScript 接口。它是 SMC 引擎与 API 响应之间数据契约的**唯一事实来源**。在此新增的任何字段都必须在 `lib/api-client-react/src/generated/api.schemas.ts` 中同步。

关键接口：
- `Candle` —— OHLCV K 线
- `StructureResult` —— 摆动点、结构突破、趋势、偏好、阶段、叙事、证据
- `LiquidityPool` —— BSL/SSL/EQH/EQL，含评分与扫荡概率
- `OrderBlock` —— 含置信度、confidenceFactors、破坏块标记
- `FairValueGap` —— 含回补比例和反向标记
- `PdArrayResult` —— 溢价/折价/均衡区域
- `DailyBiasResult` —— 高周期方向偏好及证据
- `SmtDivergence` —— 检测到的背离及置信度与时间戳
- `DrawTarget` —— 带评分和证据的价格目标
- `SmcReport` —— 完整汇总报告

---

### `lib/smc/structure.ts`

**输入**：`Candle[]`、`timeframe: string`
**输出**：`StructureResult`

**关键函数**：

`calcATR(candles, period)` —— Wilder ATR 平滑（基于 EMA）。用于摆动点检测中的噪声过滤，并作为整个引擎的缩放基准。

`findPivots(candles, atr, lookback)` —— 扫描每根 K 线，判断其高点/低点是否在 ±lookback 窗口内占主导，带 ATR 缩放的噪声容差。返回高点索引数组和低点索引数组。**不按 K 线颜色过滤** —— 符合 ICT 的正确定义。

`detectPhase(breaks, bias)` —— 读取最近 5 次结构突破，判定当前市场阶段。

`analyzeStructure(candles, tf)` —— 编排摆动点检测与突破扫描。构建 `StructurePoint[]`（分类为 HH/HL/LH/LL）和 `StructureBreak[]`（BOS/CHoCH）。用顺势突破数占总突破数的比例计算 `confidence`。从主导摆动点序列推导 `bias`。调用 `detectPhase()`。生成 `narrative` 和 `evidence[]` 文本。

**方向偏好置信度算法**：
```
alignedBreaks = 方向与 structure.bias 一致的突破
confidence = alignedBreaks.length / max(1, breaks.length)
confidence 限制在 [0.25, 0.92]
```

---

### `lib/smc/liquidity.ts`

**输入**：`Candle[]`、`timeframe: string`、`market: Market`
**输出**：`LiquidityResult`

**`analyzeLiquidity(candles, tf, market)`**：
1. 运行摆动点检测（与 structure.ts 相同的 ATR + 回看参数，来自共享配置）
2. 每个摆动高点 → BSL 池，每个摆动低点 → SSL 池
3. 将距离在 `equalLevelThreshold` 内的池归组 → EQH/EQL
4. 为每个池评分：基础分 = 时段权重 × 触碰次数 × 近期衰减
5. 计算 `probabilityOfSweep`：指数距离衰减 + 时段 + 偏好加成
6. 按分数降序排序
7. 返回 `nearestBSL` = 当前价格**上方**最近的未扫池，`nearestSSL` = 当前价格**下方**最近的未扫池

**流动性池的时段判定**：
按池所在 K 线的 UTC 小时：
- 0–6 → "asia"（亚洲）
- 6–12 → "london"（伦敦）
- 12–17 → "newYork"（纽约）
- 17–20 → "overlap"（重叠时段，权重 1.5 倍）

---

### `lib/smc/order-blocks.ts`

**输入**：`Candle[]`、`FairValueGap[]`
**输出**：`OrderBlock[]`

**`analyzeOrderBlocks(candles, fvg)`**：
1. 计算 ATR 用于位移检测
2. 扫描位移行情（实体超过 1.5× ATR 的大 K 线）
3. 对每个位移，向前回看 `obLookForward` 根 K 线，寻找最后一根反向颜色的 K 线
4. 确定近端（proximal，入场区边界）和远端（distal，失效位）
5. 检查 0.5% 临近范围内是否有 FVG 共振
6. 综合多个因子计算置信度（见 ICT_IMPLEMENTATION.md）
7. 检查后续 K 线是否已消耗（收盘越过远端）
8. 从价格已穿过的、被消耗的订单块中识别破坏块（Breaker Block）

**订单块边界判定（符合 ICT 定义）**：
```
看涨 OB（上涨行情前的看跌位移 K 线）：
  proximal = candle.open   ← 阴线实体顶部
  distal   = candle.low    ← 下影线底部

看跌 OB（下跌行情前的看涨位移 K 线）：
  proximal = candle.open   ← 阳线实体底部
  distal   = candle.high   ← 上影线顶部
```

---

### `lib/smc/fvg.ts`

**输入**：`Candle[]`、`market: Market`
**输出**：`FairValueGap[]`

**`analyzeFVG(candles, market)`**：
扫描每三根 K 线 `[i-1, i, i+1]`：
- 看涨 FVG：`candles[i-1].high < candles[i+1].low` → 两根影线之间的缺口
- 看跌 FVG：`candles[i-1].low > candles[i+1].high` → 两根影线之间的缺口

初次检测后，扫描后续 K 线计算 `fillFraction` —— 价格已进入缺口的比例。当回补达到 1.0 且价格收在另一侧之外时，标记 `isInversion = true`（反向 FVG）。

过滤掉小于 `fvgMinBodyRatio × ATR` 的 FVG（噪声过滤）。

---

### `lib/smc/pd-array.ts`

**输入**：`Candle[]`、`timeframe: string`
**输出**：`PdArrayResult`

**`analyzePdArray(candles, tf)`**：
1. 确定交易区间：摆动点检测中最近的重要摆动高点和摆动低点
2. 计算 `equilibrium = (high + low) / 2`
3. 判定 `currentBias`：
   - `currentPrice > equilibrium × 1.01` → "premium"（溢价）
   - `currentPrice < equilibrium × 0.99` → "discount"（折价）
   - 其他 → "equilibrium"（均衡）
4. 生成 5 个 PD 区域：深度溢价（75–100%）、溢价（50–75%）、均衡（45–55%）、折价（25–50%）、深度折价（0–25%）

---

### `lib/smc/daily-bias.ts`

**输入**：`Candle[]`（1D 周期 K 线）
**输出**：`DailyBiasResult`

**`analyzeDailyBias(dailyCandles)`**：
- 在日线上运行摆动点检测
- 若最近 3 个以上摆动点形成清晰的 HH/HL 或 LH/LL 序列 → 基于结构的方向偏好（强度 0.55–0.88）
- 日线出现确认性 BOS → 强度提升到 0.88
- 兜底：SMA(20) 相对位置 → 弱偏好信号（强度上限 0.20）
- 生成 `evidence[]` 说明偏好依据
- 通过统计顺势日线数量跟踪同向偏好的 `consecutiveDays`

---

### `lib/smc/smt.ts`

**输入**：`Candle[]`（主品种）、`Candle[]`（关联品种）、`primarySymbol`、`correlatedSymbol`
**输出**：`SmtDivergence`

**`analyzeSMT(primary, correlated, primarySym, corrSym)`**：
1. 按 `time` 字段对齐两组 K 线（丢弃另一序列中无对应 K 线的柱）
2. 找出两个序列中最近的摆动高点
3. 检测背离：
   - **看跌 SMT**：主品种创出新高 HH；关联品种在大致同一根 K 线上形成更低高点 LH
   - **看涨 SMT**：主品种创出新低 LL；关联品种在同一根 K 线上形成更高低点 HL
4. 计算置信度：
   - 幅度：`|log(primarySwing / corrSwing)|` —— 对数尺度背离
   - 时间：`1 / (1 + barDifference)` —— 两个摆动点相隔多少根 K 线
   - 拒绝幅度小于 0.1% 的背离

---

### `lib/smc/report.ts`

编排器。按顺序调用每个模块，应用跨模块调整，并组装最终的 `SmcReport`。

**`buildReport(candles, symbol, market, timeframe, options)`**：

```
1. analyzeStructure()    → structure
2. analyzeFVG()          → fvg
3. analyzeLiquidity()    → liquidity
4. analyzeOrderBlocks()  → orderBlocks
5. analyzePdArray()      → pdArray
6. analyzeDailyBias()    → dailyBias
7. analyzeSMT()          → smt          （仅当提供了关联品种 K 线）

8. 高周期偏好 → 调整 OB 置信度：
   - 顺势 OB：confidence += 0.12，前置 "✓ HTF bias aligned"
   - 逆势 OB：confidence -= 0.15，追加 "✗ Counter-trend OB"

9. confluenceBoost() 作用于每个目标 → 评分后的 DrawTarget[]

10. deriveSessionState() → sessionState 字符串

11. candles.slice(-100)  → recentCandles（图表数据）

12. buildMarketNarrative() → narrative 字符串

13. 返回组装完成的 SmcReport
```

**`confluenceBoost(price, orderBlocks, fvgs, bias, pdBias, smt)`**：
返回一个 `multiplier`（初始 1.0），作用于目标的基础分：
- 0.5% 范围内存在未消耗 OB → `+0.35 × ob.confidence`
- 价格位于未回补 FVG 内 → `+0.20`
- PD 区域与偏好同向 → `+0.10`
- 检测到 SMT → `+0.08`

**`buildMarketNarrative(report)`**：
按阅读顺序构造 1–4 句文本：
1. 日线偏好方向
2. 伦敦扫荡事件（若在过去 4 小时内且处于 06:00–08:00 窗口）
3. 最近一次 BOS/CHoCH 事件
4. OB + PD 区域背景
5. SMT 确认（若检测到）
6. 排名第一的目标位

---

## 日志

### `lib/logger.ts`

导出一个 Pino 日志实例。HTTP 中间件（`pino-http`）自动记录：
- 每个请求：方法、URL、请求 ID
- 每个响应：状态码、响应耗时

结构化 JSON 输出便于在生产日志聚合工具中检索。

---

## 性能特征

| 操作 | 典型耗时 |
|---|---|
| 缓存命中（REST 分析） | < 2ms |
| SMC 引擎计算 | 5–20ms |
| K 线收盘 → 报告重建 → SSE 推送 | < 100ms |
| Binance REST K 线拉取 | 80–200ms |
| Yahoo Finance 拉取 | 100–300ms |
| 完整未缓存加密货币请求 | 150–300ms |
| 完整未缓存外汇请求 | 200–400ms |
| AI 问答流（首 token） | 300–800ms |
| AI 流水线（全部 4 个智能体） | 8–15s |
| Binance WebSocket 延迟 | 距交易所 < 100ms |
| 外汇 Yahoo 轮询间隔 | 15s（使用 Finnhub REST 时 60s） |

实时管线让实时数据不再依赖 60 秒缓存 —— K 线一收盘，服务端立即重建 SMC 报告并在 100ms 内推送给所有浏览器，完全绕过 REST API。

---

## 环境变量

| 变量 | 是否必需 | 说明 |
|---|---|---|
| `PORT` | 是 | HTTP 服务端口 |
| `MCP_PORT` | 否 | MCP 服务端口（默认 3002） |
| `FIREWORKS_API_KEY` | 是（AI 功能） | 分析师智能体的 Fireworks AI API 密钥 |
| `LLM_PROVIDER` | 否 | 大模型提供商：`fireworks`（默认）、`amd`、`openai`、`custom` |
| `LLM_MODEL` | 否 | 覆盖所用提供商的模型名 |
| `LLM_BASE_URL` | 否 | 覆盖大模型基础 URL |
| `LLM_API_KEY` | 否 | 覆盖大模型 API 密钥 |
| `FINNHUB_API_KEY` | 否 | 外汇实时 WebSocket 的 Finnhub API 密钥。不配置时回退到 Yahoo 轮询（免费、无需密钥） |
| `ALPACA_API_KEY_ID` | 否 | Alpaca 模拟盘 API 密钥 ID，与 secret 同时设置才启用 AlpacaAdapter |
| `ALPACA_API_SECRET_KEY` | 否 | Alpaca 模拟盘 API 密钥 secret |
| `CORS_ORIGINS` | 否 | 逗号分隔的允许来源（默认 `*`） |
| `DATABASE_URL` | 否 | 用于交易持久化的 PostgreSQL 连接（可选） |
| `LOG_LEVEL` | 否 | Pino 日志级别（默认 `info`） |
| `NODE_ENV` | 否 | `development` 或 `production` |

---

## 执行引擎（`lib/execution/`）

### BrokerAdapter 接口（`BrokerAbstraction.ts`）

抽象券商接口，定义 `name`、`isReady`、`executeOrder(signal, mode)`、`getBalance()`、`getOpenOrders()`、`closeOrder(orderId)`、`getOrderStatus(orderId)`。同时导出 `deriveSide(signal)` —— 根据 take_profit 相对 entry_price 的位置判断 BUY/SELL 的共享辅助函数。

### MockBrokerAdapter

基于文件的开发用模拟券商。把订单以 JSONL 文件形式存放在 `data/mock_broker/`（pending_orders.jsonl、executed_orders.jsonl），另有 account_balance.json。默认余额：$100,000。不调用任何外部 API。

### AlpacaAdapter（`AlpacaAdapter.ts`）

通过 Alpaca Markets API 进行真实模拟盘交易（`paper-api.alpaca.markets` —— 硬编码，绝不指向实盘端点）。需要 `ALPACA_API_KEY_ID` + `ALPACA_API_SECRET_KEY`。

- **品种转换**：把 8 个 Binance 风格交易对（BTCUSDT→BTC/USD、ETHUSDT→ETH/USD 等）映射为 Alpaca 格式。未映射的品种和外汇对会返回明确的拒绝。
- **REVIEW 模式**：返回预演结果 —— 绝不调用 Alpaca API。
- **LIVE 模式**：向 `/v2/orders` POST 市价单。通过 `APCA-API-KEY-ID` 和 `APCA-API-SECRET-KEY` 请求头鉴权（不是 Bearer）。
- **状态映射**：14 种 Alpaca 状态字符串映射为 4 状态联合类型（PENDING/FILLED/CANCELLED/REJECTED）。无法识别的状态默认按 PENDING 处理并记录警告日志。
- 构造函数可优雅降级 —— 缺少凭证时 `isReady = false`。

### ExecutionManager

用模式（REVIEW/LIVE）包装一个 BrokerAdapter。切换到 LIVE 需要 `{ confirm: "LIVE" }`；切回 REVIEW 立即生效（紧急刹车）。在模块加载时选定：两个 API 密钥环境变量都设置则用 AlpacaAdapter，否则用 MockBrokerAdapter。

### 券商路由

| 路由 | 方法 | 用途 |
|---|---|---|
| `/api/broker/status` | GET | 返回 `{ broker_name, is_ready, mode, is_paper }` |
| `/api/broker/mode` | POST | 设置执行模式。LIVE 需要 `{ confirm: "LIVE" }`；REVIEW 立即生效 |
| `/api/account` | GET | 从当前券商返回 `{ balance, open_orders }` |
| `/api/signals/execute` | POST | 按服务端当前模式执行信号（不接受请求体里的 mode） |
| `/api/signals/generate` | POST | 拉取 K 线、运行 SMC、生成信号并记入台账 |
| `/api/ledger` | GET | 按条件查询信号（asset、setup、symbol、mode、limit） |
| `/api/ledger/pending` | GET | 等待结果的信号 |
| `/api/performance-matrix` | GET | 按维度组合统计的绩效指标 |
| `/api/performance-matrix/rebuild` | POST | 触发全量矩阵重建 |

### 信号生成器（`lib/services/SignalGenerator.ts`）

把 SmcReport 转换为 UnifiedTradeSignal（支持单周期和多周期级联两种模式）。入场价取最近顺势 OB 或 FVG，止损取对侧流动性池，止盈取排名第一的 DOL 目标。置信度 = 30% 结构 + 40% 共振 + 30% 首要 OB。

### 交易台账 + 绩效矩阵

基于 PostgreSQL 的 Drizzle ORM（`lib/db`）。`trades` 表（31 列，analysis_context 为 jsonb，5 个索引）和 `performanceMatrix` 表（19 列，7 维唯一索引）。连接池惰性初始化 —— 未设置 DATABASE_URL 时不会崩溃。

---

## MCP 服务（`lib/mcp/`）

FastMCP v4.3.2 服务与 Express 并行运行，监听 3002 端口、路径 `/mcp`（HTTP 流式传输）。外部 AI 智能体（如 Claude Desktop）可连接并使用 11 个 SMC 分析工具、2 个资源和 1 个提示词模板。

### MCP 工具（11 个）

| 工具 | 参数 | 数据来源 |
|---|---|---|
| `analyze_structure` | symbol, timeframe | 实时 WebSocket K 线存储 |
| `analyze_liquidity` | symbol, timeframe | 实时 WebSocket K 线存储 |
| `analyze_order_blocks` | symbol, timeframe | 实时 WebSocket K 线存储 |
| `analyze_fvg` | symbol, timeframe | 实时 WebSocket K 线存储 |
| `analyze_pd_array` | symbol, timeframe | 实时 WebSocket K 线存储 |
| `get_daily_bias` | symbol | Binance/Yahoo REST 日线 |
| `detect_smt` | primarySymbol, correlatedSymbol, timeframe | 实时 WebSocket K 线存储 |
| `get_draw_targets` | symbol, timeframe | 实时 WebSocket K 线存储 |
| `build_full_report` | symbol, timeframe | WebSocket + REST 日线 |
| `get_live_candles` | symbol, timeframe, limit | 实时 WebSocket K 线存储 |
| `scan_all_timeframes` | symbol | 实时 WebSocket K 线存储 |

### 支持 MCP 的智能体（`routes/agents-mcp.ts`）

`POST /api/agents/ask-mcp` —— 使用 MCP 工具注册表在进程内执行工具（绕过 FastMCP 内部实现）。大模型会收到全部 11 个工具的 OpenAI 风格函数定义，自主决定调用哪个，并可迭代串联最多 3 轮工具调用。

---

## 大模型提供商抽象（`lib/llm/provider.ts`）

通过 `LLM_PROVIDER` 环境变量支持四个提供商：`fireworks`（默认，DeepSeek V4 Pro）、`amd`（本地 vLLM/ROCm，Gemma 4 26B）、`openai`（GPT-4o）、`custom`（任意 OpenAI 兼容端点）。所有大模型调用都走相同的 `/chat/completions` OpenAI 兼容模式，支持流式与非流式。

---

## 可扩展性考量

当前架构刻意保持简单和无状态：

- **水平扩展**：多个服务实例可以无共享状态地运行，因为缓存是进程内的（每个实例自建缓存）。如需真正的共享缓存，把 Map 换成 Redis。
- **数据源限制**：Binance 公共端点允许较高请求频率。Yahoo Finance 是非官方的且有限流 —— 60 秒缓存对外汇用户至关重要。
- **AI 成本**：Fireworks AI 按 token 计费。系统提示词约 400 token，最大回复 1024 token。每次分析流水线成本约 $0.003–0.005。
- **内存**：缓存 Map 最多 500 条 × 平均约 20KB 报告 ≈ 10MB，远低于任何服务器上限。
