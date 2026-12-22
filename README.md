# SMC Pulse Predict — 流动性猎手（Liquidity Hunter）

> **面向加密货币与外汇交易者的实时 ICT/SMC 市场情报系统。**
> 一个全栈 Web 应用，用算法自动识别机构订单流概念 —— 订单块（Order Block）、公允价值缺口（FVG）、BOS/CHoCH、流动性池以及 SMT 背离 —— 并通过多周期仪表盘与内置 AI 分析师呈现出来。

---

## 愿景

大多数散户交易者亏钱，是因为他们看图表的方式是错的。机构并不是在支撑位买入、在阻力位卖出 —— 它们猎杀流动性、制造失衡，然后把价格推向均衡区。SMC Pulse Predict 把 ICT（Inner Circle Trader，内圈交易者）方法论转化为一台实时、自动化的分析引擎：它处理 OHLCV 数据，在数秒内、同时覆盖所有周期，给出与受过训练的 SMC 分析师手工分析相同的解读。

---

## 核心特性

| 功能 | 说明 |
|---|---|
| **多周期仪表盘** | 剥头皮 / 日内 / 波段 / 全部 模式，跨 7 个周期级联计算方向偏好 |
| **ICT 结构引擎** | ATR 归一化摆动点检测 → BOS / CHoCH 分类 → 阶段推断（吸筹 → 操纵 → 扩张） |
| **流动性猎手** | BSL / SSL / 等高点 / 等低点流动性池检测，结合交易时段加权评分与扫荡概率 |
| **订单块检测** | 看涨与看跌订单块，含破坏块（Breaker Block）分类、FVG 共振以及机构置信度评分 |
| **公允价值缺口引擎** | FVG 检测，含回补比例跟踪与反向 FVG（Inversion FVG）识别 |
| **PD 阵列** | 基于交易区间（Dealing Range）计算 溢价 / 折价 / 均衡 区域 |
| **日线偏好** | 高周期 1D 结构主导的方向偏好（强度 0.55–0.88），用于约束低周期订单块的置信度 |
| **SMT 背离** | 相关品种背离检测（BTC/ETH、EUR/GBP），含幅度与时间接近度评分 |
| **流动性目标（Draw on Liquidity）** | 共振加权的目标评分，把 BSL/SSL/OB/FVG 排序为下一价格目标 |
| **可视化图表层** | TradingView Lightweight Charts (v5)，含交易时段背景、OB/FVG 矩形、BOS/CHoCH 标记、KZO 线 |
| **AI 智能体系统** | Fireworks AI（DeepSeek V4 Pro）—— 流式问答 + 4 智能体顺序分析流水线 + MCP 工具调用智能体（11 个自主工具） |
| **MCP 三级能力** | 端口 3002 上的 FastMCP v4.3.2 服务 —— 11 个 SMC 工具、2 个资源、1 个提示词，供外部 AI 智能体访问 |
| **券商执行** | 券商无关的交易执行，支持 REVIEW/LIVE 模式切换、Alpaca 模拟盘 API 适配器、基于文件的模拟券商 |
| **券商仪表盘** | `/broker` 页面 —— 账户总览、挂单表格、需手动输入 LIVE 确认的模式切换、执行日志 |
| **市场叙事** | 每份报告自动生成一段机构视角的叙事文本 |
| **交易时段状态** | 实时 ICT 时段推断：亚洲区间 / 伦敦扩张 / 纽约开盘 / 午后派发 |
| **实时价格流** | Binance US WebSocket（加密货币）+ Finnhub WS / Yahoo 轮询（外汇），通过 SSE 推送到浏览器 |
| **实时价格徽标** | 实时流连接成功时显示绿色脉冲指示，价格实时跳动 |
| **60 秒缓存** | 进程内 TTL 缓存，避免仪表盘刷新时重复请求数据源 |
| **K 线收盘自动刷新** | 服务器在 K 线收盘时重建 SMC 报告并推送到浏览器 —— 无需轮询 |

---

## 截图

> _打开应用后点击 **CHART** 按钮即可查看可视化图层。_

| 情报仪表盘 | 图表视图 |
|---|---|
| 多周期级联 + 共振卡片 | K 线 + OB/FVG/交易时段叠加层 |

---

## 演示

本地运行（见下方"安装"），然后访问 `http://localhost:5173`。

- 选择 **CRYPTO（加密货币）** → **BTC/USDT** → **INTRADAY（日内）**
- 查看级联：H4 定方向，H1 确认，M15 触发
- 点击任意卡片 → **情报面板（Intelligence Sheet）** 查看深度分析
- 点击 **CHART** 查看带 SMC 叠加层的可视化图表
- 点击任意卡片上的 **SMT** → 触发 AI 智能体流水线
- 访问 `/broker` 查看券商仪表盘 —— 账户余额、挂单、LIVE/REVIEW 模式切换
- 访问 `/analytics` 查看交易台账、绩效矩阵和信号生成

---

## 架构概览

```
┌──────────────────────────────────────────────────────────┐
│                    React 前端                              │
│  Dashboard → ConfluenceCard → IntelligenceSheet          │
│             ChartView (Lightweight Charts v5)             │
│             AgentChat + AgentPipeline (SSE)              │
│             useRealtimeStream (SSE 实时价格 + K 线)        │
└──────────────────────┬───────────────────────────────────┘
                       │ HTTP REST + SSE（双通道）
┌──────────────────────▼───────────────────────────────────┐
│                Express 5 API 服务端                        │
│  /api/analysis/crypto|forex    /api/agents/ask|pipeline  │
│  /api/stream/:symbol (SSE)     /api/stream/status        │
│  /api/broker/mode|status       /api/account              │
│  /api/ledger                   /api/signals/*            │
│  60 秒进程内 TTL 缓存                                      │
│  ┌──────────────────────────────────────────────────┐    │
│  │ 实时管线                                           │    │
│  │  binance-ws.ts → candle-store → sse-manager      │    │
│  │  forex-ws.ts   →     ↓          → analysis-bridge│    │
│  │                → candleClosed  → buildReport     │    │
│  │                                 → cache + SSE push│    │
│  ├──────────────────────────────────────────────────┤    │
│  │ 执行层                                             │    │
│  │  ExecutionManager → MockBrokerAdapter (文件)       │    │
│  │                   → AlpacaAdapter (模拟盘 API)     │    │
│  │  SignalGenerator → TradeLedgerService (PG)        │    │
│  └──────────────────────────────────────────────────┘    │
└──────┬──────────────────────────────┬────────────────────┘
       │                              │
┌──────▼──────────┐  ┌────────────────▼────────────┐
│  Binance US WS  │  │  Finnhub WS / Yahoo 轮询     │
│  + REST API     │  │  + REST API                 │
│  （加密货币）     │  │  （外汇）                    │
└─────────────────┘  └─────────────────────────────┘
```

---

## 技术栈

### 后端
| 层级 | 技术 |
|---|---|
| 运行时 | Node.js 20 + TypeScript 5 |
| 框架 | Express 5 |
| 日志 | Pino（JSON 结构化日志） |
| 数据（加密货币） | Binance REST + WebSocket（无需密钥） |
| 数据（外汇） | Yahoo Finance REST + Finnhub WebSocket（可选） |
| AI | Fireworks AI — DeepSeek V4 Pro（SSE 流式）+ 多提供商抽象（AMD/vLLM、OpenAI、自定义） |
| MCP | FastMCP v4.3.2，端口 3002 —— 11 个工具、2 个资源、1 个提示词 |
| 执行 | BrokerAdapter 接口 —— MockBroker（基于文件）+ AlpacaAdapter（模拟盘 API） |
| 数据库 | PostgreSQL via Drizzle ORM（可选 —— 不配置也能运行） |
| 缓存 | 进程内 Map，60 秒 TTL |

### 前端
| 层级 | 技术 |
|---|---|
| 框架 | React 18 + TypeScript |
| 构建 | Vite |
| 样式 | Tailwind CSS + shadcn/ui |
| 数据请求 | TanStack Query v5 |
| 图表 | TradingView Lightweight Charts v5 |
| 动画 | Framer Motion |
| 路由 | Wouter |

### Monorepo 结构
| 包 | 用途 |
|---|---|
| `artifacts/api-server` | 后端 Express 服务 |
| `artifacts/liquidity-hunter` | 前端 React 单页应用 |
| `lib/api-client-react` | TanStack Query hooks（手工维护） |
| `lib/api-spec` | OpenAPI 3.1 规范 |
| `lib/api-zod` | Zod 模式定义 |
| `lib/db` | Drizzle ORM —— 交易记录 + 绩效矩阵表 |
| `deploy/amd-developer-cloud` | AMD MI300X 部署（Docker Compose + vLLM + Gemma 4） |

---

## AI 流水线概览

```
用户点击 "SMT" 按钮
        ↓
POST /api/agents/pipeline { report: SmcReport }
        ↓
根据实时 SmcReport 数据构建系统提示词
（价格、结构、流动性地图、订单块、FVG、SMT、目标位）
        ↓
顺序智能体循环（SSE 流式）：
  1. 结构智能体     → 市场结构叙事
  2. 流动性智能体   → BSL/SSL 扫荡概率
  3. FVG 智能体     → 回补型缺口 vs 延续型缺口
  4. 共振智能体     → 最终综合 + 失效位
        ↓
前端把每个智能体的输出逐 token 流式写入 AgentPipeline 面板
```

同时支持：`POST /api/agents/ask` —— 带完整报告上下文和对话历史（最近 8 轮）的单轮问答。

---

## 已实现的 ICT/SMC 概念

- 市场结构（摆动点：HH / HL / LH / LL）
- 结构突破（BOS）
- 性格改变（CHoCH / MSS）
- 市场阶段：吸筹 → 操纵 → 扩张 → 派发 → 延续
- 买方流动性（BSL）—— 等高点、前一时段高点
- 卖方流动性（SSL）—— 等低点、前一时段低点
- 每个流动性池的扫荡概率评分
- 订单块（看涨 / 看跌）
- 破坏块（被消耗后极性反转的订单块）
- 公允价值缺口（FVG）
- 反向 FVG
- 溢价 / 折价 / 均衡（PD Array）
- 交易区间（Dealing Range）
- 日线偏好（高周期锚定）
- SMT 背离（相关品种对）
- 流动性目标（DOL）—— 评分目标引擎
- 时段分析：亚洲区间 / 伦敦 / 纽约上午 / 纽约下午 / 午后派发
- KZO（关键区域 —— 订单块近端线）

---

## 项目结构

```
workspace/
├── artifacts/
│   ├── api-server/              # Express 后端
│   │   └── src/
│   │       ├── lib/
│   │       │   ├── smc/         # ICT 引擎（核心算法）
│   │       │   │   ├── config.ts
│   │       │   │   ├── types.ts
│   │       │   │   ├── structure.ts
│   │       │   │   ├── structure.test.ts
│   │       │   │   ├── liquidity.ts
│   │       │   │   ├── liquidity.test.ts
│   │       │   │   ├── order-blocks.ts
│   │       │   │   ├── order-blocks.test.ts
│   │       │   │   ├── fvg.ts
│   │       │   │   ├── fvg.test.ts
│   │       │   │   ├── pd-array.ts
│   │       │   │   ├── pd-array.test.ts
│   │       │   │   ├── daily-bias.ts
│   │       │   │   ├── daily-bias.test.ts
│   │       │   │   ├── smt.ts
│   │       │   │   ├── smt.test.ts
│   │       │   │   └── report.ts
│   │       │   ├── fetchers/    # 行情数据
│   │       │   │   ├── binance.ts
│   │       │   │   └── yahoo.ts
│   │       │   └── realtime/    # 实时基础设施
│   │       │       ├── binance-ws.ts
│   │       │       ├── forex-ws.ts
│   │       │       ├── candle-store.ts
│   │       │       ├── sse-manager.ts
│   │       │       └── analysis-bridge.ts
│   │       │   ├── execution/     # 券商执行层
│   │       │   │   ├── BrokerAbstraction.ts
│   │       │   │   └── AlpacaAdapter.ts
│   │       │   └── mcp/           # MCP 服务（FastMCP v4.3）
│   │       └── routes/          # API 端点
│   │           ├── analysis.ts
│   │           ├── agents.ts
│   │           ├── agents-mcp.ts
│   │           ├── stream.ts
│   │           ├── ledger.ts     # 交易 + 券商
│   │           ├── symbols.ts
│   │           └── health.ts
│   └── liquidity-hunter/        # React 前端
│       └── src/
│           ├── pages/
│           │   ├── dashboard.tsx
│           │   ├── Analytics.tsx
│           │   └── Broker.tsx
│           └── components/
│               ├── IntelligenceSheet.tsx
│               ├── ConfluenceCard.tsx
│               ├── ConfluenceSheet.tsx
│               ├── ChartView.tsx
│               ├── AgentChat.tsx
│               ├── AgentPipeline.tsx
│               ├── TradeLedgerDashboard.tsx
│               └── SignalDetailSheet.tsx
├── lib/
│   ├── api-spec/                # OpenAPI 3.1 定义
│   ├── api-client-react/        # TanStack Query hooks
│   └── api-zod/                 # Zod 模式
└── pnpm-workspace.yaml
```

---

## 安装

### 前置条件
- Node.js ≥ 20
- pnpm ≥ 9

```bash
git clone <repo-url>
cd workspace
pnpm install
```

---

## 环境变量

| 变量 | 是否必需 | 说明 |
|---|---|---|
| `FIREWORKS_API_KEY` | 是 | 分析师智能体使用的 Fireworks AI 密钥。可在 https://fireworks.ai 免费获取 |
| `FINNHUB_API_KEY` | 否 | 用于外汇实时 WebSocket 的 Finnhub API 密钥。不配置时回退到 Yahoo 轮询（免费、无需密钥）。可在 https://finnhub.io 免费获取 |
| `ALPACA_API_KEY_ID` | 否 | Alpaca 模拟盘交易 API 密钥 ID。同时设置它和 secret 才会通过 AlpacaAdapter 启用实盘模拟交易；不配置则使用 MockBrokerAdapter（基于文件，不下真实订单） |
| `ALPACA_API_SECRET_KEY` | 否 | Alpaca 模拟盘交易 API 密钥 secret |
| `DATABASE_URL` | 否 | 用于持久化交易台账 + 绩效矩阵的 PostgreSQL 连接串。不配置服务也能运行（台账和矩阵接口返回空） |

通过平台的密钥管理服务或仓库根目录的 `.env` 配置。

---

## 本地运行

```bash
# 启动 API 服务（默认端口 3001）
pnpm --filter @workspace/api-server run dev

# 启动前端（默认端口 5173）
pnpm --filter @workspace/liquidity-hunter run dev
```

然后打开 `http://localhost:5173`。

---

## API 请求示例

```bash
# 加密货币分析 —— BTC/USDT 4 小时，关联 ETH/USDT
curl "http://localhost:3001/api/analysis/crypto?symbol=BTCUSDT&timeframe=4h&correlatedSymbol=ETHUSDT"

# 外汇分析 —— EUR/USD 1 小时
curl "http://localhost:3001/api/analysis/forex?symbol=EURUSD=X&timeframe=1h"

# 实时流 —— BTC/USDT 1 分钟 K 线（SSE）
curl -N "http://localhost:3001/api/stream/BTCUSDT?timeframes=1m,5m,15m"

# 流状态 —— 活跃品种与 K 线计数
curl "http://localhost:3001/api/stream/status"
```

---

## API 响应示例（节选）

```json
{
  "symbol": "BTCUSDT",
  "market": "crypto",
  "timeframe": "4h",
  "currentPrice": 59740.37,
  "narrative": "Daily bearish. BOS bearish confirmed. Price in premium zone. Nearest objective: SSL at 59,094.",
  "sessionState": "Asian Range Formation",
  "structure": {
    "bias": "bearish",
    "phase": "expansion",
    "confidence": 0.72,
    "evidence": ["2 BOS bearish", "CHoCH at 61,200"]
  },
  "liquidity": {
    "nearestBSL": { "price": 65549.94, "probabilityOfSweep": 0.34 },
    "nearestSSL": { "price": 59093.99, "probabilityOfSweep": 0.71 }
  },
  "orderBlocks": [
    {
      "type": "bearish", "proximal": 61400, "distal": 60800,
      "confidence": 0.81, "confidenceFactors": ["✓ HTF bias aligned", "✓ FVG confluence"],
      "isMitigated": false, "isBreaker": false
    }
  ],
  "draw": [
    { "type": "SSL", "price": 59093.99, "score": 1.42, "direction": "short",
      "evidence": ["✓ SSL @ 59,094", "Prob sweep: 71%", "✓ HTF bias aligned"] }
  ]
}
```

---

## 路线图

- [x] WebSocket 实时价格流（加密货币用 Binance US，外汇用 Finnhub/Yahoo）
- [x] K 线收盘时实时重建 SMC 报告并通过 SSE 推送到浏览器
- [x] AI 智能体系统 —— 流式问答 + 4 智能体流水线 + MCP 工具调用
- [x] MCP 三级服务 —— 11 个 SMC 工具、2 个资源、1 个提示词，供外部 AI 智能体使用
- [x] 券商抽象 —— MockBroker + AlpacaAdapter，支持 REVIEW/LIVE 模式切换
- [x] 券商仪表盘 —— `/broker` 页面：账户总览、订单、模式切换
- [x] 回测 —— 使用真实 SMC 引擎的滑动窗口回测运行器
- [x] 交易日志 —— PostgreSQL 存储的台账 + 按形态统计的绩效矩阵
- [x] Docker + CI —— 多阶段 Dockerfile、AMD MI300X docker-compose、GitHub Actions
- [x] TypeScript —— 两个包均零错误
- [x] MI300X 端到端部署 —— 在真实 AMD Developer Cloud 硬件上运行
- [ ] 价格进入 OB 区域或扫荡流动性时的价格提醒通知
- [ ] 多面板图表视图（两个周期并排对比）
- [ ] 点击 K 线查看详情 —— 选中柱的 SMC 上下文提示
- [ ] 移动端原生应用（Expo React Native）
- [ ] 带限流的公共 API

---

## 测试

SMC 引擎拥有完善的测试套件 —— **7 个模块共 302 个测试，0 失败**。

```bash
# 运行全部 SMC 测试
npx tsx artifacts/api-server/src/lib/smc/fvg.test.ts
npx tsx artifacts/api-server/src/lib/smc/structure.test.ts
npx tsx artifacts/api-server/src/lib/smc/liquidity.test.ts
npx tsx artifacts/api-server/src/lib/smc/order-blocks.test.ts
npx tsx artifacts/api-server/src/lib/smc/daily-bias.test.ts
npx tsx artifacts/api-server/src/lib/smc/pd-array.test.ts
npx tsx artifacts/api-server/src/lib/smc/smt.test.ts
```

| 模块 | 测试数 | 覆盖范围 |
|---|---|---|
| `fvg.test.ts` | 28 | 看涨/看跌 FVG、成交量放大、十字星过滤、外汇、回补跟踪、反向 FVG |
| `structure.test.ts` | 67 | 上涨/下跌偏好、震荡、摆动点（HH/HL/LH/LL）、CHoCH/BOS 反转、置信度、阶段、叙事 |
| `liquidity.test.ts` | 19 | BSL/SSL 池、已扫/未扫、概率评分、最近流动性池、时段归属 |
| `order-blocks.test.ts` | 100 | 看涨/看跌 OB、FVG 共振、消耗、破坏块、置信度、强度 |
| `daily-bias.test.ts` | 29 | HH/HL 结构、LH/LL 结构、SMA 确认、强度分档、空数据/短数据 |
| `pd-array.test.ts` | 39 | 溢价/折价/均衡偏好、区域几何、交易区间、标签 |
| `smt.test.ts` | 20 | 看跌/看涨 SMT、无背离同步、置信度边界、时间接近度 |

## 参与贡献

欢迎提交 Pull Request。代码库刻意保持模块化 —— 每个 SMC 概念都在 `artifacts/api-server/src/lib/smc/` 下有独立文件。新增一个概念时：

1. 新建 `artifacts/api-server/src/lib/smc/your-concept.ts`
2. 在 `types.ts` 中导出带类型的返回接口
3. 在 `report.ts → buildReport()` 中调用你的分析器
4. 扩展 `types.ts` 中的 `SmcReport`，并在 `lib/api-client-react/src/generated/api.schemas.ts` 中同步新字段

---

## 许可证

MIT

---

## 致谢

- **ICT (Inner Circle Trader)** —— 交易方法论与概念定义
- **TradingView** —— Lightweight Charts v5 图表库
- **Fireworks AI** —— 大模型推理基础设施
- **Binance** —— 加密货币 OHLCV 数据
- **Yahoo Finance** —— 外汇 OHLCV 数据
