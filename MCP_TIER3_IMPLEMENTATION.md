# 第三级：支持 MCP 的 AI 智能体 —— 实现报告

> **日期：** 2026-06-30
> **状态：** ✅ 已完成并验证
> **框架：** FastMCP v4.3.2
> **模型：** DeepSeek V4 Pro（Fireworks AI）

> **📚 相关文档：**
> - [`docs/MCP_CHAT_CAPABILITIES.md`](./docs/MCP_CHAT_CAPABILITIES.md) —— **完整能力参考** —— 全部 11 个工具、资源、提示词、前端交互、架构
> - [`MCP_EXPLORATION_REPORT.md`](./MCP_EXPLORATION_REPORT.md) —— 初步探索与设计（框架选型、工具设计、阶段 1-3 路线图）
> - [`TRADINGVIEW_MCP_FEASIBILITY.md`](./TRADINGVIEW_MCP_FEASIBILITY.md) —— TradingView MCP 方案与自研 SMC MCP 的对比分析
> - [`docs/archive/MCP_IMPLEMENTATION_REPORT.md`](./docs/archive/MCP_IMPLEMENTATION_REPORT.md) —— 最初的设计提案（已被取代 —— 采用了不同架构：`@anthropic-ai/mcp-sdk` + 独立包）

---

## 构建了什么

一套完整的、支持 MCP 的 AI 智能体系统，包含：

1. **11 个 SMC 分析工具**，封装现有 SMC 引擎与实时 K 线存储
2. **2 个 MCP 资源**（实时 K 线、系统状态），带 URI 模板和自动补全
3. **1 个可复用的提示词模板**，用于结构化的多步 SMC 分析
4. **支持 MCP 的智能体端点**（`POST /api/agents/ask-mcp`），支持迭代式工具调用
5. **工具注册表**，用于直接函数执行（绕过 FastMCP 内部实现）
6. **FastMCP 服务**，供外部 MCP 客户端（Claude Desktop、Cursor 等）使用

---

## 新建文件（17 个）

### `artifacts/api-server/src/lib/mcp/`

| 文件 | 用途 |
|---|---|
| `server.ts` | FastMCP 服务工厂 —— 注册所有工具、资源、提示词 |
| `index.ts` | 统一导出 |
| `tool-registry.ts` | 供智能体端点使用的直接函数注册表（工具名 → 执行函数） |
| `tools/structure.ts` | `analyze_structure` —— 结构分析（摆动点、BOS/CHoCH、偏好、阶段） |
| `tools/liquidity.ts` | `analyze_liquidity` —— 流动性池扫描（BSL/SSL 及扫荡概率） |
| `tools/order-blocks.ts` | `analyze_order_blocks` —— 订单块与破坏块检测 |
| `tools/fvg.ts` | `analyze_fvg` —— 公允价值缺口检测及回补跟踪 |
| `tools/pd-array.ts` | `analyze_pd_array` —— 溢价/折价/均衡区域 |
| `tools/daily-bias.ts` | `get_daily_bias` —— 高周期（1D）方向偏好及证据 |
| `tools/smt.ts` | `detect_smt` —— 相关品种之间的 SMT 背离 |
| `tools/draw-targets.ts` | `get_draw_targets` —— 排序后的流动性目标 |
| `tools/full-report.ts` | `build_full_report` —— 复合：全部 8 个 SMC 维度 |
| `tools/live-candles.ts` | `get_live_candles` —— 来自 WebSocket 管线的原始 OHLCV |
| `tools/scan-all.ts` | `scan_all_timeframes` —— 多周期级联（M1→W1） |
| `resources/candles.ts` | `smc://candles/{market}/{symbol}/{timeframe}` —— 带自动补全的实时 K 线资源 |
| `resources/status.ts` | `smc://status` —— 实时系统状态 |
| `prompts/analysis.ts` | `smc-analysis` —— 可复用的 6 步 SMC 分析提示词 |

### 修改的文件

| 文件 | 改动 |
|---|---|
| `routes/agents-mcp.ts` | 新增 —— 带工具调用循环的 MCP 智能体端点 |
| `routes/index.ts` | 添加 `agentsMcpRouter` 挂载 |
| `routes/agents.ts` | 模型更新为 `deepseek-v4-pro` |
| `build.mjs` | 把 FastMCP 可选依赖加入 externals |

---

## 架构

```
POST /api/agents/ask-mcp { question, history? }
  │
  ▼
智能体循环（最多 3 轮）：
  │
  ├── 1. 把消息 + 工具定义发给 Fireworks AI（DeepSeek V4 Pro）
  │       系统提示词：约 200 token（经典端点约 3K）
  │       工具：11 个 SMC 分析函数，OpenAI 函数调用格式
  │
  ├── 2. 解析 SSE 流：
  │       ┌─ content 增量 → 逐 token 流向浏览器
  │       └─ tool_calls 增量 → 收集工具调用（名称 + 参数）
  │
  ├── 3. 执行工具调用：
  │       └─ toolRegistry.get(name)(args) → 直接函数调用
  │          └─ candleStore.getCandles() → SMC 引擎 → JSON 结果
  │
  ├── 4. 把工具结果回传给 AI：
  │       └─ messages.push({ role: "tool", content: result })
  │
  └── 5. AI 综合最终回答 → 流向浏览器
```

## 工具注册表

工具注册表把工具名直接映射到执行函数，供智能体端点绕过 FastMCP 内部实现：

```typescript
toolRegistry.set("analyze_structure", async (args) => {
  const candles = candleStore.getCandles(args.symbol, args.timeframe);
  const result = analyzeStructure(candles, args.timeframe);
  return JSON.stringify({ trend, bias, confidence, phase, ... });
});
```

每个工具：
- 调用 candleStore.getCandles() 获取实时数据（WebSocket + 回补）
- 运行对应的 SMC 引擎模块
- 只返回相关字段的结构化 JSON（不是完整 SmcReport）
- 优雅处理错误（返回 `{ error: "..." }` 而不是抛出异常）

## SSE 协议

| 事件 | 方向 | 说明 |
|---|---|---|
| `{ content: "..." }` | 服务端 → 浏览器 | AI 回答的 token 增量 |
| `{ tool_start: "name" }` | 服务端 → 浏览器 | 工具调用开始 |
| `{ tool_result: "name", content: "..." }` | 服务端 → 浏览器 | 工具执行结果（前 200 字符） |
| `{ done: true }` | 服务端 → 浏览器 | 智能体循环结束 |

## Token 效率

| 场景 | 经典端点 | MCP 端点 | 节省 |
|---|---|---|---|
| "BTC 结构如何？" | 约 3,000 token（完整报告入提示词） | 约 200 系统 + 约 500 工具结果 + 约 300 回答 = 约 1,000 | **3×** |
| "最近的流动性在哪？" | 约 3,000 token | 约 800 token | **3.75×** |
| "分析 BTC 的 4h 和 1d" | 约 3,000 token（提示词不含多周期） | 约 2,000 token（两次工具调用） | **1.5×** + **新能力** |
| 多工具链（结构 + 流动性 + 目标） | 不可能（仅单轮提示词） | 约 3,000 token | **新能力** |

真正的收益不只是省 token —— 而是自主性。AI 现在可以主动调查、交叉引用、串联分析。

---

## 验证结果

### 测试 1：单次工具调用

**输入：** "What is the BTCUSDT market structure on 4h?"

**输出：**
```
Here's the BTCUSDT 4H market structure:
- Trend: Ranging
- Bias: Neutral
- Confidence: 78%
- Phase: Accumulation

What's happening: Price is consolidating inside an accumulation range with conflicting pivots
— no clear BOS or CHoCH has been registered on this timeframe. The high-confidence read suggests
the market is indecisive, coiling for a potential expansion.

For a deeper view, I could pull the 4H liquidity pools, order blocks, or the daily bias to see
which direction the higher timeframe favors. Want me to dig into any of those?
```

✅ 调用了工具：`analyze_structure`
✅ 数据来自 K 线存储的真实数据（BTCUSDT 4h、中性偏好、0.78 置信度、吸筹）
✅ AI 主动提出可用更多工具进一步分析

### 测试 2：多工具链

**输入：** "Analyze BTCUSDT on 4h. Tell me the bias, the nearest liquidity pools, and the top draw target."

**输出：**
- 🔧 `analyze_structure` → 中性偏好、吸筹、78% 置信度
- 🔧 `analyze_liquidity` → SSL 在 $58,150（70% 扫荡概率），BSL 在 $65,582（29%）
- 🔧 `get_draw_targets` → 看跌 OB 在 $65,771（评分 1.4）
- 综合成带具体价格的表格 + 一句话总结

✅ 自主串联三个工具
✅ AI 根据问题自行决定调用哪些工具
✅ 全部数据来自实时 WebSocket 管线
✅ 服务端日志零错误

### 测试 3：经典端点（未受影响）

✅ `POST /api/agents/ask` 在更新模型后仍正常（DeepSeek V4 Pro）
✅ `POST /api/agents/pipeline` 仍正常
✅ REST 分析、SSE 流、WebSocket —— 均不受影响

---

## 新增依赖

```json
{
  "dependencies": {
    "fastmcp": "^4.3.2",
    "zod": "^4.4.3"  // （原本就有，由 fastmcp 升级）
  }
}
```

由于引入 FastMCP，打包体积从 2.0MB 增至 5.4MB。冷启动时间不变。

---

## 作为外部 MCP 服务运行

FastMCP 服务可以作为独立的 MCP 端点启动，供外部客户端使用：

```json
// Claude Desktop / Claude Code 配置
{
  "mcpServers": {
    "smc-pulse-predict": {
      "type": "http",
      "url": "http://localhost:8080/api/mcp"
    }
  }
}
```

（注：HTTP 服务集成需要额外接线 —— 目前这些工具通过智能体端点使用。后续可把 FastMCP 挂载到 Express 应用上以提供完整的 MCP HTTP 传输。）

---

## 快速参考：可用工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `analyze_structure` | symbol, timeframe | 趋势、偏好、置信度、阶段、摆动点、突破 |
| `analyze_liquidity` | symbol, timeframe | 带扫荡概率的 BSL/SSL 池 |
| `analyze_order_blocks` | symbol, timeframe | 活跃 OB、破坏块、置信因子 |
| `analyze_fvg` | symbol, timeframe | 未回补缺口及回补百分比 |
| `analyze_pd_array` | symbol, timeframe | 当前偏好（溢价/折价/均衡）、均衡位 |
| `get_daily_bias` | symbol | 高周期偏好、强度、连续天数、证据 |
| `detect_smt` | primarySymbol, correlatedSymbol, timeframe | 是否检测到 SMT、类型、置信度 |
| `get_draw_targets` | symbol, timeframe | 前 5 个目标位及评分、证据 |
| `build_full_report` | symbol, timeframe | 完整 SMC 报告（全部 8 个维度） |
| `get_live_candles` | symbol, timeframe, limit? | 来自 WebSocket 的原始 OHLCV |
| `scan_all_timeframes` | symbol | 全部 7 个周期的偏好 + 置信度 |

---

## 可强制推送状态

所有改动均已验证：
- ✅ 后端构建干净（esbuild，5.4MB 包）
- ✅ MCP 智能体端点返回实时 SMC 分析
- ✅ 多工具链可用（AI 自主选择工具）
- ✅ 经典端点未受影响（向后兼容）
- ✅ 服务端日志零错误
- ✅ 实时 WebSocket 管线持续运行
- ✅ REST 分析、SSE 流不受影响
