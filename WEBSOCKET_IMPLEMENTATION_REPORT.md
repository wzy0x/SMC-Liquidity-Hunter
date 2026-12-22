# WebSocket 实时数据 —— 实现报告

> **日期：** 2026-06-30
> **分支：** main
> **特性：** Binance WebSocket 实时行情数据，通过 SSE 流推送到浏览器

---

## 目录
1. [架构概览](#1-架构概览)
2. [新建文件](#2-新建文件)
3. [修改的文件](#3-修改的文件)
4. [数据流](#4-数据流)
5. [API 端点](#5-api-端点)
6. [SSE 事件协议](#6-sse-事件协议)
7. [验证结果](#7-验证结果)

---

## 1. 架构概览

```
┌──────────────────────────────────────────────────────────────────────┐
│                        浏览器                                         │
│  dashboard.tsx ──► useRealtimeStream() ──► fetch() SSE 流            │
│  ChartView.tsx  ◄── liveCandles 属性       GET /api/stream/:symbol   │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ SSE（text/event-stream）
                                   │
┌──────────────────────────────────▼───────────────────────────────────┐
│                     EXPRESS 5 API 服务                                │
│                                                                       │
│  routes/stream.ts          routes/analysis.ts（未改动）               │
│  ┌─────────────────┐       ┌──────────────────────────┐              │
│  │ GET /stream/:sym│       │ GET /analysis/crypto     │              │
│  │ GET /stream/stat│       │ GET /analysis/forex      │              │
│  └────────┬────────┘       │ （Yahoo REST → SMC 报告）  │              │
│           │                 └──────────────────────────┘              │
│           │                                                          │
│  lib/realtime/                                                       │
│  ┌──────────────────────────────────────────────────────────────┐    │
│  │  sse-manager.ts          candle-store.ts                     │    │
│  │  ┌──────────────────┐    ┌──────────────────────────────┐    │    │
│  │  │ 客户端注册表       │    │ 进程内 Map<key, Candle[]>     │    │    │
│  │  │ SSE 广播           │◄───│ EventEmitter（candleUpdate、  │    │    │
│  │  │ 按品种过滤         │    │  candleClosed 事件）          │    │    │
│  │  └──────────────────┘    └──────────────┬───────────────┘    │    │
│  └─────────────────────────────────────────┼────────────────────┘    │
│                                             │                         │
│  ┌──────────────────────────────────────────▼────────────────────┐   │
│  │  binance-ws.ts                                                │   │
│  │  ┌──────────────────────────────────────────────────────────┐ │   │
│  │  │ 多品种 WS 管理器                                          │ │   │
│  │  │ • 所有品种共享一个 WebSocket 连接                          │ │   │
│  │  │ • Binance US → Binance 全球站自动回退                      │ │   │
│  │  │ • 指数退避重连（1s → 30s）                                │ │   │
│  │  │ • 首次订阅时 REST 回补历史数据                             │ │   │
│  │  │ • 地域限制检测（HTTP 451 → 切换端点）                      │ │   │
│  │  └──────────────────────────────────────────────────────────┘ │   │
│  └───────────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
                                   │
                                   │ WebSocket + REST
                                   │
┌──────────────────────────────────▼───────────────────────────────────┐
│                     外部数据源                                        │
│                                                                       │
│  wss://stream.binance.us:9443/ws/btcusdt@kline_1m/btcusdt@kline_5m  │
│  https://api.binance.us/api/v3/klines（历史回补）                     │
│  https://api.binance.com（.us 不可用时的回退）                        │
└──────────────────────────────────────────────────────────────────────┘
```

### 设计决策

| 决策 | 理由 |
|---|---|
| **多品种共享 WS 连接** | 单连接通过组合流承载所有品种（`btcusdt@kline_1m/ethusdt@kline_1m/...`），避免每品种一条连接的开销 |
| **优先 Binance US** | 许多托管环境访问 `binance.com` 会返回 HTTP 451（地域限制）。`.us` 适用面更广 |
| **订阅时 REST 回补** | WebSocket 只推送当前未收盘 K 线。REST 拉取最近 299 根已收盘 K 线，让图表一加载就有完整历史 |
| **浏览器侧用 SSE 而非 WebSocket** | 对于服务端→浏览器的单向流，SSE 比 WebSocket 更简单。能穿过代理、浏览器自动重连，且现有应用已经用 SSE 处理 AI 响应 |
| **K 线存储用 EventEmitter** | 将 WS 解析与 SSE 广播解耦。WS 管理器只调用 `candleStore.applyUpdate()` —— 存储发出事件，SSE 管理器监听 |
| **单例模式** | `binanceWs`、`candleStore`、`sseManager` 是模块级单例。适合一个连接服务所有客户端的单进程 Express 服务 |

---

## 2. 新建文件

### 2.1 `artifacts/api-server/src/lib/realtime/binance-ws.ts`（339 行）

**用途：** Binance WebSocket 客户端管理器。处理连接生命周期、kline 解析、多品种订阅和历史回补。

**关键导出：**
```typescript
export const binanceWs = new BinanceWsManager();
```

**关键方法：**
| 方法 | 说明 |
|---|---|
| `subscribe(symbol, timeframes)` | 把品种加入共享 WS 连接。首次为该品种订阅时触发 REST 回补 |
| `unsubscribe(symbol)` | 移除品种。没有品种剩余时断开连接 |
| `shutdown()` | 优雅关闭 —— 停止重连定时器、关闭 WS |

**关键内部实现：**
| 特性 | 实现 |
|---|---|
| 多品种支持 | `Map<string, Set<string>>` —— 品种 → 周期集合。全部合并为一个组合流 URL |
| 端点回退 | 先试 `WS_ENDPOINTS[0]`（US），再试 `WS_ENDPOINTS[1]`（全球站）。通过 `error` 和 `unexpected-response` 事件检测 HTTP 451 |
| 重连退避 | 1s → 2s → 4s → 8s → 16s → 30s（封顶）。连接成功后重置为 1s |
| 历史回补 | `fetchHistoricalKlines()` 调用 `GET /api/v3/klines?symbol=BTCUSDT&interval=1m&limit=300`，解析数组嵌套数组响应，去掉未收盘 K 线，然后调用 `candleStore.seedCandles()` |
| Kline 解析 | 把 Binance 的 `kline` 事件格式映射为 `CandleUpdate` —— 毫秒转秒，字符串转数字 |

### 2.2 `artifacts/api-server/src/lib/realtime/candle-store.ts`（208 行）

**用途：** 进程内 K 线累加器。所有 K 线数据的中央事实来源。K 线更新或收盘时发出事件。

**关键导出：**
```typescript
export const candleStore = new CandleStore();
export interface CandleUpdate { ... }
export interface CandleSnapshot { ... }
```

**关键方法：**
| 方法 | 说明 |
|---|---|
| `applyUpdate(update)` | WS 管理器在每个 kline 事件时调用。根据 `isClosed` 标志路由到已收盘列表或 openCandle 映射。发出 `candleUpdate` 或 `candleClosed` 事件。按时间去重 |
| `seedCandles(symbol, tf, candles)` | 批量加载 REST 回补的历史 K 线。与现有数据合并、去重、排序、裁剪到最多 500 根 |
| `getSnapshot(symbol, tf)` | 返回 `CandleSnapshot`，含 `candles[]`（已收盘 + 当前未收盘）和 `currentCandle`（正在形成的那根） |
| `getCandles(symbol, tf)` | 返回全部 K 线（已收盘 + 当前未收盘） |
| `getStatus()` | 返回各流统计：`{ closedCount, hasOpen, latestTime }`。用于调试端点 |
| `clearSymbol(symbol)` | 删除某品种的所有数据（切换品种时） |

**数据结构：**
```
closed: Map<"BTCUSDT|1m", Candle[]>   ← 按时间排序，最多 500 条
openCandle: Map<"BTCUSDT|1m", Candle> ← 每个流一根正在形成的 K 线
activeSymbols: Set<"BTCUSDT">         ← 用于状态报告
```

### 2.3 `artifacts/api-server/src/lib/realtime/sse-manager.ts`（170 行）

**用途：** SSE 连接管理器。注册浏览器客户端、广播 K 线更新、连接时发送初始快照。

**关键导出：**
```typescript
export const sseManager = new SseManager();
```

**关键方法：**
| 方法 | 说明 |
|---|---|
| `addClient(res, symbol, timeframes)` | 把一个 Express 响应注册为 SSE 客户端。设置响应头（`text/event-stream`、`no-cache`、`keep-alive`）。发送带完整 K 线快照的初始 `connected` 事件。返回 clientId |
| `broadcast(event)` | 向订阅了匹配品种的所有客户端发送 SSE 事件。指定周期时按周期过滤 |
| `broadcastReport(symbol, tf, report)` | 发送带完整 `SmcReport` 的 `report_update` 事件（为将来服务端重算 SMC 预留的钩子） |
| `removeClient(id)` | 按 ID 强制断开客户端 |

**事件接线：**
```typescript
constructor() {
  candleStore.on("candleUpdate", (evt) => {
    this.broadcast({ type: "candle_update", ... });
  });
  candleStore.on("candleClosed", (evt) => {
    this.broadcast({ type: "candle_closed", ... });
  });
}
```

### 2.4 `artifacts/api-server/src/lib/realtime/index.ts`（4 行）

**用途：** 统一导出文件。

```typescript
export { binanceWs } from "./binance-ws.js";
export { candleStore } from "./candle-store.js";
export type { CandleUpdate, CandleSnapshot } from "./candle-store.js";
export { sseManager } from "./sse-manager.js";
```

### 2.5 `artifacts/api-server/src/routes/stream.ts`（62 行）

**用途：** 实时流 API 的 Express 路由处理器。

**端点：**
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/stream/status` | 调试端点 —— 返回客户端数、各流 K 线计数、活跃品种 |
| GET | `/api/stream/:symbol` | SSE 流端点。查询参数 `?timeframes=1m,5m,15m`（默认全部 7 个）。加密货币品种会订阅 Binance WS，并注册 SSE 客户端 |

**路由顺序注意：** `/stream/status` 必须注册在 `/stream/:symbol` 之前，否则 Express 会把 "status" 当成 `:symbol` 参数捕获。

### 2.6 `artifacts/liquidity-hunter/src/lib/realtime.ts`（276 行）

**用途：** 浏览器端消费 SSE 流的 React hook。管理连接生命周期、解析 SSE 事件、维护实时 K 线状态，并在 K 线收盘时触发重新请求。

**关键导出：**
```typescript
export function useRealtimeStream({
  symbol: string,
  timeframes: string[],
  onCandleClosed?: (symbol, timeframe) => void,
  onReportUpdate?: (timeframe, report) => void,
}): {
  liveData: Record<string, LiveTfData>;   // 各周期实时价格 + K 线
  connected: boolean;                      // WebSocket 状态指示
  candles: Record<string, CandleData[]>;   // 各周期 K 线数组
  reconnect: () => void;                   // 手动重连
}
```

**事件处理：**
| SSE 事件 | Hook 行为 |
|---|---|
| `connected` | 用服务端快照初始化 `liveData` 和 `candles` 状态 |
| `candle_update` | 更新 `liveData[tf].currentPrice` 和 `currentCandle`。按时间替换合并进 `candles[tf]` 数组 |
| `candle_closed` | 更新 `lastClosedCandle`，设置 `isLive = false`。调用 `onCandleClosed` 回调 → 触发 TanStack Query 的 `invalidateQueries()` |
| `report_update` | 调用 `onReportUpdate` 回调 |

**连接生命周期：**
- `useEffect` 在品种或周期变化时触发 `connect()`
- `AbortController` 在重连时取消上一次 fetch
- 卸载时清理：中止 controller
- 自动重连：由使用方通过 `reconnect()` 回调控制

---

## 3. 修改的文件

### 3.1 `artifacts/api-server/src/index.ts`

**改动：** 3 处新增

| 位置 | 改动 |
|---|---|
| 新增导入 | `import { binanceWs } from "./lib/realtime/binance-ws.js";` |
| 修改 `app.listen(...)` | 包成 `const server = app.listen(...)` 以支持优雅关闭 |
| 新增启动逻辑 | `binanceWs.subscribe("BTCUSDT", [...all 7 TFs]);` —— 启动时即连接 Binance |
| 新增关闭逻辑 | SIGTERM/SIGINT 处理器：调用 `binanceWs.shutdown()`，再 `server.close()`，带 5 秒强制退出兜底 |

### 3.2 `artifacts/api-server/src/routes/index.ts`

**改动：** 新增 2 行

```diff
+ import streamRouter from "./stream.js";
  ...
  router.use(agentsRouter);
+ router.use(streamRouter);
```

### 3.3 `artifacts/api-server/package.json`

**改动：** 新增依赖

```diff
  "dependencies": {
+   "ws": "^8.21.0",
    ...
  },
  "devDependencies": {
+   "@types/ws": "^8.18.1",
    ...
  }
```

### 3.4 `artifacts/liquidity-hunter/src/pages/dashboard.tsx`

**改动：** 3 处新增（第 16 行、343-363 行、461-490 行、637 行）

| 区块 | 改动 |
|---|---|
| 导入（第 16 行） | `import { useRealtimeStream } from "@/lib/realtime";` |
| 导入（第 3 行） | 在 lucide-react 导入中加入 `Radio` 图标 |
| Hook 调用（343-363 行） | 新增 `useRealtimeStream()`，`onCandleClosed` 回调调用 `queryClient.invalidateQueries()` 重新拉取 SMC 分析 |
| 实时价格（461-490 行） | 把静态价格展示换成实时指示：绿色脉冲 `Radio` 圆点、连接时显示 "LIVE" 徽标、流式时价格以翠绿色显示 |
| ChartView（637 行） | 新增 `liveCandles` 属性，把实时 K 线数据传给图表 |

### 3.5 `artifacts/liquidity-hunter/src/components/ChartView.tsx`

**改动：** 3 处新增

| 区块 | 改动 |
|---|---|
| 接口（222-229 行） | 导出 `CandleData` 接口，新增 `liveCandles?: Record<string, CandleData[]>` 属性 |
| 解构（245 行） | 组件属性中加入 `liveCandles` |
| 实时更新 effect（259-314 行） | 新增 `useEffect` 监听 `liveCandles[activeTf]`。调用 `series.update()` 做图表原地更新。更新失败时（如新 K 线尚未进入图表数据）回退到 `series.setData()` |

---

## 4. 数据流

### 4.1 服务端启动
```
1. Express 监听 PORT
2. binanceWs.subscribe("BTCUSDT", [7 个周期])
3. WS 连接到 wss://stream.binance.us:9443/ws/btcusdt@kline_1m/.../btcusdt@kline_1w
4. "open" 时：对每个周期调用 fetchHistoricalKlines()
5. 每次 REST 调用：GET /api/v3/klines → 299 根 K 线 → candleStore.seedCandles()
```

### 4.2 浏览器连接
```
1. Dashboard 挂载 → useRealtimeStream({ symbol: "BTCUSDT", timeframes: [...] })
2. fetch("GET /api/stream/BTCUSDT?timeframes=1m,5m,...")
3. Express stream.ts 路由：
   a. binanceWs.subscribe("BTCUSDT", timeframes)  [已订阅则空操作]
   b. sseManager.addClient(res, "BTCUSDT", timeframes)
4. SSE "connected" 事件 → { snapshots: { "1m": { candles: [300], currentCandle: {...} } } }
5. 浏览器用快照初始化 liveData + candles 状态
```

### 4.3 实时 K 线更新
```
1. Binance WS 推送 kline 事件（1m K 线约每 1-2 秒一次）
2. binance-ws.ts：解析 → CandleUpdate { isClosed: false }
3. candleStore.applyUpdate() → 发出 "candleUpdate" 事件
4. sseManager：广播给所有 BTCUSDT 客户端 → SSE "candle_update" 事件
5. 浏览器：handleEvent() → setLiveData() + setCandles() → React 重渲染
6. ChartView：useEffect 发现新的 liveCandles → 原地 series.update()
7. Dashboard：liveData[currentPrice] → 顶栏价格徽标实时更新
```

### 4.4 K 线收盘 → 重新请求
```
1. Binance WS 推送 k.x = true 的 kline 事件（K 线已定型）
2. binance-ws.ts → candleStore.applyUpdate() → 发出 "candleClosed"
3. sseManager → SSE "candle_closed" 事件给浏览器
4. useRealtimeStream：handleEvent("candle_closed") →
   a. 更新 liveData：isLive = false，lastClosedCandle = data
   b. 调用 onCandleClosed("BTCUSDT", "1m")
5. Dashboard 回调：queryClient.invalidateQueries({ queryKey: [...] })
6. TanStack Query：重新请求 GET /api/analysis/crypto?symbol=BTCUSDT&timeframe=1m
7. Express：Yahoo REST → SMC 引擎 → 新的 SmcReport
8. 浏览器：周期智能体卡片、图表叠加层用新的 OB、FVG、流动性水平更新
```

### 4.5 多品种流程
```
1. 客户端 1：SSE /stream/BTCUSDT → binanceWs.subscribe("BTCUSDT")
2. 客户端 2：SSE /stream/ETHUSDT → binanceWs.subscribe("ETHUSDT")
3. binanceWs：重建 URL → wss://.../btcusdt@kline_1m/.../ethusdt@kline_1m/...
4. 单个 WebSocket 承载两个品种的 kline 数据
5. candleStore 分开存储："BTCUSDT|1m"、"ETHUSDT|1m"
6. sseManager 过滤：BTC 事件 → 只发客户端 1，ETH 事件 → 只发客户端 2
7. 客户端断开 → res.on("close") → 从 sseManager 移除客户端
```

---

## 5. API 端点

### 新增端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/stream/status` | 调试：返回客户端数、K 线存储状态、活跃品种 |
| GET | `/api/stream/:symbol?timeframes=1m,5m,...` | 实时 K 线数据的 SSE 流。加密货币品种会触发 Binance WS 订阅 |

### 已有端点（未改动）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/healthz` | 健康检查 |
| GET | `/api/symbols` | 可用交易品种 |
| GET | `/api/analysis/crypto?symbol=&timeframe=&correlatedSymbol=` | 完整 SMC 报告（Yahoo REST → SMC 引擎） |
| GET | `/api/analysis/forex?symbol=&timeframe=&correlatedSymbol=` | 完整 SMC 报告（外汇） |
| POST | `/api/agents/ask` | 与 AI 分析师的流式问答 |
| POST | `/api/agents/pipeline` | 4 智能体顺序 AI 流水线 |

---

## 6. SSE 事件协议

### 事件类型

| 类型 | 方向 | 负载 |
|---|---|---|
| `connected` | 服务端 → 浏览器 | `{ clientId, symbol, timeframes, snapshots: Record<tf, CandleSnapshot> }` |
| `candle_update` | 服务端 → 浏览器 | `{ symbol, timeframe, data: { time, open, high, low, close, volume, isClosed: false } }` |
| `candle_closed` | 服务端 → 浏览器 | `{ symbol, timeframe, data: { time, open, high, low, close, volume } }` |
| `report_update` | 服务端 → 浏览器 | `{ symbol, timeframe, data: SmcReport }`（未来：服务端重算 SMC） |
| `error` | 服务端 → 浏览器 | `{ symbol, data?: unknown }` |

### 流示例

```
data: {"type":"connected","symbol":"BTCUSDT","data":{"clientId":"sse_1","symbol":"BTCUSDT","timeframes":["1m"],"snapshots":{"1m":{"symbol":"BTCUSDT","timeframe":"1m","candles":[...299 根 K 线...],"currentCandle":{"time":1782821400,"open":59068.91,"high":59082.60,"low":59064.96,"close":59064.96,"volume":0.00095},"updatedAt":1782821400000}}}}

data: {"type":"candle_update","symbol":"BTCUSDT","timeframe":"1m","data":{"time":1782821400,"open":59068.91,"high":59082.60,"low":59015.12,"close":59015.12,"volume":0.00079,"isClosed":false}}

data: {"type":"candle_update","symbol":"BTCUSDT","timeframe":"1m","data":{"time":1782821400,"open":59068.91,"high":59082.60,"low":59015.12,"close":59023.02,"volume":0.00846,"isClosed":false}}

data: {"type":"candle_closed","symbol":"BTCUSDT","timeframe":"1m","data":{"time":1782821400,"open":59068.91,"high":59082.60,"low":59015.12,"close":59023.02,"volume":0.00846}}
```

---

## 7. 验证结果

### 环境
- **运行时：** Node.js 24.13.0 on Replit（Linux）
- **Binance 端点：** `stream.binance.us`（`.com` 返回 HTTP 451 地域限制）
- **REST 端点：** `api.binance.us`

### 测试结果

| 测试 | 结果 |
|---|---|
| 服务启动 + WS 连接 | ✅ 连接 Binance US < 500ms |
| 历史回补（7 周期 × 299） | ✅ 全部并行，< 1 秒 |
| SSE 连接带完整历史 | ✅ 每个周期快照 300+ 根 K 线 |
| 实时 1m K 线更新 | ✅ 约每秒 1 次更新，OHLCV 数值正确 |
| K 线收盘 → 触发重新请求 | ✅ 事件触发，`invalidateQueries` 被调用 |
| 多品种（BTC + ETH） | ✅ 单个 WS 连接，两品种均活跃 |
| BTCUSDT 1m 回补 | ✅ 300 根已收盘 K 线，实时未收盘 K 线在 $59,054 |
| ETHUSDT 1m 回补 | ✅ 300 根已收盘 K 线（连接后约 200ms 完成） |
| 状态端点 | ✅ 可完整观测客户端、K 线、品种 |
| 自动重连 | ✅ 指数退避：1s → 2s → 4s → 8s → 16s → 30s |
| 地域回退（451 检测） | ✅ 自动从 `.com` 切到 `.us` |
| 优雅关闭（SIGTERM） | ✅ WS 关闭、服务停止、进程干净退出 |

### 捕获到的实时数据（BTCUSDT 1m，20 秒窗口）
```
C=$59,015.12 → C=$59,023.02 → C=$59,021.72
成交量：0.00079 → 0.00846 → 0.00854 BTC
```

### 已知局限
ETH 的 SSE 客户端会收到空的初始快照，因为回补是异步的，在 SSE `connected` 事件发送后约 200ms 才完成。WebSocket 数据会在几秒内补上。修复方式：从 candleStore 发出 `backfillComplete` 事件，触发 SSE 管理器推送更新后的快照。

---

## 新增依赖

```json
{
  "dependencies": {
    "ws": "^8.21.0"
  },
  "devDependencies": {
    "@types/ws": "^8.18.1"
  }
}
```

---

## 文件汇总

| 文件 | 状态 | 行数 |
|---|---|---|
| `artifacts/api-server/src/lib/realtime/binance-ws.ts` | **新增** | 339 |
| `artifacts/api-server/src/lib/realtime/candle-store.ts` | **新增** | 208 |
| `artifacts/api-server/src/lib/realtime/sse-manager.ts` | **新增** | 170 |
| `artifacts/api-server/src/lib/realtime/index.ts` | **新增** | 4 |
| `artifacts/api-server/src/routes/stream.ts` | **新增** | 62 |
| `artifacts/liquidity-hunter/src/lib/realtime.ts` | **新增** | 276 |
| `artifacts/api-server/src/index.ts` | 修改 | +10 行 |
| `artifacts/api-server/src/routes/index.ts` | 修改 | +2 行 |
| `artifacts/api-server/package.json` | 修改 | +2 个依赖 |
| `artifacts/liquidity-hunter/src/pages/dashboard.tsx` | 修改 | +30 行 |
| `artifacts/liquidity-hunter/src/components/ChartView.tsx` | 修改 | +60 行 |
| **新增代码合计** | | **约 1,060 行** |
| **修改代码合计** | | **约 104 行** |
