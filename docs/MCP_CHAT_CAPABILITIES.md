# MCP 聊天 —— 完整能力参考

> **日期：** 2026-06-30
> **状态：** ✅ 已完成并验证
> **框架：** FastMCP v4.3.2
> **模型：** DeepSeek V4 Pro（Fireworks AI）
> **相关：** [`MCP_TIER3_IMPLEMENTATION.md`](../MCP_TIER3_IMPLEMENTATION.md) | [`MCP_EXPLORATION_REPORT.md`](../MCP_EXPLORATION_REPORT.md)

---

## 架构

```
前端（AgentChat.tsx）                        后端（agents-mcp.ts）
┌─────────────────────────┐                ┌──────────────────────────────┐
│ MCP 开关（默认开启）      │─── POST ──────▶│ POST /api/agents/ask-mcp    │
│ 仪表盘上下文             │  {question,    │                              │
│ （品种、周期、价格）      │   history,     │ buildMcpSystemPrompt(ctx)    │
│ 工具调用卡片             │   context}     │   ↓                          │
│ （扳手图标、加载动画、    │                │ Fireworks AI（DeepSeek V4）  │
│  绿色"完成"徽标）         │◀──── SSE ─────│   ↓                          │
└─────────────────────────┘                │ 智能体循环（最多 3 轮）       │
                                           │   → AI 调用工具              │
                                           │   → 工具注册表执行           │
                                           │   → 结果回传给 AI            │
                                           │   → AI 综合回答              │
                                           └──────────────────────────────┘
```

### SSE 协议

| 事件 | 方向 | 说明 |
|---|---|---|
| `{ content: "..." }` | 服务端 → 浏览器 | AI 回答的 token 增量 |
| `{ tool_start: "name" }` | 服务端 → 浏览器 | 工具调用开始 |
| `{ tool_result: "name", content: "..." }` | 服务端 → 浏览器 | 工具执行结果（前 200 字符） |
| `{ done: true }` | 服务端 → 浏览器 | 智能体循环结束 |

---

## 11 个分析工具

每个工具都从 WebSocket 管线读取**实时数据**（加密货币走 Binance，外汇走 Finnhub WS + Yahoo REST）。没有过期数据，没有猜测。

### 结构与方向偏好

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `analyze_structure` | 检测摆动点（HH/HL/LH/LL）、BOS/CHoCH 突破、趋势方向、偏好、市场阶段 | `trend`、`bias`、`confidence`（0-1）、`phase`（吸筹/操纵/扩张/派发/延续）、`pivots[]`、`breaks[]`、`narrative`、`evidence[]` |
| `get_daily_bias` | 在日线上用结构优先检测计算高周期偏好，SMA(20) 兜底 | `bias`、`strength`（0-1）、`consecutiveDays`、`referencedSwing`、`evidence[]` |
| `scan_all_timeframes` | 对全部 7 个周期（M1→W1）运行完整 SMC 分析 | 各周期：`bias`、`confidence`，以及一致性汇总 |

### 流动性与订单流

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `analyze_liquidity` | 从摆动点扫描 BSL/SSL 池、EQH/EQL 聚集区。按触碰次数、时段、扫荡概率评分 | `nearestBSL`（价格、评分、扫荡概率）、`nearestSSL`（价格、评分、扫荡概率）、`activePools[]`（9+ 个池，含类型、价格、触碰次数、时段、是否已扫） |
| `analyze_order_blocks` | 检测机构 OB 与破坏块 —— 位移之前最后一根反向 K 线。置信度按偏好一致性、FVG 共振、消耗状态、位移强度评分 | `activeOBs[]`（类型、近端→远端范围、置信度 0-1、isBreaker、hasFvg、factors[]） |
| `get_draw_targets` | 按就近度、偏好一致性、共振程度排序流动性目标。综合流动性 + OB + FVG 数据 | `targets[]`（类型、价格、方向、评分、标签、evidence[]）—— 前 5 名排序 |

### 价格行为

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `analyze_fvg` | 检测三 K 线失衡缺口。跟踪回补比例（0-1），识别反向缺口 | `gaps[]`（类型、顶部、底部、fillFraction、isInversion） |
| `analyze_pd_array` | 利用近期时段 + 摆动区间确定交易区间、均衡位以及溢价/折价区域 | `currentBias`（溢价/折价/均衡）、`equilibrium`、`zones[]`、`dealingRange` |

### 多品种

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `detect_smt` | 检测聪明钱工具（SMT）背离 —— 相关品种形成相反的高/低点。需要主品种 + 关联品种 | `detected`（布尔）、`type`（看涨/看跌）、`confidence`（0-1） |

### 复合与原始数据

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `build_full_report` | 一次调用运行全部 8 个 SMC 维度，返回完整 `SmcReport` | 含结构、流动性、OB、FVG、PD 阵列、日线偏好、SMT、目标位的完整嵌套报告 |
| `get_live_candles` | 返回实时 WebSocket 管线的原始 OHLCV。包含历史回补（最多 300 根）+ 当前未收盘 K 线 | `candles[]`（time、open、high、low、close、volume） |

---

## 支持的市场

| 市场 | 品种 | 数据源 |
|---|---|---|
| **加密货币** | BTCUSDT、ETHUSDT、SOLUSDT、BNBUSDT、XRPUSDT、ADAUSDT、DOGEUSDT、AVAXUSDT、DOTUSDT、LINKUSDT | Binance WebSocket（实时 tick + kline） |
| **外汇** | EURUSD=X、GBPUSD=X、USDJPY=X、AUDUSD=X、USDCAD=X、USDCHF=X、NZDUSD=X、EURJPY=X、GBPJPY=X、XAUUSD=X（黄金） | Finnhub WS（1m tick）+ Yahoo REST（所有周期） |

## 支持的周期

两个市场均支持全部 7 个周期：**1m、5m、15m、1h、4h、1d、1w**

---

## MCP 资源（供外部 MCP 客户端）

| URI | 说明 |
|---|---|
| `smc://candles/{market}/{symbol}/{timeframe}` | 实时 OHLCV K 线，所有参数自动补全 |
| `smc://status` | 实时系统状态：SSE 客户端、K 线存储统计、活跃品种 |

## MCP 提示词模板

`smc-analysis` —— 可复用的 6 步 ICT/SMC 分析提示词，指示 AI：

1. 调用 `analyze_structure` —— 判断谁在掌控市场、偏好、置信度、阶段
2. 调用 `analyze_liquidity` —— 识别 BSL/SSL，哪个更可能被猎杀
3. 调用 `analyze_order_blocks` —— 注意价格附近未消耗的 OB 和破坏块
4. 调用 `analyze_fvg` —— 识别等待回补的未回补缺口
5. 调用 `get_daily_bias` —— 检查高周期偏好一致性
6. 综合 —— 最高概率目标、确认信号、失效条件

接受 `symbol`（必填）和 `timeframe`（可选，默认 4h）。

---

## 仪表盘上下文感知

当 `AgentChat` 组件已加载报告（用户正在仪表盘查看某个市场）时，聊天**自动知道**：

| 传入的上下文 | 示例 |
|---|---|
| `symbol` | BTCUSDT |
| `timeframe` | 4h |
| `currentPrice` | 58,294 |

这意味着：

- *"机构仓位在什么位置？"* → AI 默认使用当前品种/周期，立即调用工具
- *"偏好是什么？"* → 无需用户说明即可分析当前查看的品种
- *"和 ETH 对比一下"* → 可以交叉引用，同时保持当前品种为主品种

**没有上下文时**（如尚未加载报告），AI 会询问品种/周期 —— 优雅降级。

---

## 智能体循环行为

| 属性 | 取值 |
|---|---|
| 最大工具调用轮数 | 3（防止无限循环） |
| 每轮最大 token | 4,096 |
| 工具执行延迟 | < 50ms（直接函数调用，无 IPC） |
| 并行工具调用 | 支持 —— AI 可在一轮内批量调用 5+ 个工具 |
| 错误处理 | 按工具处理：错误返回 `{ error: "..." }`，AI 可重试或使用兜底 |
| 数据新鲜度 | 来自 WebSocket 管线的实时数据（加密货币 < 100ms，外汇 1m 经 Finnhub WS < 1s） |

---

## 系统提示词设计（下为示例，实际代码发送英文版）

```
关键规则：
1. 先调用工具 —— 不要解释你的计划，直接做。
2. 如果某个工具返回的数据不足，立刻尝试另一个周期，
   不要叙述你的兜底计划。
3. 当你需要多个数据点（偏好 + 流动性 + 目标）时，
   在一轮并行批量中调用所有需要的工具。
4. 只有在拿到数据之后，才描述你的分析思路。

始终引用工具结果中的具体价位。不要给出
财务建议或买卖信号。用 3-6 句话综合。
```

---

## Token 效率

| 场景 | 经典端点 | MCP 端点 | 节省 |
|---|---|---|---|
| "结构如何？" | 约 3,000 token | 约 1,000 token | **3×** |
| "流动性在哪？" | 约 3,000 token | 约 800 token | **3.75×** |
| 多工具链 | 不可能 | 约 3,000 token | **新能力** |
| "跨 2 个周期分析" | 不可能 | 约 2,000 token | **新能力** |
| 5 轮对话 | 约 15,000 token（5 × 3K） | 约 3,000 token（工具 + 综合） | **5×** |

---

## 前端交互

| 功能 | 详情 |
|---|---|
| **MCP 开关** | AgentChat 顶栏的绿色开关 —— 默认开启 |
| **工具调用卡片** | 内联卡片，显示带扳手图标的工具名，运行中显示加载动画，完成后显示绿色"完成"徽标 + 结果预览（前 200 字符） |
| **流式** | AI 回答文本逐 token SSE 流式输出；工具生命周期为独立事件 |
| **经典兜底** | 关闭开关 → 使用包含完整 SmcReport 的 3K token 单体提示词（原有行为，未改动） |
| **推荐问题** | 6 个预置问题（无论开关状态都可提问） |

---

## 关键文件

| 文件 | 用途 |
|---|---|
| `artifacts/api-server/src/routes/agents-mcp.ts` | 带工具调用循环的 MCP 智能体端点 |
| `artifacts/api-server/src/lib/mcp/tool-registry.ts` | 直接函数注册表（工具名 → 执行函数） |
| `artifacts/api-server/src/lib/mcp/tools/*.ts` | 11 个 SMC 分析工具实现 |
| `artifacts/api-server/src/lib/mcp/resources/*.ts` | 2 个 MCP 资源（K 线、状态） |
| `artifacts/api-server/src/lib/mcp/prompts/*.ts` | 1 个 MCP 提示词模板（smc-analysis） |
| `artifacts/api-server/src/lib/mcp/server.ts` | FastMCP 服务工厂 |
| `artifacts/liquidity-hunter/src/components/AgentChat.tsx` | 带 MCP 开关、工具调用卡片、仪表盘上下文的前端 |
| `artifacts/liquidity-hunter/src/lib/api.ts` | 含 `askAgentsMcp()` 和 SSE 事件类型的 API 客户端 |

---

## 局限与设计选择

- **不执行交易** —— 只读分析。不下单、不访问账户。
- **不给财务建议** —— 系统提示词明确禁止给出买卖信号。
- **最多 3 轮** —— 防止失控循环。AI 必须在 3 轮工具调用内完成综合。
- **仅 DeepSeek V4 Pro** —— 通过 Fireworks AI 使用单一模型。多提供商支持是后续阶段。
- **仅内存** —— 不跨会话持久化聊天历史。工具结果只存在于本次请求作用域。
- **不支持 Pine Script** —— 只做 SMC 分析。不提供传统指标（RSI、MACD）。
- **20 个加密货币 + 外汇品种** —— 这是支持的品种集合。任意其他品种没有 WebSocket 数据。

---

## 后续阶段

| 阶段 | 范围 |
|---|---|
| **阶段 4：多提供商** | 支持 Claude、GPT、Llama —— 提供商无关的工具调用 |
| **阶段 5：动作** | 价格提醒、形态回测、交易日志 |
| **阶段 6：外部 MCP** | 完整的 FastMCP HTTP 传输，用于 Claude Desktop / Cursor 集成 |
