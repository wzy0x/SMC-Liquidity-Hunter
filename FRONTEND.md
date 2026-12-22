# 前端说明 — SMC Pulse Predict

## 概述

前端是一个用 Vite + TypeScript 构建的 React 18 单页应用。它通过 HTTP 连接后端，渲染一个高信息密度、实时的市场情报仪表盘。项目没有全局状态管理器 —— 所有状态都放在 `dashboard.tsx`（服务端状态由 TanStack Query 管理，UI 状态由 `useState` 管理）。

**设计理念**：信息密度优先于留白。每个像素都要有意义。全站使用等宽字体，让表格场景中的数字对齐。

---

## 技术栈

| 库 | 用途 |
|---|---|
| React 18 | 组件框架 |
| Vite | 构建工具与开发服务器 |
| Tailwind CSS | 原子化优先的样式方案 |
| shadcn/ui | 基础组件（dialog、sheet、select 等） |
| TanStack Query v5 | 服务端状态管理与缓存 |
| Lightweight Charts v5 | K 线图渲染 |
| Framer Motion | 动画 |
| Wouter | 轻量客户端路由 |
| Lucide React | 图标集 |
| Fetch API (SSE) | 实时流客户端 |

---

## 页面

应用有四个页面：**仪表盘**（`/`）、**分析**（`/analytics`）、**券商**（`/broker`）和 **404**（`*`）。

### `pages/dashboard.tsx`

唯一的核心页面。包含全部应用状态并编排所有组件。

**状态**：
| 状态变量 | 类型 | 用途 |
|---|---|---|
| `market` | `"crypto" \| "forex"` | 当前选择的市场 |
| `symbol` | `string` | 主交易品种 |
| `corrSym` | `string` | 用于 SMT 的关联品种 |
| `smtOn` | `boolean` | 是否启用 SMT |
| `styleIdx` | `number` | 当前交易风格（Scalp/Intraday/Swing/All） |
| `sheet` | `{ tf, report } \| null` | 当前打开的情报面板 |
| `confluenceSheetOpen` | `boolean` | ConfluenceSheet 是否打开 |
| `chartOpen` | `boolean` | ChartView 是否打开 |
| `countdown` | `number` | 距离下次自动刷新的秒数 |
| `refreshing` | `boolean` | 是否正在手动刷新 |
| `wsConnected` | `boolean` | 实时 WebSocket 连接状态（来自 `useRealtimeStream`） |
| `liveData` | `Record<string, LiveTfData>` | 各周期实时价格与 K 线状态 |
| `liveCandles` | `Record<string, CandleData[]>` | 传给 ChartView 的实时 K 线数组 |

**Hooks —— 无条件调用**：
无论当前交易风格是什么，7 个周期的 hook 都会被调用（遵守 React hooks 规则）。每个 hook 通过 `enabled` 参数控制是否真正发请求，取决于该周期是否属于当前风格。这样既避免了条件调用 hook，又避免了不必要的请求。

```ts
const r1m  = useTfData(market, symbol, "1m",  corrParam, activeStyle.timeframes.includes("1m"));
const r5m  = useTfData(market, symbol, "5m",  corrParam, activeStyle.timeframes.includes("5m"));
// ... 其余 5 个周期同理
```

**`useTfData` 辅助函数**：
根据市场开关包装 `useAnalyzeCrypto` 或 `useAnalyzeForex`。传入 `staleTime: 60_000`，避免 TanStack Query 每分钟重复请求超过一次。

**级联计算**：
```ts
const cascade = useMemo(() => {
  // 锚点 = 已加载数据中权重最高的周期
  const anchorTf = sorted.find(tf => tfMap[tf].data) ?? sorted[0];
  const anchorBias = getBias(anchorReport);
  return { roles, anchorTf, anchorBias };
}, [全部 7 个周期报告数据的依赖, activeStyle]);
```

级联决定了：
- 哪个周期是"定方向者"（Bias Setter，权重最高且有数据）
- 哪些周期是"确认者"（Confirmation，中间层）
- 哪个周期是"入场触发者"（Entry Trigger，权重最低）

**实时 WebSocket 流**（`useRealtimeStream` hook）：
```ts
const { liveData, connected: wsConnected, candles: liveCandles } = useRealtimeStream({
  symbol,
  timeframes: activeStyle.timeframes,
  // 服务端在 K 线收盘后重建好 SMC 报告时，直接写入查询缓存
  onReportUpdate: (tf, report) => {
    queryClient.setQueryData(queryKey, report);
  },
  // 兜底：服务端重建尚未就绪时触发 REST 重新拉取
  onCandleClosed: (_sym, tf) => {
    queryClient.invalidateQueries({ queryKey });
  },
});
```

该 hook 连接 `GET /api/stream/:symbol`（SSE），维护：
- `liveData` —— 各周期的当前价格 + K 线状态（用于 LIVE 徽标）
- `candles` —— 各周期 K 线数组（传给 ChartView 做原地更新）
- `connected` —— WebSocket 状态（绿色脉冲圆点指示）

**实时价格徽标**（顶部栏）：
实时流连接成功时，价格旁边会出现一个绿色脉冲的 `Radio` 图标和 "LIVE" 徽标。价格通过 SSE `candle_update` 事件实时更新；连接时以翠绿色显示，断开时回退到 REST 来源的价格。

**自动刷新**：
一个 `setInterval` 每秒递减 `countdown`。减到 0 时调用 `queryClient.refetchQueries({ type: "active" })`，同时刷新所有已加载的周期报告。顶部栏的倒计时圆环是纯 SVG `strokeDashoffset` 动画。

**交易风格**：
```ts
const TRADING_STYLES = [
  { label: "Scalp",    timeframes: ["1m",  "5m",  "15m"] },
  { label: "Intraday", timeframes: ["15m", "1h",  "4h"]  },
  { label: "Swing",    timeframes: ["4h",  "1d",  "1w"]  },
  { label: "All",      timeframes: ["1m", "5m", "15m", "1h", "4h", "1d", "1w"] },
];
```

---

## 组件

### `ConfluenceCard.tsx`

**用途**：仪表盘顶部的多周期级联摘要。一眼看清所有活跃周期的方向一致性。

**Props**：
- `reports: Array<{ tf: string; report: SmcReport }>`
- `cascade: { roles, anchorTf, anchorBias }`
- `onOpenConfluence: () => void` —— 打开 ConfluenceSheet
- `onSelect: (tf) => void` —— 打开该周期的 IntelligenceSheet

**布局**：
```
多周期共振                                  [M15 出现突破]  情报面板 →
看跌目标
2 个顺势 · 1 个逆势 · 锚点 H4
自上而下级联 · H4 决定方向

[H4 → 看跌] → [H1 → 看跌] → [M15 → 看涨 ⚠]
```

**级联摘要逻辑**：
- 统计有多少周期与锚点偏好一致
- "逆势"数量 = 方向相反的周期数
- 构建横向流程，每个周期显示为一个带方向偏好的胶囊
- 逆势周期用黄色高亮并带警告标记

**交互**：
- 点击任意周期胶囊 → `onSelect(tf)` → 打开该周期的 IntelligenceSheet
- 点击"情报面板 →" → `onOpenConfluence()` → 打开 ConfluenceSheet

---

### `ConfluenceSheet.tsx`

**用途**：全屏浮层，并排展示所有活跃周期，用于自上而下分析。

**Props**：
- `reports: Array<{ tf, report }>`
- `cascade`
- `market`
- `onClose: () => void`

**布局**：横向滚动，每个周期一列。每列显示该周期完整的情报面板内容 —— 方向偏好、目标位、订单块、FVG、结构、流动性 —— 全部同时可见。

**适用场景**：波段交易者在决定方向前，需要在同一视图里查看所有周期是否一致。

---

### `IntelligenceSheet.tsx`

**用途**：单周期的主要深度分析浮层。点击 TfAgentCard 时以全屏面板形式打开。

**Props**：
- `report: SmcReport`
- `market: Market`
- `anchorTf: string`
- `anchorBias: string`
- `role: string`
- `onClose: () => void`

**区块**：

1. **顶部栏**：品种、周期标签、方向偏好徽标、角色徽标、叙事文本、时段状态徽标、关闭按钮

2. **叙事横幅**：在高亮横幅中显示完整市场叙事文本

3. **结构面板**：
   - 阶段徽标（吸筹 / 操纵 / 扩张 等）
   - 趋势、方向偏好、置信度 %
   - 证据要点
   - 最近 5 次 BOS/CHoCH 突破表格（类型、方向、价格）

4. **目标位面板**：
   - 排名前 3 的目标，含评分、方向、价格、类型标签
   - 证据以小标签形式展示
   - 置信度进度条

5. **订单块面板**：
   - 所有有效且未被消耗的订单块
   - 类型（看涨/看跌）、近端、远端、置信度 %、强度
   - 置信因子小标签
   - 破坏块和 FVG 徽标

6. **流动性面板**：
   - BSL / SSL 的价格与 `probabilityOfSweep %`
   - 全部流动性池列表：类型、价格、触碰次数、时段、是否已扫

7. **FVG 面板**：
   - 所有未回补的 FVG：类型、顶部、底部、回补比例条
   - 如适用则显示反向徽标

8. **日线偏好面板**：
   - 偏好方向、强度 %、连续天数
   - 证据要点

9. **AI 分析师区**：
   - `AgentPipeline` —— 触发并查看 4 智能体顺序分析
   - `AgentChat` —— 与 AI 分析师自由问答

**样式**：与仪表盘使用同一套配色：
- 看涨 = `hsl(var(--bullish))` —— 青绿色
- 看跌 = `text-destructive` —— 红色
- 主色 = 系统主色（偏青色）

---

### `TfAgentCard`（内联在 `dashboard.tsx` 中）

**用途**：单个周期的摘要卡片，显示在智能体网格中。

**Props**：
- `tf`、`report`、`market`、`isLoading`、`error`
- `role`、`anchorTf`、`anchorBias`、`isAnchor`
- `onOpen: () => void`

**内容**：
- 第 1 行：周期标签 + 角色徽标 + 方向偏好徽标
- 第 2 行：对齐徽标（"与 H4 一致 · 看跌" 或 "⚠ 逆势"）
- 第 3 行："下一流动性目标" + 价格
- 第 4 行：置信度 % + 置信度条 + SMT 指示
- 第 5 行：备选目标价
- 底部："点击查看情报面板 →"

**加载态**：带 `animate-pulse` 的骨架占位
**错误态**：红色警告框，显示结合上下文的错误信息

---

### `ChartView.tsx`

**用途**：全屏交互式图表浮层。显示 K 线数据，并在图表上方的 `<canvas>` 元素中绘制所有 SMC 叠加层。

**Props**：
- `reports: Array<{ tf, report }>`
- `market`
- `initialTf?: string`
- `onClose: () => void`
- `liveCandles?: Record<string, CandleData[]>` —— 来自实时流的各周期实时 K 线

**实时 K 线更新**（`useEffect` 依赖 `[liveCandles, activeTf, activeReport]`）：
当当前周期的实时 K 线到达时，图表序列原地更新：
1. 优先对最新一根 K 线调用 `series.update()`（原地更新，快）
2. 若出现新 K 线则回退到 `series.setData()`（追加 + 排序）
这样图表无需整体重绘即可显示实时价格变化 —— 只有最后一根 K 线的 OHLCV 在变。

**内部状态**：
- `activeTf: string` —— 当前显示的周期

**Refs**：
- `containerRef` —— Lightweight Charts 挂载的 div
- `canvasRef` —— 绘制 OB/FVG/时段框的叠加画布
- `chartRef` —— `IChartApi` 实例
- `seriesRef` —— `ISeriesApi<'Candlestick'>` 实例
- `reportRef` —— 始终指向最新报告（避免画布回调中的过期闭包）

**图表初始化**（`useEffect` 依赖 `[activeReport, market, redraw]`）：
1. 创建深色主题图表（`#0d0d0d` 背景）
2. `chart.addSeries(CandlestickSeries, {...})` —— v5 API
3. `series.setData(按时间排序的 K 线)`
4. 添加 BSL/SSL 价格线（虚线、带标签、带触碰次数）
5. 添加 EQ 价格线（点线）
6. 构建标记数组：摆动点 HH/HL/LH/LL（圆形）+ BOS/CHoCH（箭头）+ SMT（紫色箭头）
7. `createSeriesMarkers(series, allMarkers)` —— v5 API
8. 订阅 `timeScale().subscribeVisibleTimeRangeChange` → `redraw()`
9. `ResizeObserver` → 容器尺寸变化时重设图表与画布大小
10. 返回清理函数：`ro.disconnect()`、`chart.remove()`

**画布叠加层**（`drawOverlay()`）：
每次图表滚动/缩放/尺寸变化后执行。使用 `ctx.save()` / `ctx.scale(dpr, dpr)` 保证 DPR 渲染正确。

绘制顺序（画家算法，由后到前）：
1. **交易时段背景** —— 彩色色带：亚洲（蓝）、伦敦（橙）、纽约上午（绿）、纽约下午（紫）
2. **FVG 矩形** —— 从 FVG 所在 K 线延伸到右边缘；虚线边框
3. **OB 矩形** —— 从 OB 所在 K 线延伸到右边缘；实线边框 + KZO 近端虚线 + 标签
4. **BOS/CHoCH 虚线** —— 在突破价格处绘制水平虚线 + "CHoCH" 文字标签

所有图形都用 `timeToCoordinate()` 和 `priceToCoordinate()` 做像素映射。若时间/价格超出可见范围则返回 `null`，通过空值判断跳过不可见图形。

**周期选择器**：每个已加载周期对应一个胶囊按钮。切换周期时，`useEffect` 依赖 `activeReport` 变化，销毁并重建图表。

**图例栏**：显示 看涨 OB / 看跌 OB / FVG 的色块，以及 BSL / SSL / BOS / CHoCH / SMT / EQ 的文字标签。

---

### `AgentPipeline.tsx`

**用途**：触发并流式展示 4 智能体顺序分析流水线。

**状态**：
- `results: Record<string, string>` —— 各智能体累计文本
- `status: "idle" | "running" | "done" | "error"`
- `activeAgent: string | null`

**触发**：一个"运行分析"按钮。点击后以 `EventSource` 风格的 fetch 流请求 `POST /api/agents/pipeline`。

**SSE 解析**：
使用 `ReadableStream` + `TextDecoder` 读取原始 SSE 流。逐条解析 `data: {...}`：
- `type: "start"` → 设置 `activeAgent`，清空该智能体的累计文本
- `type: "delta"` → 把 `content` 追加到该智能体的结果文本
- `type: "done"` → 标记该智能体完成
- `type: "pipeline_done"` → 设置 `status: "done"`，清空 `activeAgent`

**渲染**：四个带标题的面板 —— "结构智能体"、"流动性智能体"、"FVG 智能体"、"共振智能体"。当前活跃面板带脉冲指示。文本通过累计状态逐 token 出现。

---

### `AgentChat.tsx`

**用途**：与 AI 分析师自由问答，范围限定在当前周期的报告内。

**状态**：
- `messages: Array<{ role, content }>` —— 对话历史
- `inputValue: string` —— 当前输入框内容
- `streaming: boolean` —— 是否有回复正在生成

**流程**：
1. 用户输入问题并提交
2. 把用户消息加入 `messages`
3. 以 fetch 流请求 `POST /api/agents/ask`，携带问题 + 报告 + 最近 8 条消息
4. 读取 SSE 增量 → 实时追加到当前助手消息
5. 收到 `done: true` → 结束该消息，设置 `streaming: false`

**交互细节**：
- 每个新 token 到达时自动滚动到底部
- 流式输出期间输入框禁用
- 流式输出时显示脉冲光标 `█`

---

## 数据流

```
Dashboard 挂载
    ↓
useTfData() × 7 → useAnalyzeCrypto() / useAnalyzeForex()
    ↓
GET /api/analysis/crypto?symbol=BTCUSDT&timeframe=4h → SmcReport JSON
    ↓
TanStack Query 存入缓存（staleTime: 60s）
    ↓
React 用报告数据渲染 TfAgentCard 组件
    ↓
用户点击卡片 → setSheet({ tf, report }) → 挂载 IntelligenceSheet
    ↓
用户点击 "SMT" → 运行 AgentPipeline → POST /api/agents/pipeline（SSE）
    ↓
用户提问 → 运行 AgentChat → POST /api/agents/ask（SSE）
    ↓
用户点击 CHART → setChartOpen(true) → 挂载 ChartView
    ↓
ChartView 创建 Lightweight Charts 实例 + 画布叠加层
    ↓
用户切换周期胶囊 → setActiveTf → 用新报告重建图表
```

---

## 路由

`App.tsx` 使用 Wouter 做客户端路由，共四条：
- `/` → `<Dashboard />`
- `/analytics` → `<Analytics />`
- `/broker` → `<Broker />`
- `*` → `<NotFound />`

券商页和分析页通过仪表盘顶部栏按钮进入，样式与 CHART 按钮一致（border、bg-muted、hover:text-primary 模式）。

---

### `pages/Broker.tsx`

位于 `/broker` 的券商管理仪表盘。每 15 秒轮询 `/api/broker/status`、`/api/account` 和 `/api/ledger`。

**区块：**

1. **连接状态卡片**：券商名称、已连接徽标（绿）、PAPER 徽标（蓝）、LIVE/REVIEW 模式徽标 —— 视觉上最突出的元素，LIVE 模式带脉冲 `Radio` 图标，与仪表盘的实时价格指示风格一致。

2. **模式切换**：用 shadcn `Switch` 切换 REVIEW/LIVE。切到 LIVE 会弹出 `AlertDialog`，用户必须在 `Input` 中输入 "LIVE" 后确认按钮才可用 —— 对应后端的 `{ confirm: "LIVE" }` 要求。切回 REVIEW 无需对话框（紧急刹车行为）。

3. **账户总览**：4 个 `Card` 组件，分别显示总资产、现金（翠绿）、购买力（蓝）、持仓市值。通过 `fmtDollar()` 格式化为货币。

4. **挂单表格**：沿用 `TradeLedgerDashboard` 相同的 `Table`/`TableHeader`/`TableRow` 模式。列：订单 ID（截断）、品种、方向（绿色 BUY / 红色 SELL 徽标）、数量、价格、状态（配色：FILLED 绿、PENDING 琥珀、REJECTED 红、CANCELLED 灰）、创建时间。

5. **执行日志**：来自 `/api/ledger` 的最近记录，过滤出 REVIEW/LIVE 模式。LIVE 记录带 `Radio` 图标徽标以区别于 REVIEW 预演。结果列显示 WIN/LOSS/PENDING 徽标。

6. **未连接状态**：`is_ready: false` 时，居中显示一个 `Card` 和 `AlertTriangle` 图标，说明需要在服务端设置 `ALPACA_API_KEY_ID` 和 `ALPACA_API_SECRET_KEY`，并附一个"返回仪表盘"按钮。

### `pages/Analytics.tsx`

位于 `/analytics` 的交易台账与绩效分析页。使用 shadcn `Tabs` 的三标签布局：

- **台账标签**：`TradeLedgerDashboard` 组件 —— 可筛选的信号表格，带 资产/形态/品种/模式 选择器，指标卡片（胜率、夏普、盈亏比、交易数），点击行打开 `SignalDetailSheet`
- **矩阵标签**：`PerformanceMatrixHeatmap` —— 按夏普比率排列的形态排行，带彩色条
- **生成标签**：信号生成器 UI —— 市场开关、品种/周期选择器、生成按钮。展示生成的信号，含 入场/止损/止盈 价格、盈亏比、置信度条

---

## API 通讯

与后端的所有通讯都经过 `lib/api-client-react` 中的封装：

```ts
// TanStack Query hook（生成文件，手工维护）
const { data, isLoading, error } = useAnalyzeCrypto({
  symbol: "BTCUSDT",
  timeframe: "4h",
  correlatedSymbol: "ETHUSDT",
});
```

AI 端点使用原生 `fetch()` + `ReadableStream` 处理 SSE，因为 TanStack Query 不支持流式。

实时流通过 `lib/realtime.ts` 使用同样的 SSE 模式：
```ts
// Hook 封装 fetch() + ReadableStream 的 SSE 解析
import { useRealtimeStream } from "@/lib/realtime";
const { liveData, connected, candles } = useRealtimeStream({ symbol, timeframes, ... });
```

### 前端文件布局（含实时相关新增）

```
artifacts/liquidity-hunter/src/
├── lib/
│   ├── api.ts              # REST + AI SSE 辅助函数（原有）
│   ├── realtime.ts          # useRealtimeStream hook（新增）
│   ├── format.ts
│   └── utils.ts
├── pages/
│   └── dashboard.tsx        # +useRealtimeStream、+实时价格徽标、+liveCandles 属性
└── components/
    └── ChartView.tsx         # +liveCandles 属性、+用于原地更新的 useEffect
```

---

## 类型安全

`lib/api-client-react/src/generated/api.schemas.ts` 中的前端类型是**手工维护**的（并非构建时由 OpenAPI 规范自动生成）。这是深思熟虑的选择，避免 monorepo 中的代码生成复杂度。所有新增后端字段都以 `optional` 加入，以保持向后兼容。

前端的 `SmcReport` 接口与后端 `artifacts/api-server/src/lib/smc/types.ts` 中的 `SmcReport` 一一对应。后端类型新增的任何字段都必须手动以可选字段形式加到前端类型中。
