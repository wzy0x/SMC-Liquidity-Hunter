# 技术报告 — SMC Pulse Predict（Liquidity Hunter）

## 摘要

SMC Pulse Predict 是一个全栈金融情报平台，将 Inner Circle Trader（ICT）方法论应用于实时加密货币与外汇市场。它把确定性的算法引擎（实时分类机构价格行为概念）与大模型驱动的分析师（把数据综合为自然语言的机构视角叙事）结合起来。最终得到的工具能在数秒内完成一名训练有素的 SMC 交易者需要手工完成的多周期分析。

平台通过 8 个专业化模块处理 OHLCV 行情数据 —— 结构、流动性、订单块、公允价值缺口、PD 阵列、日线偏好、SMT 背离以及目标位评分 —— 并通过高信息密度的 React 仪表盘、带 SMC 叠加层的可视化图表层以及流式 AI 分析师呈现结果。

---

## 项目目标

1. **自动化 SMC 分析** —— 省去交易者通常在多张图表上手工分类结构、标注 OB/FVG、识别流动性所花的 30–60 分钟
2. **多周期级联** —— 在单一视图里呈现周期之间的自上而下关系（高周期定方向，低周期给入场）
3. **机构视角叙事** —— 为当前市场环境生成简洁、机器可读的叙事，用于界面展示和 AI 智能体锚定
4. **AI 解读层** —— 内置能使用 ICT/SMC 词汇回答当前市场形态问题的专业 AI 分析师
5. **视觉确认** —— 渲染 TradingView 品质的图表并叠加所有检测到的概念，让交易者可以目视验证算法解读

---

## 系统总览

```
┌─────────────────────────────────────────────────────────────────┐
│  React SPA（liquidity-hunter）                                   │
│  Dashboard → Intelligence Sheets → Chart View → AI Chat         │
└────────────────────┬────────────────────────────────────────────┘
                     │ REST / SSE
┌────────────────────▼────────────────────────────────────────────┐
│  Express 5 API 服务（api-server）                                │
│  ┌────────────────┐  ┌─────────────────┐  ┌──────────────────┐  │
│  │ 分析路由        │  │  智能体路由      │  │  60s TTL 缓存    │  │
│  │ GET /analysis  │  │ POST /agents    │  │  Map<key,entry>  │  │
│  └───────┬────────┘  └────────┬────────┘  └──────────────────┘  │
│          │                   │                                   │
│  ┌───────▼────────┐   ┌──────▼─────────┐                        │
│  │  SMC 引擎      │   │  Fireworks AI  │                        │
│  │  （8 个模块）   │   │ DeepSeek V4 Pro│                        │
│  └───────┬────────┘   └────────────────┘                        │
└──────────┼──────────────────────────────────────────────────────┘
           │
    ┌──────┴──────┐
    │   行情数据   │
    │  Binance API │  （加密货币）
    │  Yahoo Finance│ （外汇）
    └─────────────┘
```

---

## 前端架构

### 技术选型

**React 18** —— 看中其并发特性和庞大的生态。应用不做服务端渲染（SSR）—— 所有数据请求都在客户端完成，简化了部署。

**TanStack Query** 管理服务端状态。对本应用的关键好处：
- 内置去重：3 个组件请求同一周期报告时，只发 1 次 HTTP 请求
- `staleTime: 60_000` 与服务端 60 秒缓存 TTL 完全对齐
- 禁用窗口聚焦时的后台重新请求，避免不必要的 API 调用

**Vite** 提供 < 100ms 的 HMR，迭代这种高密度 UI 时开发体验很快。

**Tailwind CSS** + **shadcn/ui**：shadcn 提供可访问的基础组件（Sheet、Dialog、Select），Tailwind 负责所有布局与样式。深色主题通过 CSS 变量实现 —— `hsl(var(--bullish))` 表示绿色，`text-destructive` 表示红色。

**Lightweight Charts v5**：相比完整版 TradingView 图表，它采用 MIT 许可、体积小（gzip 后 < 100KB），且无需 API key 就能嵌入任意 React 应用。v5 升级把序列创建 API 从 `chart.addCandlestickSeries()` 改成了 `chart.addSeries(CandlestickSeries, options)`。

### 状态架构

```
Dashboard（页面级控制器）
├── 服务端状态：TanStack Query（7 个周期报告、品种列表）
├── UI 状态：useState（市场、品种、风格、打开的面板）
└── 派生状态：useMemo（级联角色、共振报告）
    ├── ConfluenceCard（纯展示）
    ├── TfAgentCard × N（展示 + 点击处理）
    ├── IntelligenceSheet（浮层，持有智能体状态）
    │   ├── AgentPipeline（持有 SSE 流状态）
    │   └── AgentChat（持有消息历史状态）
    └── ChartView（浮层，持有图表生命周期）
```

属性透传不超过 2 层。需要数据的组件直接从仪表盘接收；需要触发动作的组件接收回调。

---

## 后端架构

### Express 5

选择 Express 5（当时为候选发布版）是因为它原生支持路由处理器中的 async/await —— 异步处理器中抛出的错误会自动转发给错误处理器，免去了 Express 4 中 `try/catch` + `next(err)` 的样板代码。

### 无状态设计

服务不保存任何持久状态。每次分析请求都基于实时行情数据重新计算（或由进程内 TTL 缓存提供）。这意味着：
- 水平扩展无需共享状态
- 无需管理数据库迁移
- 冷启动瞬时完成

`lib/db` 包包含 Drizzle ORM 配置，但尚未接入任何路由 —— 它是为未来功能（交易日志、提醒历史、用户设置）预留的脚手架。

---

## AI 架构

### 模型选择

选择 **Fireworks AI** 作为大模型推理提供商的原因：
- OpenAI 兼容 API —— 无需自定义 SDK
- 首 token 延迟低于一秒（典型 < 500ms）
- DeepSeek V4 Pro 通过 Fireworks AI 提供较强的推理质量与快速 token 流
- 免费层对开发足够宽松的速率限制

**DeepSeek V4 Pro** 在 SMC 分析师任务上表现良好的原因：
- 128K 上下文窗口足以容纳完整系统提示词 + 对话历史
- 训练数据赋予其较强的金融推理能力
- 指令遵循足够可靠，能为每个智能体稳定输出 2–4 句结构化文本
- 支持工具调用（function calling），使 MCP 智能体能按需调用分析工具

### 提示词设计

系统提示词是结构化的文本简报，而非自由散文。这是刻意的设计选择：结构化提示词让输出更一致，因为它把模型的回答锚定到具体数值上，而不是任其猜测。

提示词包含模型可能需要的每一个量化数值：
- OB、FVG、BSL、SSL 的精确价格
- 置信度百分比
- 时段名称
- 带评分的目标位排名

这让模型被完全锚定 —— 它无法编造价位，因为它可能提到的每个价位都字面出现在上下文里。

### 流式架构

```
浏览器                 服务端               Fireworks AI
   │                     │                     │
   │ POST /agents/ask    │                     │
   │────────────────────►│                     │
   │                     │ POST chat/completions│
   │                     │────────────────────►│
   │                     │ SSE token 流         │
   │                     │◄────────────────────│
   │  data: {content:""} │                     │
   │◄────────────────────│                     │
   │  data: {content:""} │                     │
   │◄────────────────────│                     │
   │  data: {done: true} │                     │
   │◄────────────────────│                     │
```

服务端充当流式代理 —— 接收 Fireworks 的 SSE 并重新发给浏览器。这样既不会把 `FIREWORKS_API_KEY` 暴露给客户端，又便于服务端记录日志和处理错误。

---

## 交易引擎

### 设计理念

SMC 引擎是**确定性、算法化**的 —— 没有机器学习，也没有用历史数据训练的统计模型。每个检测到的概念都遵循 ICT 方法论的规则：
- 摆动点由价格相对相邻 K 线的位置定义（而非 K 线颜色）
- OB 是位移之前最后一根反向 K 线
- FVG 是三 K 线失衡形态
- 流动性位于摆动高低点及等价位

选择这种方案的原因：
1. **可解释性**：每个输出都能追溯到具体的价格行为规则
2. **无需训练数据**：引擎在任意品种、任意周期上立即可用
3. **一致性**：相同的 K 线序列永远产出相同结果
4. **与方法论一致**：ICT 分析基于规则，而非统计

---

## 行情数据管线

### 加密货币 —— Binance REST API

```
fetchBinanceCandles("BTCUSDT", "4h")
    ↓
GET https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=4h&limit=300
    ↓
响应：[[openTime, open, high, low, close, volume, ...], ...]
    ↓
映射为 Candle[]：{ time: openTime/1000, open, high, low, close, volume }
    ↓
返回 300 个 Candle 对象
```

Binance 提供准确、毫秒级精度的 OHLCV 数据，行情数据无需鉴权。公共 REST 端点有限流，但 60 秒 TTL 缓存能有效避免触发限流 —— 每个唯一的品种/周期组合每 60 秒最多拉取一次。

### 外汇 —— Yahoo Finance REST API

```
fetchYahooCandles("EURUSD=X", "1h")
    ↓
GET https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X?interval=60m&range=60d
    ↓
响应：{ chart: { result: [{ timestamp: [], indicators: { quote: [{ open, high, low, close, volume }] } }] } }
    ↓
把并行数组按索引打包为 Candle[]，过滤 null
    ↓
返回 Candle 对象
```

Yahoo Finance 是非官方 API，不保证稳定性。`range` 参数按时周期设置以确保返回足够多的柱（例如小时线用 `range=60d` 以获得约 360 根）。

---

## 分析流水线

### 数据流

```
buildReport(candles, symbol, market, timeframe, options)
          │
          ├─ analyzeStructure(candles, tf)
          │    ├─ calcATR(candles, period)
          │    ├─ findPivots(candles, atr, lookback)
          │    ├─ classifyPivots() → HH/HL/LH/LL[]
          │    ├─ findBreaks() → BOS/CHoCH[]
          │    ├─ detectPhase(breaks, bias)
          │    └─ 返回 StructureResult
          │
          ├─ analyzeFVG(candles, market)
          │    ├─ 扫描三 K 线窗口
          │    ├─ 跟踪回补比例
          │    ├─ 检测反向
          │    └─ 返回 FairValueGap[]
          │
          ├─ analyzeLiquidity(candles, tf, market)
          │    ├─ findPivots()（共享逻辑）
          │    ├─ 为每个池评分
          │    ├─ 每个池的 probabilityOfSweep
          │    └─ 返回 LiquidityResult
          │
          ├─ analyzeOrderBlocks(candles, fvg)
          │    ├─ 检测位移行情
          │    ├─ 找最后一根反向 K 线
          │    ├─ 检查 FVG 共振
          │    ├─ 计算置信度
          │    ├─ 检查消耗
          │    └─ 返回 OrderBlock[]
          │
          ├─ analyzePdArray(candles, tf)
          │    ├─ 找交易区间
          │    ├─ 计算均衡位
          │    └─ 返回 PdArrayResult
          │
          ├─ analyzeDailyBias(dailyCandles)
          │    ├─ 基于结构的偏好（首选）
          │    ├─ SMA 兜底（弱信号）
          │    └─ 返回 DailyBiasResult
          │
          ├─ analyzeSMT(primaryCandles, corrCandles, ...)
          │    ├─ 按时间戳对齐
          │    ├─ 找背离摆动点
          │    ├─ 幅度 + 时间置信度
          │    └─ 返回 SmtDivergence
          │
          ├─ 高周期偏好 → 调整 OB 置信度
          │    （在偏好与 OB 都已知的此处应用）
          │
          ├─ confluenceBoost() 作用于每个目标
          │    └─ 评分并排序后的 DrawTarget[]
          │
          ├─ deriveSessionState() → string
          ├─ candles.slice(-100) → 图表数据
          ├─ buildMarketNarrative() → string
          └─ 返回 SmcReport
```

---

## 置信度评分

### 结构置信度

```
confidence = alignedBreaks / max(1, totalBreaks)
  其中 alignedBreaks = 方向与主导偏好一致的突破
  限制在 [0.25, 0.92]
```

4 次看跌 BOS 和 1 次看涨 CHoCH 的结构 → `4/5 = 0.80` 看跌置信度。

### 订单块置信度

初始值 0.50，应用以下因子：
- 位移幅度 > 2× ATR：`+0.20`
- 0.5% 范围内有 FVG 共振：`+0.15`
- 成交量放大（加密货币，1.5× 均值）：`+0.10`
- 破坏块：`-0.10`
- 高周期偏好一致：`+0.12`（在 `report.ts` 中应用）
- 逆势 OB：`-0.15`（在 `report.ts` 中应用）

限制在 [0.05, 0.97]。

### 流动性池扫荡概率

```
base = exp(-distance_pct × 8)    （按距离百分比的指数衰减）
+ session_boost × 0.10           （伦敦/纽约重叠时段加成最大）
+ recency_boost × 0.08           （最近 20 根内形成加成最大）
+ touches × 0.05                 （上限 0.20）
+ htf_bias_boost × 0.15          （池类型与高周期偏好一致时）
限制在 [0.05, 0.95]
```

### 目标位评分

```
baseScore = liquidityPool.score × proximity × biasScore
finalScore = baseScore × confluenceMultiplier
  其中 confluenceMultiplier = 1.0
    + (0.35 × nearOB.confidence)  若 0.5% 内存在 OB
    + 0.20  若价格位于未回补 FVG 内
    + 0.10  若处于与偏好一致的 PD 区域
    + 0.08  若检测到 SMT 背离
```

---

## 多周期级联

级联系统识别三个活跃周期之间如何相互关联。以日内模式（M15 / H1 / H4）为例：

```
按周期权重排序：H4 > H1 > M15
锚点 = 已加载报告中权重最高的周期

角色：
  H4  → 定方向者（BIAS SETTER，设定宏观方向）
  H1  → 确认者（CONFIRMATION，必须与 H4 一致才算有效）
  M15 → 入场触发者（ENTRY TRIGGER，最低周期 —— 在共振后寻找入场）

对齐检查：
  对每个非锚点周期：
    getBias(report) === anchorBias → "顺势"
    getBias(report) !== anchorBias → "逆势 —— 谨慎"
```

级联卡片把这一逻辑显示为带方向箭头的可视化流程图。逆势的低周期会以黄色警告标出 —— 交易者应等待低周期转向后再入场。

---

## 缓存

### 进程内 TTL 缓存（`routes/analysis.ts`）

```ts
const cache = new Map<string, { data: unknown; expiresAt: number }>();
const CACHE_TTL_MS = 60_000; // 60 秒

// Key: "crypto|BTCUSDT|4h|ETHUSDT"
// 淘汰策略：达到 500 条时 FIFO（防止内存无限增长）
```

选择 60 秒 TTL 是为了匹配仪表盘的自动刷新间隔。这意味着：
- 每个自动刷新周期都能拿到新鲜数据
- 60 秒窗口内不浪费 API 调用
- 对 Binance/Yahoo 的限流压力最小

缓存跨请求保留，但服务重启后会重置。没有分布式缓存 —— 这对当前单进程架构是刻意为之。

---

## REST API

### 端点汇总

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/symbols` | 支持的品种列表 |
| GET | `/api/analysis/crypto` | 加密货币完整 SMC 报告 |
| GET | `/api/analysis/forex` | 外汇完整 SMC 报告 |
| POST | `/api/agents/ask` | 流式问答（SSE） |
| POST | `/api/agents/pipeline` | 流式 4 智能体流水线（SSE） |

### 响应结构（SmcReport）

`SmcReport` 是整个系统的核心数据契约。每个界面组件和 AI 智能体都读取同一个结构：

```ts
interface SmcReport {
  symbol: string;
  market: "crypto" | "forex";
  timeframe: string;
  currentPrice: number;
  generatedAt: number;           // Unix 时间戳
  candles: Candle[];             // 最近 100 根用于图表
  structure: StructureResult;    // 摆动点、突破、阶段、偏好、置信度
  liquidity: LiquidityResult;    // 带扫荡概率的 BSL/SSL 池
  orderBlocks: OrderBlock[];     // 带置信度的活跃 OB
  fvg: FairValueGap[];           // 未回补缺口
  pdArray: PdArrayResult;        // 溢价/折价/均衡区域
  dailyBias: DailyBiasResult;    // 带证据的高周期 1D 偏好
  smt: SmtDivergence;            // 相关品种背离
  draw: DrawTarget[];            // 排序后的价格目标
  narrative: string;             // 自动生成的市场叙事
  sessionState: string;          // ICT 时段分类
}
```

---

## 校验

服务端对查询参数做最基本的运行时校验（symbol 必填，timeframe 默认 "4h"）。`lib/api-zod` 包含由 OpenAPI 规范生成的 Zod 模式 —— 可在中间件中使用，但目前尚未接入请求处理链路。`lib/api-spec/openapi.yaml` 中的 OpenAPI 规范是权威的 API 契约。

---

## 日志

Pino 提供结构化 JSON 日志。每个 HTTP 请求记录：
- 请求：方法、URL、请求 ID
- 响应：状态码、耗时（毫秒）

SMC 引擎错误和 AI 智能体失败以 `ERROR` 级别记录，附带错误对象与相关上下文（品种、智能体名称）。

---

## 当前局限

| 局限 | 影响 | 可能的修复 |
|---|---|---|
| Yahoo Finance 非官方 API | 高负载时外汇可能失败 | ✅ 已修复：增强的 Yahoo 轮询（15s）+ 可选的 Finnhub WebSocket。无 API key 时自动启用兜底 |
| 进程内缓存无法共享 | 多实例各自拥有独立缓存 | 接入 Redis |
| 单个 CHoCH 未确认 | 没有跟随 BOS 的 CHoCH 可能过早 | 要求出现确认性 BOS 后才把 CHoCH 判为反转 |
| 不支持多根 K 线 OB | ICT 有时使用 2–3 根 K 线的 OB 区域 | 扩展 OB 检测以合并连续合格 K 线 |
| ~~没有 WebSocket 实时流~~ | ~~价格更新靠拉取（60 秒轮询）~~ | ✅ 已修复：加密货币用 Binance US WebSocket（多品种、自动回补、地域回退）。外汇用 Finnhub WS / Yahoo 轮询。K 线收盘重建报告并通过 SSE 推送到浏览器 |
| 无持久化 | 没有交易日志、提醒历史或用户偏好 | 接入 Drizzle ORM + PostgreSQL |
| Yahoo 外汇缺口 | 周末与节假日缺口会产生虚假摆动点 | 分析前按交易时段过滤 K 线时间戳 |

---

## 安全

- 无用户鉴权（公开、只读的分析工具）
- `FIREWORKS_API_KEY` 作为服务端环境密钥保存 —— 绝不暴露给浏览器
- CORS 开放（允许所有来源）—— 对不含用户数据的公开分析工具可接受
- 没有任何用户输入进入 SMC 引擎 —— 所有输入都是经过校验的品种字符串和周期字符串
- AI 接口请求体有类型定义与校验 —— 格式错误的 JSON 返回 400

---

## 部署

平台设计用于部署在 Replit，由其负责：
- TLS 终结与 HTTPS
- 域名路由
- 进程管理（pnpm workspace 工作流）
- 密钥注入

自托管时：将 API 服务与前端作为两个独立进程运行。用反向代理（nginx/Caddy）把 `/api/*` 路由到 API 服务，其余全部路由到 Vite 构建出的静态文件。

---

## 测试策略

当前代码库（编写本文时）还没有自动化测试套件。推荐未来采用的测试方法：

**SMC 引擎**（最高优先级）：
- 为每个分析模块编写基于已知 K 线夹具的单元测试
- 用属性测试验证不变量（如"OB 的近端必须位于近端与远端之间"）
- 为两个关键 bug 修复（摆动点颜色过滤、看涨 OB 近端）编写回归测试

**API 路由**：
- 针对模拟 Binance/Yahoo 响应的集成测试
- 缓存命中/未命中验证
- 上游失败时的错误处理

**前端**：
- 针对 IntelligenceSheet、ConfluenceCard、ChartView 的组件测试（React Testing Library）
- 完整仪表盘流程的端到端测试（Playwright）

---

## 经验总结

1. **按 K 线颜色过滤摆动点在 ICT 中是错误的**：最初的实现把阴线形成的摆动高点拒之门外，抑制了大量有效摆动点。ICT 摆动点只取决于价格几何关系 —— 与 K 线颜色无关。

2. **OB 近端边界很关键**：展示给交易者的 KZO 线就是近端水平。对于看涨 OB（本身是一根阴线），近端是 K 线的 `open`（实体顶部）—— 而不是 `close`。搞错就会把错误的入场区显示给交易者。

3. **Lightweight Charts v5 是破坏性变更**：整个序列创建 API 从 `chart.addCandlestickSeries()` 改为 `chart.addSeries(CandlestickSeries, options)`。标记也从 `series.setMarkers()` 改为 `createSeriesMarkers(series, markers)`。

4. **在图表上叠加画布**：把一个 `<canvas>` 绝对定位在 Lightweight Charts 容器上方、设置 `pointer-events: none`，是渲染库本身不原生支持的任意图形（OB 矩形、时段色带）的最干净方式。每次 `subscribeVisibleTimeRangeChange` 事件都必须重绘画布。

5. **Yahoo Finance 的 null 值**：Yahoo API 会在休市时段返回 `null` 的 OHLCV 数组元素。不过滤这些值会导致 SMC 引擎崩溃（ATR 除零、比较中出现 null 价格）。务必过滤掉 null K 线。

6. **用数字锚定 AI**：把精确价位注入系统提示词，远比让模型"使用上下文中的 SMC 概念"更有效。给定具体、准确的数字时，模型才能产出具体、准确的分析。
