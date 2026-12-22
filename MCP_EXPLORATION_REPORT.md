# MCP 探索报告 —— SMC Pulse Predict

> **日期：** 2026-06-30
> **目标：** 找出能与现有实时 WebSocket 基础设施、SMC 引擎和 AI 分析师无缝集成的 MCP（Model Context Protocol，模型上下文协议）方案，让平台更可靠、更具智能体能力、更能执行动作。
>
> **📌 实现情况：** 本次探索最终落地为第三级 MCP 实现 —— 构建报告见 [`MCP_TIER3_IMPLEMENTATION.md`](./MCP_TIER3_IMPLEMENTATION.md)，完整能力参考见 [`docs/MCP_CHAT_CAPABILITIES.md`](./docs/MCP_CHAT_CAPABILITIES.md)（FastMCP v4.3.2、11 个工具、2 个资源、1 个提示词、前端交互）。

---

## 目录

1. [当前项目状态](#1-当前项目状态)
2. [MCP 能带来什么](#2-mcp-能带来什么)
3. [MCP 框架选型](#3-mcp-框架选型)
4. [开箱即用的 MCP 服务](#4-开箱即用的-mcp-服务)
5. [自研 SMC MCP 服务设计](#5-自研-smc-mcp-服务设计)
6. [集成架构](#6-集成架构)
7. [阶段 1：概念验证](#7-阶段-1概念验证)
8. [阶段 2：完整 SMC 工具集](#8-阶段-2完整-smc-工具集)
9. [阶段 3：多提供商 AI + 动作能力](#9-阶段-3多提供商-ai--动作能力)
10. [建议与下一步](#10-建议与下一步)

---

## 1. 当前项目状态

### 我们有什么（WebSocket 实现之后）

```
┌────────────────────────────────────────────────────────────┐
│                     当前架构                                 │
│                                                            │
│  浏览器 ──REST──► Express 5 ──► SMC 引擎 ──► JSON           │
│  浏览器 ──SSE───► /api/stream ──► candle-store ──► SSE      │
│  浏览器 ──SSE───► /api/agents ──► Fireworks AI ──► SSE       │
│                                                            │
│  Binance US WS ──► candle-store ──► analysis-bridge         │
│  Finnhub/Yahoo ──► candle-store ──► （收盘时重建）            │
│                                                            │
│  优势：                                                      │
│  ✅ 通过 WebSocket/SSE 获取实时加密货币 + 外汇数据             │
│  ✅ K 线收盘时服务端重建 SMC（<100ms）                        │
│  ✅ SSE 推送浏览器（无需轮询）                                 │
│  ✅ 实时价格徽标 + 图表更新                                    │
│  ✅ 优雅降级（地域回退、无密钥兜底）                            │
│  ✅ 全链路 Pino 结构化日志                                     │
│                                                            │
│  缺口：                                                      │
│  ❌ AI 智能体没有工具调用能力                                   │
│  ❌ AI 无法主动拉取新数据或运行分析                              │
│  ❌ 单体式系统提示词（每次调用 3K token）                        │
│  ❌ 单一 AI 提供商（只有 Fireworks）                            │
│  ❌ 无动作能力（提醒、扫描、对比）                               │
│  ❌ 每次 AI 工具调用没有结构化可观测性                           │
│  ❌ 无法把 SMC 引擎暴露给外部 AI 客户端                          │
└────────────────────────────────────────────────────────────┘
```

### 关键洞察

我们构建的实时管线（WebSocket → candle-store → analysis-bridge → SSE）**本身就是 MCP 形态的架构**。K 线存储是事件驱动的数据源，分析桥是按需计算的工具，SSE 是传输层。MCP 用一套任何 AI 客户端都能消费的标准协议把这种模式正式化了。

---

## 2. MCP 能带来什么

### 2.1 Token 效率（节省 15 倍）

| 场景 | 现在 | 用 MCP 后 |
|---|---|---|
| 用户问"BTC 结构如何？" | 带完整 SmcReport 的 3K token 系统提示词 | 约 200 token 系统提示词 + AI 调用 `analyze_structure` 工具 |
| 用户问"最近的 BSL 在哪？" | 又 3K token（重发完整报告） | AI 调用 `get_liquidity_map` 工具（约 500 token） |
| 5 轮对话 | 15K token（5 × 3K） | 约 1K token + 5 次工具调用（共约 3K） |

### 2.2 AI 自主性

现状：AI 接收的是预先算好的静态数据堆。它不能调查、钻取、交叉引用。

用了 MCP：AI 成为自主分析师，可以：
- 运行 `analyze_structure` → 发现看跌偏好 → 再专门调用 `analyze_liquidity` 查 SSL 池
- 在 BTCUSDT 上发现 SMT 条件后，去拉 ETHUSDT 的数据
- 对比多个周期来验证一个形态
- 在满足特定条件时设置价格提醒

### 2.3 多提供商支持

MCP 与提供商无关。同一套工具可用于：
- Claude（Anthropic）
- GPT（OpenAI）
- Llama（Fireworks、Groq、Together）
- 本地模型（Ollama）

### 2.4 可观测性与可靠性

每次 MCP 工具调用都：
- **有日志** —— 记录输入、输出、耗时和错误码
- **可重试** —— 对瞬时故障重试
- **独立失败** —— `analyze_liquidity` 失败不影响 `analyze_structure`
- **可审计** —— 完整追踪 AI 做了什么、为什么

---

## 3. MCP 框架选型

### 3.1 对比

| 框架 | 语言 | 传输方式 | 包体积 | 最适合 |
|---|---|---|---|---|
| **FastMCP**（`fastmcp`） | TypeScript | stdio、SSE、HTTP Stream | 约 40KB | 生产服务、会话、流式 |
| **mcp-lite**（Fiberplane） | TypeScript | HTTP + SSE | 零依赖 | 极简、可组合、边缘运行时 |
| **@modelcontextprotocol/sdk**（官方） | TypeScript | stdio、Streamable HTTP | 约 80KB | 完全底层控制、严格遵循规范 |
| **@context-pods/server** | TypeScript | WebSocket、stdio | 约 30KB | 专用 WebSocket 传输 |

### 3.2 推荐：FastMCP

**为什么 FastMCP 最适合本项目：**

1. **HTTP 流式传输** —— 与现有 SSE 模式一致。可以和 REST API 跑在同一个 Express 服务上（端口 8080）。开发时无需独立进程。

2. **会话支持** —— 支持按用户的对话状态，而我们的 AI 问答目前是手工跟踪的。FastMCP 把它正式化了。

3. **流式工具输出**（`streamingHint: true`）—— 让 AI 逐 token 流式输出工具结果，匹配现有 SSE 交互体验。

4. **鉴权** —— 内置 `authenticate` 回调。可复用现有 `FIREWORKS_API_KEY` 模式，或添加带作用域的 API 密钥。

5. **Zod 集成** —— 项目里到处都在用 Zod（API 校验）。工具参数直接复用同一套 Zod 模式。

6. **无状态模式** —— 适配 Replit 这种类 serverless 环境。每个请求创建一个临时会话。

7. **体积小** —— 约 40KB，冷启动 < 100ms，不会撑大 esbuild 打包产物。

8. **维护活跃** —— GitHub 2.2K+ 星，v3.x 稳定，发布频繁。

### 安装

```bash
pnpm add fastmcp --filter @workspace/api-server
```

---

## 4. 开箱即用的 MCP 服务

以下是只需很少工作即可接入的现成 MCP 服务：

### 4.1 yfnhanced-mcp —— Yahoo Finance 数据（高价值、零成本）

**描述：** 企业级 Yahoo Finance MCP 服务，带熔断、限流、缓存。

**工具（13+）：**
- `get_quote` —— 实时报价，含涨跌幅、52 周区间、市场状态
- `get_historical_data` —— 任意品种/周期的 OHLCV K 线
- `get_financial_statements` —— 利润表、资产负债表、现金流量表
- `get_earnings` —— 盈利历史与预期
- `get_analyst_ratings` —— 买入/持有/卖出共识
- `get_options_chain` —— 期权数据与希腊值
- `get_news` —— 金融新闻标题
- `get_screener` —— 多条件股票筛选
- `get_crypto_quote` —— 加密货币价格
- `get_forex_quote` —— 外汇对报价

**对 SMC Pulse Predict 的集成价值：**
- **冗余数据源** —— Binance WS 挂掉时，Yahoo MCP 提供备用行情
- **基本面背景** —— AI 分析师可用财报、新闻、分析师评级补充 SMC 技术分析
- **外汇兜底** —— 用它经过实战检验的实现替代我们自研的 Yahoo 轮询

**安装：**
```bash
npx yfnhanced-mcp
# 加入 Claude Desktop / Cursor / 任意 MCP 客户端配置
```

**成本：** 免费，无需 API 密钥。

**风险：** 非官方 Yahoo API —— 与现有 Yahoo 拉取器相同。该 MCP 服务额外提供了我们缺少的韧性（熔断、重试、限流）。

### 4.2 CCXT MCP 服务 —— 多交易所加密货币（中等价值）

**描述：** 通过 CCXT 统一 API 把大模型连到 20+ 家加密货币交易所。

**工具（24 个）：**
- 行情数据（ticker、订单簿、OHLCV）
- 订单管理（创建、取消、查询）
- 余额与持仓查询
- 交易所专属操作

**集成价值：**
- **多交易所数据** —— 用 Coinbase、Kraken、KuCoin 的数据补充 Binance US
- **套利检测** —— AI 可对比各交易所价格
- **订单执行**（未来）—— 如果平台增加交易能力

**安装：**
```bash
npx ccxt-mcp-server
```

**风险：** 交易需要各交易所 API 密钥。大多数交易所行情数据免费。

### 4.3 mcp-avantage-server —— Alpha Vantage（中等价值）

**描述：** Alpha Vantage API 的完整封装。股票、外汇、加密货币、大宗商品、技术指标、经济数据。

**集成价值：**
- **技术指标** —— RSI、MACD、布林带等，作为 SMC 分析的补充背景
- **经济日历** —— 影响 SMC 偏好的美联储会议、非农、CPI 日期
- **大宗商品数据** —— 黄金（XAU）、原油相关性

**安装：**
```bash
ALPHA_VANTAGE_API_KEY="your_key" npx mcp-avantage-server
```

**成本：** 免费层每天 25 次 API 调用；付费 $50/月，每分钟 75 次调用。

### 4.4 TVControl —— TradingView 桌面端（仅开发）

**描述：** 通过 Chrome DevTools Protocol 控制 TradingView 桌面端。88 个工具用于读图、Pine Script、策略回测。

**集成价值：**
- **Pine Script 开发** —— AI 可编写、编译、修复 Pine Script 指标
- **策略优化** —— 跨品种、周期、参数的笛卡尔积扫描
- **图表视觉** —— AI 能"看"图并描述形态

**安装：**
```bash
# 需要以 --remote-debugging-port=9222 启动 TradingView Desktop
npx @ferroxlabs/tvcontrol
```

**风险：** 仅桌面端、CDP 脆弱、内部 API 会变。**不能用于生产。**

### 4.5 开箱即用服务汇总

| 服务 | 价值 | 成本 | 可上生产 | 接入工作量 |
|---|---|---|---|---|
| **yfnhanced-mcp** | ⭐⭐⭐⭐⭐ | 免费 | ✅ 是 | `npx` 一行 |
| **CCXT MCP** | ⭐⭐⭐ | 免费* | ✅ 是 | `npx` 一行 |
| **mcp-avantage** | ⭐⭐⭐ | 有免费层 | ✅ 是 | API key + `npx` |
| **TVControl** | ⭐⭐ | 免费 | ❌ 仅开发 | 需要 TradingView Desktop |

---

## 5. 自研 SMC MCP 服务设计

价值最高的 MCP 服务是**封装我们 SMC 引擎的自研服务**。这才是 MCP 直接提升平台核心功能的地方。

### 5.1 架构

```
┌─────────────────────────────────────────────────────────────┐
│                SMC MCP 服务（FastMCP）                        │
│                运行在同一 Express 进程，端口 8080/mcp          │
│                                                             │
│  工具（12 个）：                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ analyze_structure(symbol, market, timeframe)         │   │
│  │   → StructureResult（摆动点、BOS/CHoCH、偏好、阶段）   │   │
│  │                                                      │   │
│  │ analyze_liquidity(symbol, market, timeframe)         │   │
│  │   → LiquidityResult（BSL/SSL 池、扫荡概率）           │   │
│  │                                                      │   │
│  │ analyze_order_blocks(symbol, market, timeframe)      │   │
│  │   → OrderBlock[]（OB、破坏块、置信度）                 │   │
│  │                                                      │   │
│  │ analyze_fvg(symbol, market, timeframe)               │   │
│  │   → FairValueGap[]（FVG、回补比例、反向）             │   │
│  │                                                      │   │
│  │ analyze_pd_array(symbol, market, timeframe)          │   │
│  │   → PdArrayResult（溢价/折价/均衡）                   │   │
│  │                                                      │   │
│  │ get_daily_bias(symbol, market)                       │   │
│  │   → DailyBiasResult（高周期偏好、强度、证据）          │   │
│  │                                                      │   │
│  │ detect_smt(symbol1, symbol2, market, timeframe)     │   │
│  │   → SmtDivergence（是否检测到、类型、置信度）          │   │
│  │                                                      │   │
│  │ get_draw_targets(symbol, market, timeframe)          │   │
│  │   → DrawTarget[]（排序后的价格目标）                   │   │
│  │                                                      │   │
│  │ build_full_report(symbol, market, timeframe)         │   │
│  │   → SmcReport（完整 SMC 分析，全部模块）               │   │
│  │                                                      │   │
│  │ get_live_candles(symbol, market, timeframe)          │   │
│  │   → Candle[]（来自 candle-store，实时）               │   │
│  │                                                      │   │
│  │ scan_all_timeframes(symbol, market)                  │   │
│  │   → Record<Timeframe, SmcReport>（完整级联）          │   │
│  │                                                      │   │
│  │ set_price_alert(symbol, price, condition)            │   │
│  │   → AlertConfirmation（未来：提醒系统）               │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                             │
│  资源（4 个）：                                               │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ smc://candles/{market}/{symbol}/{timeframe}           │   │
│  │   → Candle[]（实时，来自 candle-store）               │   │
│  │                                                      │   │
│  │ smc://report/{market}/{symbol}/{timeframe}            │   │
│  │   → SmcReport（缓存，K 线收盘时刷新）                  │   │
│  │                                                      │   │
│  │ smc://symbols/{market}                               │   │
│  │   → Symbol[]（支持的交易对）                          │   │
│  │                                                      │   │
│  │ smc://status                                        │   │
│  │   → SystemStatus（WS 健康、K 线计数、客户端数）        │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                             │
│  提示词（3 个）：                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ smc-analysis —— "用 SMC 方法论分析 {symbol} 在         │   │
│  │   {timeframe} 上的情况。考虑结构、流动性、OB、FVG      │   │
│  │   以及日线偏好。"                                     │   │
│  │                                                      │   │
│  │ smc-multi-tf —— "对 {symbol} 按 {style} 风格做         │   │
│  │   自上而下的多周期分析。"                              │   │
│  │                                                      │   │
│  │ smc-sentiment —— "综合 {symbol} 在 {timeframe} 上      │   │
│  │   的当前市场叙事。"                                   │   │
│  └──────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

### 5.2 代码示例：analyze_structure 工具

```typescript
// artifacts/mcp-server/src/tools/structure.ts
import { z } from "zod";
import { analyzeStructure } from "@workspace/api-server/src/lib/smc/structure.js";
import { candleStore } from "@workspace/api-server/src/lib/realtime/candle-store.js";

export function registerStructureTool(server: FastMCP) {
  server.addTool({
    name: "analyze_structure",
    description:
      "Analyze ICT market structure for a symbol. Detects swing pivots " +
      "(HH/HL/LH/LL), BOS/CHoCH breaks, trend direction, bias with confidence " +
      "score, and ICT market phase (accumulation/manipulation/expansion/" +
      "distribution/continuation).",
    parameters: z.object({
      symbol: z.string().describe("交易品种（如 BTCUSDT、EURUSD=X）"),
      market: z.enum(["crypto", "forex"]),
      timeframe: z.enum(["1m","5m","15m","1h","4h","1d","1w"]),
    }),
    execute: async ({ symbol, market, timeframe }) => {
      // 从实时存储获取 K 线（已由 WS + 回补填充）
      const candles = candleStore.getCandles(symbol, timeframe);

      if (candles.length < 10) {
        return {
          content: [{
            type: "text",
            text: `Insufficient candle data for ${symbol} ${timeframe}. ` +
                  `Currently have ${candles.length} candles (minimum 10 required). ` +
                  `Try again in a few seconds as the WebSocket accumulates data.`,
          }],
        };
      }

      const result = analyzeStructure(candles, timeframe);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            symbol,
            market,
            timeframe,
            trend: result.trend,
            bias: result.bias,
            confidence: result.confidence,
            phase: result.phase,
            pivots: result.pivots.slice(-10),     // 最近 10 个摆动点
            breaks: result.breaks.slice(-8),       // 最近 8 次突破
            narrative: result.narrative,
            evidence: result.evidence,
          }, null, 2),
        }],
      };
    },
  });
}
```

### 5.3 代码示例：实时 K 线资源

```typescript
// artifacts/mcp-server/src/resources/candles.ts
import { ResourceTemplate } from "fastmcp";
import { candleStore } from "@workspace/api-server/src/lib/realtime/candle-store.js";

export function registerCandleResource(server: FastMCP) {
  server.addResource({
    uri: new ResourceTemplate("smc://candles/{market}/{symbol}/{timeframe}"),
    name: "Live Market Candles",
    description: "Real-time OHLCV candles from the WebSocket pipeline. " +
                 "Includes historical backfill + current forming candle.",
    mimeType: "application/json",
    async load(uri, { market, symbol, timeframe }) {
      const candles = candleStore.getCandles(
        symbol.toUpperCase(),
        timeframe,
      );

      return {
        text: JSON.stringify({
          symbol: symbol.toUpperCase(),
          market,
          timeframe,
          count: candles.length,
          firstCandle: candles[0] ?? null,
          lastCandle: candles[candles.length - 1] ?? null,
          candles, // 完整数组
        }),
      };
    },
  });

  // 自动补全：为资源模板列出可用品种
  server.addResourceTemplateCompletion("smc://candles/{market}/{symbol}/{timeframe}", {
    async complete(uri, params) {
      if (!params.market) {
        return { values: ["crypto", "forex"] };
      }
      if (!params.symbol) {
        const symbols = candleStore.getActiveSymbols()
          .filter(s => params.market === "crypto" ? !s.includes("=") : s.includes("="));
        return { values: symbols };
      }
      if (!params.timeframe) {
        return { values: ["1m","5m","15m","1h","4h","1d","1w"] };
      }
      return { values: [] };
    },
  });
}
```

### 5.4 服务启动（与 Express 集成）

```typescript
// artifacts/mcp-server/src/index.ts
import { FastMCP } from "fastmcp";
import { registerStructureTool } from "./tools/structure.js";
import { registerLiquidityTool } from "./tools/liquidity.js";
// ... 其他工具注册
import { registerCandleResource } from "./resources/candles.js";
// ... 其他资源注册

export function createSmcMcpServer(): FastMCP {
  const server = new FastMCP({
    name: "SMC Pulse Predict — Liquidity Hunter",
    version: "1.0.0",
    description:
      "ICT/SMC market analysis engine. Provides algorithmic detection of " +
      "institutional order flow concepts — Order Blocks, Fair Value Gaps, " +
      "BOS/CHoCH, liquidity pools, SMT divergence, and draw-on-liquidity targets.",
  });

  // 注册工具
  registerStructureTool(server);
  registerLiquidityTool(server);
  registerOrderBlocksTool(server);
  registerFvgTool(server);
  registerPdArrayTool(server);
  registerDailyBiasTool(server);
  registerSmtTool(server);
  registerDrawTargetsTool(server);
  registerFullReportTool(server);
  registerLiveCandlesTool(server);
  registerScanAllTimeframesTool(server);
  registerSetAlertTool(server);

  // 注册资源
  registerCandleResource(server);
  registerReportResource(server);
  registerSymbolsResource(server);
  registerStatusResource(server);

  // 注册提示词
  registerSmcAnalysisPrompt(server);
  registerMultiTfPrompt(server);
  registerSentimentPrompt(server);

  return server;
}
```

### 5.5 挂载到 Express（同进程共享）

```typescript
// 在 artifacts/api-server/src/app.ts 或新的 mcp-app.ts 中

import express from "express";
import { createSmcMcpServer } from "@workspace/mcp-server";

const mcpServer = createSmcMcpServer();

// 把 MCP 挂到与 REST API 相同的 Express 实例上
// FastMCP 的 httpStream 传输可以共享 8080 端口
await mcpServer.start({
  transportType: "httpStream",
  httpStream: {
    // FastMCP 会向 Express 应用添加 /mcp 和 /sse 端点
    endpoint: "/api/mcp",
  },
});
```

**结果：** MCP 服务与 Express API 同进程运行，共享端口。客户端连接 `http://localhost:8080/api/mcp` 发起 MCP 工具调用。

---

## 6. 集成架构

### 6.1 带 MCP 的完整系统

```
┌──────────────────────────────────────────────────────────────────┐
│                        浏览器                                     │
│  Dashboard │ ChartView │ AgentChat │ AgentPipeline               │
│  （TanStack Query + useRealtimeStream SSE）                       │
└────────────┬─────────────────────────────────────────────────────┘
             │ REST + SSE（现有，不变）
             │
┌────────────▼─────────────────────────────────────────────────────┐
│                   EXPRESS 5（端口 8080）                          │
│                                                                   │
│  /api/analysis/*     /api/agents/*     /api/stream/*             │
│  （现有 REST）        （现有 AI）        （现有 SSE）               │
│                                                                   │
│  /api/mcp  ←── 新增：FastMCP HTTP Stream 端点                     │
│  ┌──────────────────────────────────────────────────────────┐    │
│  │  SMC MCP 服务（同进程）                                    │    │
│  │  工具（12）│ 资源（4）│ 提示词（3）                          │    │
│  │                                                          │    │
│  │  共享：candleStore、sseManager、SMC 引擎模块               │    │
│  │  新增：工具调用日志、重试、熔断                             │    │
│  └──────────────────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────────┘
             │
             │ MCP 协议（工具调用）
             │
┌────────────▼─────────────────────────────────────────────────────┐
│                     AI 客户端                                     │
│                                                                   │
│  Claude Desktop ──► MCP 客户端 ──► /api/mcp                      │
│  Claude Code    ──► MCP 客户端 ──► /api/mcp                      │
│  Cursor/Copilot ──► MCP 客户端 ──► /api/mcp                      │
│  Fireworks AI   ──► 工具调用    ──► /api/mcp（经 Express 代理）    │
│  自定义 GPT      ──► 函数调用    ──► /api/mcp                     │
└──────────────────────────────────────────────────────────────────┘

可选：补充 MCP 服务（独立进程）
┌──────────────────────────────────────────────────────────────────┐
│  yfnhanced-mcp    （Yahoo Finance 数据，免费，无需密钥）           │
│  ccxt-mcp-server  （多交易所加密，免费行情）                      │
│  mcp-avantage     （Alpha Vantage，有免费层）                     │
└──────────────────────────────────────────────────────────────────┘
```

### 6.2 数据流：支持 MCP 的 AI 查询

```
用户："BTCUSDT 在 4h 上的结构如何，最近的流动性在哪？"
  │
  ▼
AI 客户端（Claude/GPT/Fireworks）
  │  1. 调用 analyze_structure("BTCUSDT", "crypto", "4h")
  │     → MCP 服务 → candleStore.getCandles() → SMC 引擎
  │     ← { bias: "bearish", confidence: 0.72, phase: "expansion", ... }
  │
  │  2. 调用 analyze_liquidity("BTCUSDT", "crypto", "4h")
  │     → MCP 服务 → candleStore.getCandles() → SMC 引擎
  │     ← { nearestBSL: {price: 65549, score: 0.81},
  │          nearestSSL: {price: 59093, score: 0.94, probSweep: 0.71} }
  │
  │  3. AI 综合："BTCUSDT 4h 看跌（72% 置信度，扩张阶段）。
  │     59,093 的 SSL 有 71% 的扫荡概率，就在当前价格下方。
  │     这是最可能的流动性目标。"
  │
  ▼
回复用户（具体、基于实时数据，总计约 500 token）
```

### 6.3 AgentChat 的 MCP 集成

现有 `POST /api/agents/ask` 端点可以升级为使用 MCP 工具：

```typescript
// routes/agents.ts —— 新的支持 MCP 的端点
router.post("/agents/ask-mcp", async (req, res) => {
  const { question, history = [] } = req.body;

  // 轻量系统提示词（约 200 token，对比当前 3K）
  const systemPrompt = `You are an SMC analyst with access to market analysis tools.
    Use the tools to fetch live data. Never guess — always call the appropriate tool.
    Available: analyze_structure, analyze_liquidity, analyze_order_blocks,
    analyze_fvg, analyze_pd_array, get_daily_bias, detect_smt,
    get_draw_targets, build_full_report, get_live_candles.`;

  // 使用带工具定义的 Fireworks AI
  const response = await fetch(`${FIREWORKS_BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: FIREWORKS_MODEL,
      stream: true,
      messages: [
        { role: "system", content: systemPrompt },
        ...history.slice(-8),
        { role: "user", content: question },
      ],
      tools: MCP_TOOLS_AS_OPENAI_FORMAT, // 把 MCP 工具转换为 OpenAI 格式
      tool_choice: "auto",
    }),
  });

  // 处理工具调用：路由到 MCP 服务，把结果回传给 AI
  // 把最终回答流式发给浏览器
});
```

---

## 7. 阶段 1：概念验证

### 目标

一个可用的 MCP 服务，含 2 个工具（`analyze_structure`、`analyze_liquidity`）+ 1 个资源（`smc://candles`），与 Express 服务同进程运行。可从 Claude Desktop 或 Claude Code 连接。

### 文件（新包）

```
artifacts/mcp-server/
├── package.json              # @workspace/mcp-server
├── tsconfig.json
├── build.mjs                 # esbuild 打包
├── src/
│   ├── index.ts              # createSmcMcpServer() 工厂
│   ├── tools/
│   │   ├── index.ts
│   │   ├── structure.ts       # analyze_structure 工具
│   │   └── liquidity.ts       # analyze_liquidity 工具
│   ├── resources/
│   │   ├── index.ts
│   │   └── candles.ts         # smc://candles 资源
│   └── lib/
│       ├── logger.ts          # 工具调用结构化日志
│       └── metrics.ts         # 各工具耗时/错误指标
└── tests/
    ├── tools/
    │   ├── structure.test.ts
    │   └── liquidity.test.ts
    └── fixtures/
        └── btc-4h-candles.json
```

### MCP 客户端配置（Claude Desktop / Claude Code）

```json
{
  "mcpServers": {
    "smc-pulse-predict": {
      "type": "http",
      "url": "http://localhost:8080/api/mcp"
    }
  }
}
```

### 验收标准

1. ✅ `analyze_structure` 能从实时 candle-store 数据返回合法的 StructureResult
2. ✅ `analyze_liquidity` 返回带 BSL/SSL 池的 LiquidityResult
3. ✅ `smc://candles` 资源从实时存储返回 K 线
4. ✅ 工具调用记录耗时和错误码
5. ✅ Claude Desktop 能连接并调用工具
6. ✅ 无回归：现有 REST、SSE、WebSocket 继续可用

### 工作量：2–3 天

---

## 8. 阶段 2：完整 SMC 工具集

### 目标

全部 12 个工具 + 4 个资源 + 3 个提示词。支持 MCP 的 AgentChat 端点。前端工具调用卡片。

### 新文件

```
artifacts/mcp-server/src/
├── tools/
│   ├── order-blocks.ts
│   ├── fvg.ts
│   ├── pd-array.ts
│   ├── daily-bias.ts
│   ├── smt.ts
│   ├── draw-targets.ts
│   ├── full-report.ts        # 复合：运行全部 8 个模块
│   ├── live-candles.ts       # 直接访问 candle-store
│   ├── scan-all-timeframes.ts # 多周期级联
│   └── set-alert.ts          # 内存价格提醒
├── resources/
│   ├── report.ts
│   ├── symbols.ts
│   └── status.ts
└── prompts/
    ├── smc-analysis.ts
    ├── multi-tf.ts
    └── sentiment.ts

修改：
  artifacts/api-server/src/routes/agents.ts  ← 添加 /agents/ask-mcp 端点
  artifacts/liquidity-hunter/src/components/
    ├── AgentChat.tsx        ← 工具调用卡片渲染
    └── AgentPipeline.tsx    ← 支持 MCP 的流水线模式
```

### 工作量：1–2 周

---

## 9. 阶段 3：多提供商 AI + 动作能力

### 目标

提供商无关的 AI，带持久化提醒、回测和策略优化。

### 特性

- **多提供商 AI** —— 无需改代码即可在 Claude、GPT、Fireworks 或本地模型之间切换
- **价格提醒系统** —— AI 通过 `set_price_alert` 设提醒，服务端经 candle-store 监控，经 SSE 推送通知
- **形态回测** —— AI 可定义一个形态，在历史 K 线上运行，得到胜率 + 期望值
- **交易日志** —— AI 记录形态、跟踪结果、从结果中学习
- **补充 MCP 集成** —— yfnhanced-mcp 补充基本面，CCXT 补充多交易所数据

### 工作量：2–4 周

---

## 10. 建议与下一步

### 立即行动：安装 FastMCP 并构建概念验证

```bash
# 1. 在 monorepo 中安装 FastMCP
pnpm add fastmcp --filter @workspace/api-server

# 2. 创建 MCP 服务包
mkdir -p artifacts/mcp-server/src/{tools,resources,lib}
mkdir -p artifacts/mcp-server/tests/fixtures

# 3. 实现阶段 1（2 个工具、1 个资源、2 天）
```

### 为什么选 FastMCP 而非原生 SDK

| 因素 | 原生 @modelcontextprotocol/sdk | FastMCP |
|---|---|---|
| 每个工具的样板代码 | 约 40 行 | 约 15 行 |
| HTTP 传输配置 | 手工接 Express | `server.start({ transportType: "httpStream" })` |
| Zod 集成 | 手工转换模式 | 原生 `parameters: z.object({...})` |
| 会话管理 | 手工 | 内置 `context.session` |
| 流式工具输出 | 手工 | `streamingHint: true` |
| 鉴权 | 手工 | `authenticate` 回调 |
| TypeScript 类型 | 复杂泛型 | 干净、可推断的类型 |

### 风险评估

| 风险 | 可能性 | 缓解措施 |
|---|---|---|
| FastMCP API 变更（1.0 之前） | 中 | 锁定版本，封装在工厂函数里 |
| MCP 工具暴露内部数据 | 低 | Zod 校验，工具输出不含敏感数据 |
| 性能开销 | 低 | 同进程（无 IPC），工具直接调用现有函数 |
| 破坏现有 REST/SSE | 低 | MCP 走独立端点 `/api/mcp`，无共享可变状态 |

### 保持不变的部分

- REST API（`/api/analysis/*`、`/api/agents/*`、`/api/stream/*`）
- WebSocket 管线（Binance、Finnhub/Yahoo）
- K 线存储、SSE 管理器、分析桥
- Dashboard、ChartView、AgentChat、AgentPipeline
- 全部现有文档

MCP 是**纯增量**的 —— 它通过标准协议暴露现有基础设施，不修改任何现有数据流。

---

## 附录：快速参考

### FastMCP 工具模式

```typescript
server.addTool({
  name: "tool_name",              // snake_case
  description: "What it does",
  parameters: z.object({ ... }),  // Zod 模式
  execute: async (args) => {      // 返回字符串或内容数组
    return { content: [{ type: "text", text: result }] };
  },
});
```

### FastMCP 资源模式

```typescript
server.addResource({
  uri: new ResourceTemplate("protocol://{param1}/{param2}"),
  name: "Resource Name",
  description: "What it provides",
  mimeType: "application/json",
  async load(uri, params) {
    return { text: JSON.stringify(data) };
  },
});
```

### Claude Desktop 配置

```json
{
  "mcpServers": {
    "smc-pulse-predict": {
      "type": "http",
      "url": "http://localhost:8080/api/mcp"
    }
  }
}
```

### Cursor / Claude Code 配置

```json
{
  "mcpServers": {
    "smc-pulse-predict": {
      "url": "http://localhost:8080/api/mcp",
      "transport": "http"
    }
  }
}
```
