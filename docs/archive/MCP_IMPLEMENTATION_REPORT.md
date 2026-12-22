# MCP 实现报告 —— SMC Pulse Predict（Liquidity Hunter）

> **日期：** 2026-06-30
> **范围：** 全项目分析与 MCP 集成路线图
> **目标：** 通过 Model Context Protocol 让平台更可靠、更具智能体能力、更能执行动作

---

## 目录

1. [摘要](#1-摘要)
2. [当前架构评估](#2-当前架构评估)
3. [MCP 为项目带来什么](#3-mcp-为项目带来什么)
4. [MCP 服务设计 —— 三层架构](#4-mcp-服务设计--三层架构)
5. [第 1 层：SMC 分析工具（高优先级）](#5-第-1-层smc-分析工具高优先级)
6. [第 2 层：行情数据资源（中优先级）](#6-第-2-层行情数据资源中优先级)
7. [第 3 层：动作与提醒工具（较低优先级）](#7-第-3-层动作与提醒工具较低优先级)
8. [通过 MCP 实现可靠性工程](#8-通过-mcp-实现可靠性工程)
9. [实施计划 —— 分阶段推进](#9-实施计划--分阶段推进)
10. [与现有系统的集成](#10-与现有系统的集成)
11. [测试策略](#11-测试策略)
12. [安全考量](#12-安全考量)
13. [从当前 AI 迁移到 MCP 智能体的路径](#13-从当前-ai-迁移到-mcp-智能体的路径)
14. [附录：需要修改的文件清单](#14-附录需要修改的文件清单)

---

## 1. 摘要

SMC Pulse Predict 目前是**单体式 AI 集成**：根据预先算好的 `SmcReport` 构建一个系统提示词，注入每次大模型调用，模型只输出文本。AI 不能执行动作、不能调用工具、不能拉取新数据、不能迭代推理。每次 AI 调用都是无状态、相互隔离的。

**MCP（Model Context Protocol）** 把系统从被动的问答机器变成**智能体分析平台**：

- 大模型可以**把各个 SMC 分析模块当工具调用** —— 在需要时拿到恰好需要的数据，而不是接收一份 50 个字段的预计算报告
- 大模型可以**按需拉取实时行情数据** —— 不再用过期的缓存报告
- 大模型可以**多步推理** —— 先跑结构分析，再根据结构结果有条件地跑流动性分析，再钻取具体的 OB 或 FVG
- 大模型可以**执行动作** —— 设置价格提醒、对比相关品种、扫描全部周期
- 每次工具调用都**有日志、可追踪、可审计** —— 可靠性大幅提升
- 系统**优雅降级** —— 某个工具失败，其他工具照常工作

净效果：AI 从"读一份预先嚼碎的报告并做文字总结"变成**自主分析师**，能用与人类 SMC 交易者相同的工具去调查、交叉引用和推理市场。

---

## 2. 当前架构评估

### 2.1 做得好的地方

| 方面 | 现状 |
|---|---|
| SMC 引擎 | 8 个结构良好、确定性的模块，接口干净 |
| 类型系统 | `types.ts` 中完善的 TypeScript 接口 —— 唯一事实来源 |
| API 设计 | 干净的 REST + SSE 端点，错误处理一致 |
| 缓存 | 60 秒进程内 TTL 缓存 —— 在当前规模下简单有效 |
| AI 锚定 | 系统提示词注入精确价格，消除幻觉 |
| 流式 | SSE 代理模式干净地隔离了客户端与 AI 提供商 |

### 2.2 缺失的部分（与 MCP 相关的缺口）

| 缺口 | 影响 | MCP 的解决方式 |
|---|---|---|
| **无工具调用** | AI 只能生成文本，不能调用函数 | MCP 工具暴露 SMC 模块 |
| **无迭代推理** | AI 拿着预计算数据只有一次机会 | MCP 支持多轮工具调用 |
| **单体式数据注入** | 每次调用都发完整报告（用户只问一个问题也浪费约 3K token） | MCP 资源按需提供数据 |
| **无动作能力** | AI 不能拉数据、设提醒、扫描品种 | 动作类 MCP 工具 |
| **无可观测性** | 工具调用没有日志或追踪 | MCP 服务提供结构化日志 |
| **无优雅降级** | Yahoo Finance 失败则整个分析失败 | MCP 工具可独立失败 |
| **仅 Fireworks AI** | 被锁定在单一提供商 | MCP 与提供商无关 —— 可用于 Claude、GPT 等 |
| **无测试基础设施** | 零自动化测试 | MCP 工具可独立测试 |

### 2.3 当前 AI 流程（供参考）

```
浏览器                      Express 服务                    Fireworks AI
  │                             │                              │
  │ POST /agents/ask            │                              │
  │ {question, report, history} │                              │
  │────────────────────────────►│                              │
  │                             │ buildSystemPrompt(report)    │
  │                             │ POST /chat/completions       │
  │                             │──────────────────────────────►
  │                             │ SSE token 流                 │
  │                             │◄─────────────────────────────│
  │ SSE token 流                │                              │
  │◄────────────────────────────│                              │
```

**关键问题：** `report` 在 AI 看到它之前就已经完全算好了。AI 没有自主权 —— 它无法决定自己需要什么数据，也无法运行额外分析。

---

## 3. MCP 为项目带来什么

### 3.1 概念转变

```
之前（现状）：                        之后（MCP）：
┌──────────────┐                    ┌──────────────────────┐
│  SMC 引擎    │                    │   MCP 服务            │
│  （8 个模块） │                    │   ┌────────────────┐ │
│      │       │                    │   │ 工具（12+）    │ │
│      ▼       │                    │   │ - structure    │ │
│  SmcReport   │──► 系统提示词       │   │ - liquidity    │ │
│  （全部数据） │    （全部数据）     │   │ - orderBlocks  │ │
│      │       │                    │   │ - fvg          │ │
│      ▼       │                    │   │ - pdArray      │ │
│  AI 回答     │                    │   │ - dailyBias    │ │
│  （仅文本）   │                    │   │ - smt          │ │
└──────────────┘                    │   │ - fetchData    │ │
                                    │   │ - setAlert     │ │
                                    │   │ - scanAll      │ │
                                    │   └───────┬────────┘ │
                                    │           │           │
                                    │   ┌───────▼────────┐ │
                                    │   │ 资源（4+）     │ │
                                    │   │ - live prices  │ │
                                    │   │ - reports      │ │
                                    │   │ - symbol lists │ │
                                    │   └───────┬────────┘ │
                                    │           │           │
                                    │   ┌───────▼────────┐ │
                                    │   │ 日志/追踪       │ │
                                    │   └────────────────┘ │
                                    └──────────┬───────────┘
                                               │
                                    ┌──────────▼───────────┐
                                    │  AI（任意提供商）     │
                                    │  按需调用工具，       │
                                    │  迭代推理             │
                                    └──────────────────────┘
```

### 3.2 具体收益

1. **Token 效率：** 不必为每个问题发 3,000 token 的系统提示词，AI 得到极简系统提示词 + 在需要时调用工具拿特定数据。像"BSL 在哪？"这样的问题只需约 200 token 而非 3,000。

2. **迭代推理：** AI 可以先跑结构分析、发现看跌偏好，再专门去拉看跌 OB 和附近的 SSL 池 —— 而不是接收全部预先摊平的数据。

3. **跨品种分析：** AI 可以拉 BTCUSDT 的数据，再根据情况拉 ETHUSDT 做 SMT 背离分析，然后对比 —— 全程自主。

4. **提供商无关：** MCP 工具适用于任何支持工具调用的 AI 提供商（Anthropic、OpenAI、Fireworks）。现有的 `claude-code-proxy` 已经处理 Claude API 格式 —— MCP 是顺理成章的下一层。

5. **可观测性：** 每次工具调用都记录输入、输出、耗时和错误。这让系统可调试、可审计。

6. **可测试性：** 每个 MCP 工具都是契约清晰的独立函数 —— 用夹具数据做单元测试轻而易举。

---

## 4. MCP 服务设计 —— 三层架构

### 4.1 包位置

```
artifacts/mcp-server/          # 新的 monorepo 包
├── package.json               # @smc/mcp-server
├── tsconfig.json
├── build.mjs                  # esbuild 打包（与 api-server 模式一致）
├── src/
│   ├── index.ts               # 入口 —— 启动 stdio 服务
│   ├── server.ts              # McpServer 配置、工具注册
│   ├── tools/                 # 第 1 层：SMC 分析工具
│   │   ├── index.ts           # 重新导出全部工具
│   │   ├── structure.tool.ts  # analyze_structure
│   │   ├── liquidity.tool.ts  # analyze_liquidity
│   │   ├── order-blocks.tool.ts
│   │   ├── fvg.tool.ts
│   │   ├── pd-array.tool.ts
│   │   ├── daily-bias.tool.ts
│   │   ├── smt.tool.ts
│   │   ├── draw-targets.tool.ts
│   │   └── fetch-market-data.tool.ts  # 第 3 层
│   ├── resources/             # 第 2 层：行情数据资源
│   │   ├── index.ts
│   │   ├── candles.resource.ts
│   │   ├── report.resource.ts
│   │   └── symbols.resource.ts
│   ├── actions/               # 第 3 层：动作工具
│   │   ├── index.ts
│   │   ├── scan-all-timeframes.action.ts
│   │   ├── compare-symbols.action.ts
│   │   ├── set-alert.action.ts
│   │   └── backtest-pattern.action.ts
│   ├── lib/                   # 共享工具
│   │   ├── cache.ts           # TTL 缓存（从 routes/analysis.ts 移植）
│   │   ├── logger.ts          # 工具调用结构化日志
│   │   ├── errors.ts          # 工具错误类型
│   │   ├── validation.ts      # 工具输入的 Zod 模式
│   │   └── metrics.ts         # 工具调用耗时/错误指标
│   └── fetchers/              # 行情数据拉取（与 api-server 共享）
│       ├── binance.ts         # 从 api-server 软链
│       └── yahoo.ts           # 从 api-server 软链
└── tests/
    ├── tools/
    │   ├── structure.test.ts
    │   ├── liquidity.test.ts
    │   ├── order-blocks.test.ts
    │   ├── fvg.test.ts
    │   └── ...
    ├── fixtures/
    │   ├── btc-4h-candles.json
    │   ├── eur-usd-1h-candles.json
    │   └── expected-reports.json
    └── integration/
        └── mcp-server.test.ts
```

### 4.2 传输方式

MCP 服务使用 **stdio 传输**（MCP 服务的标准方式）。服务从 stdin 读取 JSON-RPC 消息，向 stdout 写响应。这是最简单、支持最广的传输方式。

```typescript
// src/index.ts
import { StdioServerTransport } from "@anthropic-ai/mcp-sdk/server/stdio.js";
import { createServer } from "./server.js";

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("MCP server fatal:", err);
  process.exit(1);
});
```

### 4.3 工具注册模式

每个工具遵循一致的工厂模式：

```typescript
// src/tools/structure.tool.ts
import { z } from "zod";
import type { McpServer } from "@anthropic-ai/mcp-sdk/server/mcp.js";
import { analyzeStructure } from "../../../api-server/src/lib/smc/structure.js";
import { toolLogger } from "../lib/logger.js";
import { ToolError } from "../lib/errors.js";

export const StructureInput = z.object({
  symbol: z.string().describe("交易品种，如 BTCUSDT"),
  timeframe: z.enum(["1m","5m","15m","1h","4h","1d","1w"]),
  candles: z.array(z.object({
    time: z.number(),
    open: z.number(),
    high: z.number(),
    low: z.number(),
    close: z.number(),
    volume: z.number(),
  })),
});

export function registerStructureTool(server: McpServer) {
  server.tool(
    "analyze_structure",
    "Analyze market structure for a symbol: detect swing pivots (HH/HL/LH/LL), " +
    "BOS/CHoCH breaks, trend direction, bias, confidence score, and ICT market phase " +
    "(accumulation/manipulation/expansion/distribution/continuation).",
    StructureInput.shape,
    async (input) => {
      const start = Date.now();
      try {
        const result = analyzeStructure(input.candles, input.timeframe);
        toolLogger.info("analyze_structure", {
          symbol: input.symbol,
          timeframe: input.timeframe,
          bias: result.bias,
          confidence: result.confidence,
          breaks: result.breaks.length,
          durationMs: Date.now() - start,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        toolLogger.error("analyze_structure", {
          symbol: input.symbol,
          timeframe: input.timeframe,
          error: String(err),
          durationMs: Date.now() - start,
        });
        throw new ToolError(
          `Structure analysis failed for ${input.symbol}: ${err instanceof Error ? err.message : "Unknown error"}`,
          "ANALYSIS_FAILED",
        );
      }
    },
  );
}
```

---

## 5. 第 1 层：SMC 分析工具（高优先级）

这些是**价值最高、风险最低**的 MCP 工具。每个都用一个干净的、经 Zod 校验的接口和结构化日志封装现有的 SMC 引擎模块。

### 5.1 工具目录

| 工具名 | 封装 | 输入 | 输出 | Token 节省 |
|---|---|---|---|---|
| `analyze_structure` | `structure.ts::analyzeStructure()` | symbol, timeframe, candles | StructureResult | 约 800 token（对比完整报告） |
| `analyze_liquidity` | `liquidity.ts::analyzeLiquidity()` | symbol, timeframe, market, candles | LiquidityResult | 约 600 token |
| `analyze_order_blocks` | `order-blocks.ts::analyzeOrderBlocks()` | symbol, candles, fvg[] | OrderBlock[] | 约 500 token |
| `analyze_fvg` | `fvg.ts::analyzeFVG()` | symbol, market, candles | FairValueGap[] | 约 400 token |
| `analyze_pd_array` | `pd-array.ts::analyzePdArray()` | symbol, timeframe, candles | PdArrayResult | 约 350 token |
| `analyze_daily_bias` | `daily-bias.ts::analyzeDailyBias()` | symbol, dailyCandles | DailyBiasResult | 约 300 token |
| `analyze_smt` | `smt.ts::analyzeSMT()` | primarySymbol, corrSymbol, primaryCandles, corrCandles | SmtDivergence | 约 300 token |
| `score_draw_targets` | `report.ts` 目标评分逻辑 | liquidity, orderBlocks, fvg, pdArray, bias, smt | DrawTarget[] | 约 400 token |

**工具总数：** 8
**每个工具新增代码：** 约 60-80 行（封装 + 校验 + 日志）
**核心逻辑复用率：** 100% —— 不改动现有 SMC 模块

### 5.2 为什么拆成独立工具优于单体 `build_report`

当前架构总是运行全部 8 个模块并把所有东西注入提示词。拆成独立工具后：

1. **由 AI 决定分析什么。** 用户只问"结构怎么样？"，就只跑 `analyze_structure` —— 不跑流动性、不跑 FVG。

2. **条件分析链。** AI 可以先跑 `analyze_structure`，发现看跌偏好，再决定跑 `analyze_liquidity` 专门找 SSL，然后跑 `analyze_order_blocks` 只筛看跌 OB。

3. **跨品种推理。** AI 可以先在 BTCUSDT 上跑 `analyze_structure`，发现可能有 SMT 条件，再用 ETHUSDT 跑 `analyze_smt`。

4. **失败可重试。** 如果 `analyze_liquidity` 失败（如 K 线不够），AI 仍能给出有用的结构和 FVG 分析 —— 其他工具不受影响。

### 5.3 同时考虑：`build_full_report` 复合工具

另外提供一个封装完整流水线的便利工具。这适合当前仪表盘的场景（总是需要完整报告），也在 AI 确实需要全部数据时提供一键选项：

```typescript
server.tool(
  "build_full_report",
  "Build a complete SMC report for a symbol across all 8 analysis dimensions. " +
  "Use this when you need the full picture, or use individual analysis tools for targeted queries.",
  {
    symbol: z.string(),
    market: z.enum(["crypto", "forex"]),
    timeframe: z.enum(["1m","5m","15m","1h","4h","1d","1w"]),
    includeSMT: z.boolean().default(false),
    correlatedSymbol: z.string().optional(),
  },
  async (input) => {
    // 拉取 K 线 → 运行全部 8 个模块 → 返回 SmcReport
    // 包含各模块耗时明细以便观测
  },
);
```

---

## 6. 第 2 层：行情数据资源（中优先级）

MCP 资源通过 URI 模板提供**只读数据访问**。适合暴露给 AI 直接引用而无需调用工具的行情数据。

### 6.1 资源目录

| URI 模式 | 说明 | 返回 |
|---|---|---|
| `market://{market}/{symbol}/{timeframe}/candles` | OHLCV K 线数组 | Candle[]（最近 300 根） |
| `market://{market}/{symbol}/{timeframe}/report` | 完整 SMC 报告 | SmcReport JSON |
| `market://{market}/{symbol}/{timeframe}/summary` | 人类可读摘要 | Markdown 文本 |
| `market://symbols/{market}` | 可用品种列表 | Symbol[] 数组 |

### 6.2 资源注册

```typescript
server.resource(
  "market-candles",
  new ResourceTemplate("market://{market}/{symbol}/{timeframe}/candles", {
    list: async () => ({
      resources: [{ uri: "market://crypto/BTCUSDT/4h/candles", name: "BTCUSDT 4h Candles" }],
    }),
  }),
  {
    description: "OHLCV candle data for a symbol and timeframe. Returns up to 300 candles.",
  },
  async (uri, variables) => {
    const { market, symbol, timeframe } = variables;
    const candles = await fetchCandles(symbol, market as Market, timeframe);
    return {
      contents: [{
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(candles),
      }],
    };
  },
);
```

### 6.3 资源 vs 工具 —— 何时用哪个

| 用**资源**当…… | 用**工具**当…… |
|---|---|
| 数据只读且幂等 | 数据需要计算或参数 |
| AI 只需引用已有数据 | AI 需要触发一次分析 |
| 基于 URI 寻址说得通 | 输入校验较复杂 |
| 例："BTC 现在价格多少？" | 例："分析 BTC 的市场结构" |

资源比工具更轻量 —— 没有输入校验开销，纯检索。非常适合仪表盘的自动刷新模式。

---

## 7. 第 3 层：动作与提醒工具（较低优先级）

这些工具让 AI 在分析之外还能**做事情** —— 拉取新数据、对比品种、设置提醒、跨周期扫描。

### 7.1 动作工具目录

| 工具名 | 说明 | 输入 | 输出 |
|---|---|---|---|
| `fetch_market_data` | 从 Binance/Yahoo 拉取最新 OHLCV | symbol, market, timeframe, limit | Candle[] |
| `scan_all_timeframes` | 对全部 7 个周期运行完整报告 | symbol, market | Record\<Timeframe, SmcReport\> |
| `compare_symbols` | 并排的 SMT/背离分析 | symbol1, symbol2, timeframe | ComparisonReport |
| `get_correlated_pairs` | 返回某品种的已知相关品种对 | symbol, market | CorrelatedPair[] |
| `search_historical_pattern` | 在 K 线中搜索特定形态 | symbol, market, pattern, lookback | PatternMatch[] |
| `set_price_alert` | 注册价格提醒（内存） | symbol, price, condition, label | AlertConfirmation |
| `list_alerts` | 列出活跃提醒 | （无） | Alert[] |
| `cancel_alert` | 删除价格提醒 | alertId | SuccessConfirmation |

### 7.2 价格提醒实现（内存）

```typescript
// src/actions/set-alert.action.ts
interface Alert {
  id: string;
  symbol: string;
  price: number;
  condition: "above" | "below" | "crosses";
  label: string;
  createdAt: number;
  triggered: boolean;
  triggeredAt: number | null;
}

const alerts = new Map<string, Alert>();

// 提醒检查器在 MCP 服务中每 10 秒运行一次
// 触发时通过 server.sendLoggingMessage() 发出通知
```

### 7.3 扫描全部周期

这对仪表盘是高价值工具。目前前端要发 7 次独立 API 调用（每个周期一次）。有了 MCP，AI 只需调用一次 `scan_all_timeframes` 就能拿到完整级联：

```typescript
server.tool(
  "scan_all_timeframes",
  "Run full SMC analysis on all 7 timeframes for a symbol. " +
  "Returns the complete multi-timeframe cascade with bias alignment.",
  {
    symbol: z.string(),
    market: z.enum(["crypto", "forex"]),
  },
  async (input) => {
    const timeframes = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"] as const;
    const results: Record<string, unknown> = {};
    const errors: string[] = [];

    for (const tf of timeframes) {
      try {
        const candles = await fetchCandles(input.symbol, input.market, tf);
        const report = buildReport(candles, input.symbol, input.market, tf);
        results[tf] = report;
      } catch (err) {
        errors.push(`${tf}: ${err instanceof Error ? err.message : "Unknown"}`);
        results[tf] = { error: String(err) };
      }
    }

    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          symbol: input.symbol,
          market: input.market,
          timeframes: results,
          errors: errors.length > 0 ? errors : undefined,
        }, null, 2),
      }],
    };
  },
);
```

---

## 8. 通过 MCP 实现可靠性工程

这是 MCP 相对当前架构改进最大的地方。

### 8.1 结构化工具调用日志

每次工具调用都记录：

```typescript
interface ToolCallLog {
  toolName: string;
  callId: string;           // UUID v4
  timestamp: number;        // Unix 毫秒
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  errorCode?: string;
  durationMs: number;
  success: boolean;
  retryCount?: number;
}
```

日志以 Pino 结构化 JSON 写出（与 API 服务相同格式）。这可以支持：
- **调试：** 精确追踪 AI 调用了哪些工具、拿到了什么数据
- **性能监控：** 跟踪哪些工具慢、为什么慢
- **审计：** 每个 AI 动作都有记录 —— 对金融应用至关重要
- **成本追踪：** 统计每个会话的工具调用次数以估算 token 用量

### 8.2 优雅降级

每个工具独立处理失败。MCP 服务用以下方式包裹每次工具调用：

```typescript
function withErrorBoundary<T>(toolName: string, fn: () => Promise<T>): Promise<T> {
  return fn().catch((err) => {
    // 记录错误
    logger.error({ tool: toolName, err }, "Tool execution failed");

    // 返回 AI 能理解并响应的结构化错误
    throw new ToolError(
      `${toolName} failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      classifyError(err),  // "DATA_UNAVAILABLE" | "INVALID_INPUT" | "TIMEOUT" | "INTERNAL"
    );
  });
}
```

AI 收到错误码后可决定如何回应：
- `DATA_UNAVAILABLE` → "行情数据源暂时不可用。我可以分析缓存数据或稍后重试。"
- `INVALID_INPUT` → "无法识别该品种。你是说 BTCUSDT 吗？"
- `TIMEOUT` → "分析超时了。要不要我用更短的回看周期再试一次？"
- `INTERNAL` → "我这边出了点问题。让我换个思路试试。"

### 8.3 退避重试

数据拉取类工具对瞬时故障自动重试：

```typescript
async function fetchWithRetry(
  fn: () => Promise<Candle[]>,
  maxRetries = 3,
): Promise<Candle[]> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === maxRetries) throw err;
      const delay = Math.min(1000 * Math.pow(2, attempt), 8000);
      logger.warn({ attempt, delay, err }, "Retrying fetch");
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw new Error("Unreachable");
}
```

### 8.4 熔断器

对外部 API 调用（Binance、Yahoo），熔断器防止级联故障：

```typescript
class CircuitBreaker {
  private failures = 0;
  private lastFailure = 0;
  private state: "closed" | "open" | "half-open" = "closed";

  async call<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (this.state === "open") {
      if (Date.now() - this.lastFailure > 30_000) {
        this.state = "half-open";
      } else {
        throw new ToolError(`Circuit open for ${name}`, "CIRCUIT_OPEN");
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure();
      throw err;
    }
  }

  private onSuccess() {
    this.failures = 0;
    this.state = "closed";
  }

  private onFailure() {
    this.failures++;
    this.lastFailure = Date.now();
    if (this.failures >= 5) this.state = "open";
  }
}

const circuits = {
  binance: new CircuitBreaker(),
  yahoo: new CircuitBreaker(),
};
```

### 8.5 输入校验（Zod）

每个工具输入在执行前都经过校验。这能及早拦截错误，并给 AI 清晰反馈：

```typescript
// 如果 AI 传了非法周期：
// ❌ 旧方式：analyzeStructure() 运行时崩溃，报错晦涩
// ✅ 新方式：Zod 校验返回结构化错误：
//   "Invalid input: timeframe must be one of 1m,5m,15m,1h,4h,1d,1w"
```

`lib/api-zod` 中（已由 OpenAPI 规范生成）的 Zod 模式可直接复用。

### 8.6 指标采集

```typescript
interface ToolMetrics {
  calls: number;
  successes: number;
  failures: number;
  totalDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  p99DurationMs: number;
  lastError?: string;
  lastErrorTime?: number;
}

// 按工具采集，每 5 分钟通过 server.sendLoggingMessage() 上报一次
```

---

## 9. 实施计划 —— 分阶段推进

### 阶段 1：基础（第 1 周）

**目标：** MCP 服务脚手架 + 2 个核心工具可用 + 测试基础设施

**交付物：**
1. 创建 `artifacts/mcp-server/` 包，带 esbuild 构建管线
2. 配置 `@anthropic-ai/mcp-sdk` 依赖
3. 用工具注册模式实现 `server.ts`
4. 从现有 Pino 模式移植 `toolLogger`
5. 从 `routes/analysis.ts` 移植 `lib/cache.ts`
6. 实现 `analyze_structure` 工具（概念验证）
7. 实现 `analyze_liquidity` 工具
8. 用 BTC 4h 夹具数据编写单元测试
9. 编写集成测试，展示 AI → MCP → 引擎 → AI 流程

**新建文件：** 约 15 个
**修改文件：** `pnpm-workspace.yaml`（加入新包）

### 阶段 2：SMC 工具集（第 2 周）

**目标：** 全部 8 个 SMC 分析工具 + `build_full_report` 复合工具

**交付物：**
1. 实现剩余 6 个 SMC 分析工具
2. 实现 `build_full_report` 复合工具
3. 实现 `fetch_market_data` 动作工具
4. 为数据拉取器加熔断器
5. 加指数退避重试
6. 为所有工具编写基于夹具数据的完整测试
7. 性能基准（对比工具延迟与单体报告）

**新建文件：** 约 10 个
**修改文件：** 无（仅新包内）

### 阶段 3：资源与动作（第 3 周）

**目标：** MCP 资源 + 动作工具 + 可观测性仪表盘

**交付物：**
1. 实现 4 个行情数据资源
2. 实现 `scan_all_timeframes` 动作
3. 实现 `compare_symbols` 动作
4. 实现 `set_price_alert` / `list_alerts` / `cancel_alert`
5. 实现 `get_correlated_pairs`
6. 指标采集与写入文件的结构化日志
7. 工具调用追踪查看器（Express 提供的简单 HTML 页面）

**新建文件：** 约 12 个

### 阶段 4：AI 集成与迁移（第 4 周）

**目标：** 把 MCP 服务接入现有 API + 添加 MCP 智能体端点

**交付物：**
1. 新 Express 路由：`POST /api/agents/mcp` —— 把用户问题交给 MCP 智能体
2. MCP 工具调用的 SSE 流式适配器（在界面中展示工具调用）
3. 更新 `AgentChat.tsx` 显示工具调用
4. 更新 `AgentPipeline.tsx` 使用 MCP 工具替代静态提示词
5. 给仪表盘加 `mcp://` URI 支持
6. 现有用户迁移指南
7. 性能对比：MCP 智能体 vs 当前单体提示词

**修改文件：** `routes/agents.ts`、`AgentChat.tsx`、`AgentPipeline.tsx`、`api.ts`

---

## 10. 与现有系统的集成

### 10.1 与 API 服务共享代码

MCP 服务直接复用 SMC 引擎模块。两个包在同一个 pnpm workspace 中：

```json
// artifacts/mcp-server/package.json
{
  "dependencies": {
    "@smc/api-server": "workspace:*"  // 重新导出 SMC 引擎模块
  }
}
```

或者，把 SMC 引擎抽成 `lib/smc-engine/` 共享包：

```
lib/smc-engine/               # 新的共享包
├── package.json
├── tsconfig.json
├── src/
│   ├── index.ts              # 重新导出全部模块
│   ├── types.ts
│   ├── config.ts
│   ├── structure.ts
│   ├── liquidity.ts
│   ├── order-blocks.ts
│   ├── fvg.ts
│   ├── pd-array.ts
│   ├── daily-bias.ts
│   ├── smt.ts
│   └── report.ts
```

然后 `api-server` 和 `mcp-server` 都依赖 `@smc/engine`。这更干净，但要重构现有导入。

### 10.2 与 claude-code-proxy 集成

现有的 `claude-code-proxy/` 已经把 Claude API 转成 OpenAI。可以扩展它：
1. 接收带 `tools` 定义的 Claude API 请求
2. 把 MCP 工具调用路由到本地 MCP 服务
3. 以 Claude 格式返回 `tool_use` 内容块

这样用户可以通过代理把 Claude Desktop 直接连到 SMC Pulse Predict 的 MCP 服务。

### 10.3 与 Express API 服务集成

MCP 服务作为独立进程运行。Express 服务有两种方式与它通信：

**方案 A：直接导入（Replit 单进程最简单）**
```typescript
// routes/agents.ts —— 新的 MCP 端点
import { createServer } from "../../mcp-server/src/server.js";

router.post("/agents/mcp", async (req, res) => {
  const mcpServer = createServer();
  // 处理 MCP 智能体循环
  // Express 服务直接调用 MCP 服务暴露的同一批工具函数
});
```

**方案 B：子进程（更规范的隔离）**
```typescript
// Express 服务把 MCP 服务作为子进程启动
// 通过 stdio JSON-RPC 通信
import { spawn } from "child_process";

const mcpProcess = spawn("node", ["artifacts/mcp-server/dist/index.js"], {
  stdio: ["pipe", "pipe", "pipe"],
});
```

**建议：** Replit 用方案 A（单进程、更简单），生产用方案 B（进程隔离、独立扩缩容）。

### 10.4 前端集成

前端需要展示工具调用。新增 SSE 事件类型：

```
data: {"type": "tool_start", "tool": "analyze_structure", "input": {"symbol": "BTCUSDT"}}
data: {"type": "tool_progress", "tool": "analyze_structure", "message": "Computing pivots..."}
data: {"type": "tool_result", "tool": "analyze_structure", "output": {...}}
data: {"type": "delta", "content": "BTCUSDT shows a bearish structure..."}
```

`AgentChat.tsx` 组件把工具调用渲染为消息之间的可折叠卡片：

```tsx
function ToolCallCard({ tool, input, output, status }: ToolCallProps) {
  return (
    <div className="tool-call-card">
      <div className="tool-header">
        <WrenchIcon />
        <span>{tool}</span>
        <StatusBadge status={status} />
      </div>
      <Collapsible>
        <div>输入：{JSON.stringify(input)}</div>
        <div>输出：{truncate(JSON.stringify(output), 200)}</div>
      </Collapsible>
    </div>
  );
}
```

---

## 11. 测试策略

### 11.1 测试基础设施

```json
// artifacts/mcp-server/package.json
{
  "scripts": {
    "test": "vitest",
    "test:watch": "vitest --watch",
    "test:coverage": "vitest --coverage"
  },
  "devDependencies": {
    "vitest": "^3.0.0",
    "@anthropic-ai/mcp-sdk": "^1.0.0"
  }
}
```

### 11.2 单元测试 —— SMC 工具

每个工具都有一个基于已知正确夹具数据的测试文件：

```typescript
// tests/tools/structure.test.ts
import { describe, it, expect } from "vitest";
import { analyzeStructure } from "../../src/tools/structure.tool";
import btc4hCandles from "../fixtures/btc-4h-candles.json";

describe("analyze_structure tool", () => {
  it("detects bearish BOS from known BTC 4h data", async () => {
    const result = await analyzeStructure({
      symbol: "BTCUSDT",
      timeframe: "4h",
      candles: btc4hCandles,
    });

    expect(result.bias).toBe("bearish");
    expect(result.confidence).toBeGreaterThan(0.5);
    expect(result.breaks.length).toBeGreaterThan(0);
    expect(result.breaks.some((b) => b.type === "BOS")).toBe(true);
  });

  it("returns valid StructureResult shape", async () => {
    const result = await analyzeStructure({
      symbol: "BTCUSDT",
      timeframe: "4h",
      candles: btc4hCandles,
    });

    expect(result).toMatchObject({
      trend: expect.any(String),
      bias: expect.any(String),
      confidence: expect.any(Number),
      pivots: expect.any(Array),
      breaks: expect.any(Array),
      phase: expect.any(String),
      narrative: expect.any(String),
      evidence: expect.any(Array),
    });
  });

  it("errors on empty candles", async () => {
    await expect(
      analyzeStructure({ symbol: "BTCUSDT", timeframe: "4h", candles: [] }),
    ).rejects.toThrow();
  });
});
```

### 11.3 集成测试 —— 完整 MCP 流程

```typescript
// tests/integration/mcp-server.test.ts
import { Client } from "@anthropic-ai/mcp-sdk/client/index.js";
import { StdioClientTransport } from "@anthropic-ai/mcp-sdk/client/stdio.js";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

describe("MCP server integration", () => {
  let client: Client;

  beforeAll(async () => {
    const transport = new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
    });
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client.close();
  });

  it("lists all tools", async () => {
    const tools = await client.listTools();
    expect(tools.tools.length).toBeGreaterThanOrEqual(8);
    expect(tools.tools.map((t) => t.name)).toContain("analyze_structure");
  });

  it("analyze_structure returns valid data", async () => {
    const result = await client.callTool({
      name: "analyze_structure",
      arguments: {
        symbol: "BTCUSDT",
        timeframe: "4h",
        candles: btc4hCandles,
      },
    });

    expect(result.content[0].type).toBe("text");
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.bias).toBeDefined();
  });
});
```

### 11.4 夹具生成

编写脚本抓取真实行情数据用于测试：

```bash
# scripts/capture-fixtures.sh
# 抓取真实 K 线数据并保存为测试夹具
curl "http://localhost:8080/api/analysis/crypto?symbol=BTCUSDT&timeframe=4h" \
  | jq '.candles' > artifacts/mcp-server/tests/fixtures/btc-4h-candles.json
```

---

## 12. 安全考量

### 12.1 工具调用鉴权

由于 MCP 服务能拉取外部数据（未来还能执行交易），工具调用应当鉴权：

```typescript
// 对敏感工具做简单的 API key 检查
const SENSITIVE_TOOLS = ["set_price_alert", "execute_trade", "place_order"];

function authorizeTool(toolName: string, headers: Record<string, string>): boolean {
  if (!SENSITIVE_TOOLS.includes(toolName)) return true;
  const apiKey = headers["x-api-key"];
  return apiKey === process.env.MCP_API_KEY;
}
```

在当前只读范围内，所有工具无需鉴权都是安全的。

### 12.2 输入净化

所有工具输入都经 Zod 模式校验。此外：

```typescript
// 防止通过品种名做提示词注入
const SYMBOL_PATTERN = /^[A-Z0-9]{2,20}(?:[-\/][A-Z0-9]{2,20})?$/;

function sanitizeSymbol(symbol: string): string {
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new ToolError(`Invalid symbol format: ${symbol}`, "INVALID_INPUT");
  }
  return symbol.toUpperCase();
}
```

### 12.3 限流

按工具限流防止滥用：

```typescript
const rateLimits: Record<string, { windowMs: number; maxCalls: number }> = {
  fetch_market_data: { windowMs: 60_000, maxCalls: 10 },   // 10 次/分
  scan_all_timeframes: { windowMs: 60_000, maxCalls: 5 },   // 5 次/分
  build_full_report: { windowMs: 60_000, maxCalls: 20 },    // 20 次/分
};
```

---

## 13. 从当前 AI 迁移到 MCP 智能体的路径

### 13.1 向后兼容

现有 `/api/agents/ask` 和 `/api/agents/pipeline` 端点保持不变。新的 MCP 端点是增量的：

```
当前端点（不变）：
  POST /api/agents/ask         → 带完整 SmcReport 提示词的 Fireworks AI
  POST /api/agents/pipeline    → 4 智能体顺序流水线

新增端点：
  POST /api/agents/mcp/ask     → MCP 智能体（有工具可用）
  POST /api/agents/mcp/pipeline → MCP 流水线（每个智能体配工具）
```

### 13.2 新的系统提示词

MCP 智能体的系统提示词非常精简 —— 只告诉 AI 它有哪些工具，让它自己决定调用什么（下为内容示例，实际代码发送英文版）：

```
你是拥有市场分析工具的 SMC/ICT 专家分析师。

当用户询问某个市场时，用可用的工具拉取并分析相关数据。
不要猜测 —— 始终调用合适的工具获取真实数据。

可用工具：
- analyze_structure：市场结构分析（摆动点、BOS/CHoCH、偏好）
- analyze_liquidity：流动性池扫描（BSL/SSL）
- analyze_order_blocks：订单块检测
- analyze_fvg：公允价值缺口检测
- analyze_pd_array：溢价/折价区域分析
- analyze_daily_bias：日线周期偏好
- analyze_smt：SMT 背离检测
- build_full_report：完整 SMC 报告（全部模块）
- fetch_market_data：拉取最新 OHLCV 数据
- scan_all_timeframes：多周期级联分析

始终引用工具结果中的具体价位。
不要给出财务建议或买卖信号。
```

约 200 token，对比当前约 3,000 token 的系统提示词 —— **每次请求的固定成本降低 15 倍**。

### 13.3 功能开关

```typescript
// 服务端配置
const USE_MCP = process.env.ENABLE_MCP === "true";

// 前端可在两种模式间切换
const AgentModeToggle = () => (
  <Toggle
    on="MCP（启用工具）"
    off="经典（仅提示词）"
    value={useMCP}
    onChange={setUseMCP}
  />
);
```

---

## 14. 附录：需要修改的文件清单

### 14.1 新建文件（35+）

```
artifacts/mcp-server/
├── package.json
├── tsconfig.json
├── build.mjs
├── README.md
├── src/
│   ├── index.ts
│   ├── server.ts
│   ├── tools/
│   │   ├── index.ts
│   │   ├── structure.tool.ts
│   │   ├── liquidity.tool.ts
│   │   ├── order-blocks.tool.ts
│   │   ├── fvg.tool.ts
│   │   ├── pd-array.tool.ts
│   │   ├── daily-bias.tool.ts
│   │   ├── smt.tool.ts
│   │   ├── draw-targets.tool.ts
│   │   ├── full-report.tool.ts
│   │   ├── fetch-market-data.tool.ts
│   │   ├── scan-all-timeframes.tool.ts
│   │   ├── compare-symbols.tool.ts
│   │   └── set-alert.tool.ts
│   ├── resources/
│   │   ├── index.ts
│   │   ├── candles.resource.ts
│   │   ├── report.resource.ts
│   │   └── symbols.resource.ts
│   ├── lib/
│   │   ├── cache.ts
│   │   ├── logger.ts
│   │   ├── errors.ts
│   │   ├── validation.ts
│   │   ├── metrics.ts
│   │   └── circuit-breaker.ts
│   └── fetchers/
│       ├── binance.ts
│       └── yahoo.ts
└── tests/
    ├── tools/
    │   ├── structure.test.ts
    │   ├── liquidity.test.ts
    │   ├── order-blocks.test.ts
    │   ├── fvg.test.ts
    │   ├── pd-array.test.ts
    │   ├── daily-bias.test.ts
    │   ├── smt.test.ts
    │   └── full-report.test.ts
    ├── fixtures/
    │   ├── btc-4h-candles.json
    │   ├── eth-4h-candles.json
    │   ├── eur-usd-1h-candles.json
    │   └── expected-reports.json
    └── integration/
        └── mcp-server.test.ts
```

### 14.2 修改的文件（8 个）

| 文件 | 改动 |
|---|---|
| `pnpm-workspace.yaml` | 在 packages 中加入 `artifacts/mcp-server` |
| `package.json` | 添加 `mcp:dev`、`mcp:build`、`mcp:test` 脚本 |
| `artifacts/api-server/src/routes/agents.ts` | 添加 `POST /agents/mcp/ask` 与 `/agents/mcp/pipeline` 端点 |
| `artifacts/api-server/src/app.ts` | 挂载新的 MCP 路由 |
| `artifacts/liquidity-hunter/src/components/AgentChat.tsx` | 添加工具调用卡片渲染、MCP 模式开关 |
| `artifacts/liquidity-hunter/src/components/AgentPipeline.tsx` | 添加 MCP 流水线模式 |
| `artifacts/liquidity-hunter/src/lib/api.ts` | 添加 MCP SSE 流解析 |
| `.replit` | 添加 MCP 服务启动命令 |

### 14.3 可选重构

| 重构 | 工作量 | 收益 |
|---|---|---|
| 把 SMC 引擎抽到 `lib/smc-engine/` | 中（2-3 小时） | 干净分离，避免软链 |
| 把 `lib/api-zod` 模式移植为工具输入 | 低（1 小时） | 复用现有 Zod 模式 |
| 给 MCP 服务加 Redis 缓存 | 中（3-4 小时） | 跨进程共享缓存 |
| 加 WebSocket 实时价格流 | 高（1-2 天） | 亚秒级价格更新 |

---

## 影响汇总

| 维度 | 现状 | 用 MCP 后 | 改进 |
|---|---|---|---|
| **每次查询的 AI token 成本** | 固定约 3,000 token | 约 200 token + 按需工具 | 简单查询**降低 15 倍** |
| **AI 自主性** | 仅文本、无状态 | 工具调用、迭代推理 | **新能力** |
| **错误处理** | 单体式：一处失败全盘失败 | 按工具：独立失败 | **优雅降级** |
| **可观测性** | 仅请求级日志 | 按工具的日志 + 追踪 + 指标 | **完整审计轨迹** |
| **可测试性** | 无测试，难以隔离 | 每个工具可独立测试 | **从 0% 到 80%+ 覆盖率** |
| **提供商灵活性** | 仅 Fireworks AI | 任意支持工具调用的大模型 | **无供应商锁定** |
| **新动作** | 无 | 设提醒、扫描全周期、对比品种 | **8 项新能力** |
| **代码复用** | 不适用（新包） | 100% 复用 SMC 引擎模块 | **零逻辑重复** |

---

## 建议的第一步

**从阶段 1 开始，但只做 `analyze_structure` + `analyze_liquidity` 作为概念验证。** 你会得到：

1. 一个可用的、注册规范的工具化 MCP 服务
2. 两个可独立调用的 SMC 工具
3. 结构化日志与错误处理
4. 基于夹具数据的测试套件
5. 可量化的基线：对比 token 用量与回答质量，与当前单体提示词比较

这个 PoC **2-3 天**即可完成，能在投入全部 8 个工具之前验证架构。
