# 架构说明 — SMC Pulse Predict

## 完整目录树

```
workspace/
├── artifacts/
│   ├── api-server/                     # Node.js/Express 后端
│   │   ├── src/
│   │   │   ├── index.ts                # 进程入口、端口绑定
│   │   │   ├── app.ts                  # Express 应用工厂、中间件挂载
│   │   │   ├── lib/
│   │   │   │   ├── logger.ts           # Pino 结构化日志
│   │   │   │   ├── fetchers/
│   │   │   │   │   ├── binance.ts      # Binance REST OHLCV 拉取（实际委托给 Yahoo）
│   │   │   │   │   └── yahoo.ts        # Yahoo Finance REST OHLCV 拉取
│   │   │   │   ├── realtime/
│   │   │   │   │   ├── binance-ws.ts    # Binance WebSocket（加密货币，多品种）
│   │   │   │   │   ├── forex-ws.ts      # Finnhub WS / Yahoo 轮询（外汇）
│   │   │   │   │   ├── candle-store.ts   # 进程内 K 线累加器
│   │   │   │   │   ├── sse-manager.ts    # SSE 客户端注册表 + 广播
│   │   │   │   │   ├── analysis-bridge.ts # candleClosed → buildReport → 缓存 + SSE
│   │   │   │   │   └── index.ts         # 统一导出（barrel）
│   │   │   │   └── smc/
│   │   │   │       ├── config.ts       # 共享调参常量（ATR、回看长度等）
│   │   │   │       ├── types.ts        # 全部共享 TypeScript 接口
│   │   │   │       ├── structure.ts    # 摆动点 + BOS/CHoCH + 阶段检测
│   │   │   │       ├── liquidity.ts    # 流动性池扫描器
│   │   │   │       ├── order-blocks.ts # OB/破坏块检测 + 置信度评分
│   │   │   │       ├── fvg.ts          # 公允价值缺口检测
│   │   │   │       ├── pd-array.ts     # 溢价/折价/均衡区域
│   │   │   │       ├── daily-bias.ts   # 高周期 1D 方向偏好计算
│   │   │   │       ├── smt.ts          # SMT 背离检测
│   │   │   │       └── report.ts       # 编排器 —— 汇总所有模块
│   │   │   └── routes/
│   │   │       ├── index.ts            # 路由挂载
│   │   │       ├── analysis.ts         # GET /api/analysis/{crypto,forex} + 缓存
│   │   │       ├── agents.ts           # POST /api/agents/{ask,pipeline} + Fireworks AI
│   │   │       ├── stream.ts           # GET /api/stream/:symbol（SSE 实时流）
│   │   │       ├── symbols.ts          # GET /api/symbols
│   │   │       └── health.ts           # GET /api/healthz
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── liquidity-hunter/               # React 前端单页应用
│   │   ├── src/
│   │   │   ├── main.tsx                # React 根节点挂载
│   │   │   ├── App.tsx                 # 路由配置（Wouter）
│   │   │   ├── pages/
│   │   │   │   ├── dashboard.tsx       # 主页面 —— 所有状态都在这里
│   │   │   │   └── not-found.tsx       # 404 兜底页
│   │   │   ├── components/
│   │   │   │   ├── ConfluenceCard.tsx  # 多周期级联汇总卡片
│   │   │   │   ├── ConfluenceSheet.tsx # 全屏多周期深度分析
│   │   │   │   ├── IntelligenceSheet.tsx # 单周期完整分析浮层
│   │   │   │   ├── ChartView.tsx       # 全屏图表（LW Charts v5）
│   │   │   │   ├── AgentChat.tsx       # 与 AI 分析师的问答聊天
│   │   │   │   ├── AgentPipeline.tsx   # 4 智能体顺序流水线面板
│   │   │   │   └── ui/                 # shadcn/ui 基础组件
│   │   │   └── hooks/
│   │   │       └── use-mobile.tsx
│   │   ├── public/
│   │   ├── package.json
│   │   ├── vite.config.ts
│   │   └── tsconfig.json
│   │
│   └── mockup-sandbox/                 # 画布/设计预览服务
│
├── lib/
│   ├── api-spec/
│   │   └── openapi.yaml               # OpenAPI 3.1 契约
│   ├── api-client-react/
│   │   └── src/generated/
│   │       └── api.schemas.ts         # 手工维护的 TS 类型 + React Query hooks
│   └── api-zod/
│       └── src/generated/
│           └── api.zod.ts             # Zod 模式
│
├── pnpm-workspace.yaml
├── package.json
├── README.md
├── ARCHITECTURE.md
├── TECHNICAL_REPORT.md
├── FRONTEND.md
├── BACKEND.md
├── AI_SYSTEM.md
└── ICT_IMPLEMENTATION.md
```

---

## 目录职责

| 路径 | 职责 |
|---|---|
| `artifacts/api-server/src/lib/smc/` | 整个 ICT/SMC 算法引擎 —— 不涉及任何 HTTP 逻辑 |
| `artifacts/api-server/src/lib/fetchers/` | 从外部 API 获取行情数据 |
| `artifacts/api-server/src/routes/` | HTTP 路由、校验、缓存、流式推送 |
| `artifacts/liquidity-hunter/src/pages/` | 页面级状态编排 |
| `artifacts/liquidity-hunter/src/components/` | 有状态与展示型 UI 组件 |
| `lib/api-client-react/` | 共享类型契约 + 数据请求 hooks |
| `lib/api-spec/` | OpenAPI 契约（API 接口面的唯一事实来源） |

---

## 前端组件层级

```
App (Wouter 路由)
└── Dashboard（页面）
    ├── Header（顶部栏）
    │   ├── 市场切换（CRYPTO / FOREX）
    │   ├── 品种 <select>
    │   ├── 交易风格胶囊按钮（SCALP / INTRADAY / SWING / ALL）
    │   ├── SMT 开关 + 关联品种 <select>
    │   ├── CHART 按钮 → ChartView（浮层）
    │   └── 自动刷新圆环 + 价格显示
    ├── ConfluenceCard
    │   └── 级联流程图（H4→H1→M15 等）
    ├── TfAgentCard × N（每个活跃周期一张）
    │   └── onOpen → IntelligenceSheet（浮层）
    │       ├── AgentPipeline
    │       └── AgentChat
    ├── 交易时段底栏
    ├── ConfluenceSheet（浮层，多周期深度分析）
    ├── IntelligenceSheet（浮层，单周期）
    └── ChartView（浮层，全屏图表）
```

---

## 后端模块层级

```
app.ts（Express 工厂）
└── routes/index.ts
    ├── routes/health.ts         GET /api/healthz
    ├── routes/symbols.ts        GET /api/symbols
    ├── routes/analysis.ts       GET /api/analysis/{crypto,forex}
    │   └── lib/smc/report.ts   buildReport()
    │       ├── structure.ts    analyzeStructure()
    │       ├── liquidity.ts    analyzeLiquidity()
    │       ├── order-blocks.ts analyzeOrderBlocks()
    │       ├── fvg.ts          analyzeFVG()
    │       ├── pd-array.ts     analyzePdArray()
    │       ├── daily-bias.ts   analyzeDailyBias()
    │       └── smt.ts          analyzeSMT()
    ├── routes/agents.ts         POST /api/agents/{ask,pipeline}
    │   └── Fireworks AI SSE 流
    └── routes/stream.ts         GET /api/stream/:symbol（SSE）+ /status
        ├── lib/realtime/binance-ws.ts   Binance US WS（加密货币）
        ├── lib/realtime/forex-ws.ts     Finnhub WS / Yahoo 轮询（外汇）
        ├── lib/realtime/candle-store.ts  进程内 K 线累加器
        ├── lib/realtime/sse-manager.ts   SSE 客户端广播器
        └── lib/realtime/analysis-bridge.ts  candleClosed → buildReport → 缓存 + SSE
```

---

## 数据流

### 分析请求生命周期

```
浏览器
  │  GET /api/analysis/crypto?symbol=BTCUSDT&timeframe=4h&correlatedSymbol=ETHUSDT
  ▼
routes/analysis.ts
  │  检查进程内缓存（key: "crypto|BTCUSDT|4h|ETHUSDT"）
  │  命中缓存 → 直接返回 JSON（< 1ms）
  │  未命中 ↓
  ▼
Promise.all([
  fetchBinanceCandles(BTCUSDT, 4h)        → 最多 300 根 K 线
  fetchBinanceDailyCandles(BTCUSDT)       → 最多 60 根日线
  fetchBinanceCandles(ETHUSDT, 4h)        → 关联品种 K 线
])
  ▼
buildReport(candles, "BTCUSDT", "crypto", "4h", options)
  │
  ├── analyzeStructure(candles, tf)        → StructureResult
  ├── analyzeFVG(candles, market)          → FairValueGap[]
  ├── analyzeLiquidity(candles, tf, mkt)   → LiquidityResult
  ├── analyzeOrderBlocks(candles, fvg)     → OrderBlock[]
  ├── analyzePdArray(candles, tf)          → PdArrayResult
  ├── analyzeDailyBias(dailyCandles)       → DailyBiasResult
  ├── analyzeSMT(candles, corrCandles)     → SmtDivergence
  │
  ├── 高周期偏好 → 调整订单块置信度
  ├── confluenceBoost() → 评分后的 DrawTarget[]
  ├── deriveSessionState()                 → string
  └── buildMarketNarrative()               → string
  ▼
SmcReport JSON（缓存 60 秒）
  ▼
浏览器 → TanStack Query → React 状态 → UI 渲染
```

### AI 智能体请求生命周期

```
用户输入问题或点击流水线
  ▼
POST /api/agents/ask   { question, report, history }
     /api/agents/pipeline { report }
  ▼
buildSystemPrompt(report)   ← 将完整 SmcReport 上下文以结构化文本注入
  ▼
fetch → Fireworks AI SSE 流
  ▼
服务端读取流 → 重新以 SSE 分块转发给浏览器
  ▼
前端 EventSource 读取 token 增量 → 追加到 UI
```

---

## 状态管理

前端没有全局状态管理器（没有 Redux/Zustand）。状态分布如下：

| 状态 | 位置 | 机制 |
|---|---|---|
| 市场、品种、周期风格、SMT 开关 | `dashboard.tsx` | `useState` |
| 分析报告（全部 7 个周期） | `dashboard.tsx` | TanStack Query（服务端状态） |
| 当前打开哪个面板 | `dashboard.tsx` | `useState<sheet | null>` |
| 图表打开标志 | `dashboard.tsx` | `useState<boolean>` |
| 图表当前周期 | `ChartView.tsx` | `useState<string>` |
| 智能体对话 | `AgentChat.tsx` | `useState<Message[]>` |
| 流水线流式输出 | `AgentPipeline.tsx` | `useState<AgentResult[]>` |
| 实时流连接 | `useRealtimeStream` hook | `useState<LiveTfData>`（各周期实时价格） |
| SSE K 线数据 | `useRealtimeStream` hook | `useState<CandleData[]>`（图表实时 K 线） |
| WS 连接状态 | `useRealtimeStream` hook | `useState<boolean>`（绿点指示） |

---

## API 通讯

所有 API 通讯都经过 `lib/api-client-react` 中维护的 TanStack Query hooks：

```ts
// 生成的 hook（手工维护）
const { data: report, isLoading, error } = useAnalyzeCrypto({
  symbol: "BTCUSDT",
  timeframe: "4h",
  correlatedSymbol: "ETHUSDT",
});
```

AI 端点使用原生 `EventSource` / `fetch` SSE，位于 `AgentChat.tsx` 和 `AgentPipeline.tsx`。

实时流使用专门的 SSE 端点：

```ts
// GET /api/stream/:symbol?timeframes=1m,5m,15m
// 返回 SSE 事件：connected、candle_update、candle_closed、report_update
// 前端通过 lib/realtime.ts 中的 useRealtimeStream() hook 消费
```

### API 端点汇总

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/healthz` | 健康检查 |
| GET | `/api/symbols` | 支持的交易品种 |
| GET | `/api/analysis/crypto` | 完整 SMC 报告（加密货币，缓存 60 秒） |
| GET | `/api/analysis/forex` | 完整 SMC 报告（外汇，缓存 60 秒） |
| POST | `/api/agents/ask` | AI 问答（SSE 流式） |
| POST | `/api/agents/pipeline` | 4 智能体流水线（SSE 流式） |
| GET | `/api/stream/:symbol` | 实时 K 线流（SSE） |
| GET | `/api/stream/status` | 实时系统状态（调试用） |

---

## Mermaid 图

### 分析流水线

```mermaid
flowchart TD
    A[HTTP GET /api/analysis/crypto] --> B{缓存命中？}
    B -->|是| C[返回缓存 JSON]
    B -->|否| D[从 Binance 拉取 OHLCV]
    D --> E[buildReport]
    E --> F[analyzeStructure]
    E --> G[analyzeLiquidity]
    E --> H[analyzeOrderBlocks]
    E --> I[analyzeFVG]
    E --> J[analyzePdArray]
    E --> K[analyzeDailyBias]
    E --> L[analyzeSMT]
    F & G & H & I & J & K & L --> M[confluenceBoost + 评分]
    M --> N[buildMarketNarrative]
    N --> O[SmcReport JSON]
    O --> P[缓存 60 秒]
    P --> C
```

### 多周期级联

```mermaid
flowchart LR
    H4[H4 定方向] -->|设定方向| H1[H1 确认]
    H1 -->|确认偏好| M15[M15 入场触发]
    M15 -->|逆势？| warn[⚠ 谨慎徽标]
    M15 -->|顺势？| entry[✓ 形态有效]
```

### 实时数据管线

```mermaid
flowchart TD
    BW[Binance US WebSocket] -->|kline 事件| BWS[binance-ws.ts]
    FW[Finnhub WS / Yahoo 轮询] -->|外汇数据| FWS[forex-ws.ts]
    BWS -->|CandleUpdate| CS[candle-store.ts]
    FWS -->|CandleUpdate| CS
    CS -->|发出 candleUpdate| SM[sse-manager.ts]
    CS -->|发出 candleClosed| AB[analysis-bridge.ts]
    AB -->|buildReport| SMC[SMC 引擎]
    SMC -->|SmcReport| CACHE[REST 缓存]
    SMC -->|SmcReport| SM
    SM -->|SSE 事件| BR[浏览器]
    CACHE -->|GET /api/analysis| BR
```

### 实时流程（每根 K 线收盘）

```
Binance WS / 外汇轮询器
  → candleStore.applyUpdate({isClosed: true})
    → 发出 "candleClosed"
      → sseManager：向浏览器广播 SSE "candle_closed"
      → analysis-bridge：
          1. candleStore.getCandles() → 最新 K 线数组
          2. buildReport() → 最新 SmcReport
          3. updateCachedReport() → 预热 REST 缓存
          4. sseManager.broadcastReport() → SSE "report_update"
            → 浏览器：onReportUpdate → setQueryData → 界面即时更新
```
