# SMC Pulse Predict — Liquidity Hunter

**AMD x LabLab.ai 黑客松 —— "Build Across the AI Stack"**

> 面向评委的单页路演文档。分步运行说明见 [`DEMO.md`](./DEMO.md)。
> 完整架构见 [`ARCHITECTURE.md`](./ARCHITECTURE.md) 与 [`BACKEND.md`](./BACKEND.md)。
> AMD/MI300X 相关内容见 [`AMD_INFRASTRUCTURE.md`](./AMD_INFRASTRUCTURE.md)。

---

## 问题

大多数散户交易者亏钱，是因为他们看图表的方式是错的。机构不是在支撑位买入、在阻力位卖出 —— 它们**猎杀流动性**、制造失衡、把价格推向均衡区。**ICT / Smart Money Concepts（SMC，聪明钱概念）** 方法论正是描述这一点，但手工跨多个周期分析，一个受过训练的分析师每个品种要花 30–60 分钟 —— 而且每根 K 线收盘都要重做一遍。

## 解决方案

一个自动化的 SMC 分析师：接收实时 OHLCV 数据，确定性地运行完整 ICT 方法论，并让由 **Gemma 4** 驱动的 AI 智能体用通俗语言解释机构叙事 —— 每根 K 线收盘实时更新。加密货币与外汇，7 个周期同时覆盖，数秒完成。

## 架构（3 层）

1. **确定性 SMC 引擎**（`artifacts/api-server/src/lib/smc/*`）—— 8 个真实模块：市场结构（摆动点 → BOS/CHoCH → 阶段）、流动性池（BSL/SSL/EQH/EQL，含时段加权扫荡概率）、订单块、公允价值缺口、溢价/折价阵列、日线偏好、SMT 背离，以及把流动性目标 + 市场叙事组装起来的报告构建器。这是锚定层 —— 这里不可能出现幻觉。
2. **实时管线** —— Binance WebSocket → 内存 K 线存储（EventEmitter）→ 分析桥（每根 K 线收盘重建 SMC 报告）→ SSE 推送到浏览器。仪表盘无需 REST 往返即可实时更新。
3. **运行在 AMD MI300X 上的智能体 AI 层** —— 多提供商大模型抽象把三个智能体入口路由到 MI300X 上自托管的 **vLLM + Gemma 4 26B**：流式问答分析师、4 阶段分析流水线，以及通过 Gemma 原生函数调用从 11 个 SMC 工具中自主选择的 **MCP 工具调用智能体**。

## 已真正落地（已交付、可运行）

- ✅ 实时 SMC 仪表盘 —— 真实的 Binance WS K 线、lightweight-charts v5 画布上的真实 SMC 标注（OB/FVG/BOS-CHoCH/PD 阵列/时段色带/SMT）
- ✅ 实时 SSE 管线 —— K 线收盘重建报告并推送到浏览器
- ✅ AI 市场简报 —— 流式输出当前报告的结构化解读，支持追问对话
- ✅ MCP 工具调用智能体 —— 真正的多轮循环（最多 3 轮）、11 个工具、双通道（面向外部客户端的 FastMCP 服务 + 内部注册表）
- ✅ 4 阶段分析流水线（结构 → 流动性 → FVG → 共振），其中共振智能体综合前三个的**实际输出**
- ✅ 交易生命周期 —— 信号生成 → Postgres 台账 → 绩效矩阵（各形态的胜率 / 夏普 / 盈亏比）→ 自动结算守护进程
- ✅ 券商抽象 —— Alpaca 模拟盘交易 + 基于文件的 MockBroker，带 REVIEW/LIVE 模式门控（LIVE 需要显式的 `confirm: "LIVE"`）
- ✅ 回测器 —— 滑动窗口，在 Yahoo Finance 历史数据上运行真实 SMC 引擎
- ✅ 所有 JSON 响应启用 gzip 压缩（SSE 除外，以保持 token 流式推送）
- ✅ 无数据库 / 无密钥时的优雅降级 —— 没有 Postgres 或大模型密钥也能启动并演示（AI 接口返回"未配置"而非崩溃）

## AMD 集成

- **硬件：** AMD Instinct MI300X（192 GB HBM3）、ROCm、`vllm/vllm-openai-rocm`
- **模型：** `google/gemma-4-26B-A4B-it`，支持原生工具调用（`--tool-call-parser gemma4 --reasoning-parser gemma4 --enable-auto-tool-choice`）
- **部署：** `deploy/amd-developer-cloud/docker-compose.yml` —— vllm + api + db + frontend，GPU 设备透传，重启后权重缓存保留
- **成本：** 自托管推理 → **无按 token 计费的 API 账单**（Fireworks 仅保留为通过一个环境变量启用的可选兜底）
- **状态：** vLLM/ROCm 栈与提供商路由**已配置就绪**；在真实 AMD Developer Cloud 虚拟机上运行是剩余的检查项（`README.md` 中如实标为 `[ ]`）

## 下一步（已定范围，尚未开发）

**视觉语言图表分析**扩展（赛道 3）：图表截图 → MI300X 上的多模态模型 → 结构化 SMC 解读，与确定性引擎结果对比以达成共识。这在 `AMD_INFRASTRUCTURE.md` §3 中记录为**计划中的未来工作** —— 不在本次提交范围内。
完整的黑客松后续计划见 [`ROADMAP.md`](./ROADMAP.md)（DuckDB 分析拆分、异步回测队列、先测量后定规格）。

## 为什么契合本次黑客松

- **有意义地使用 MI300X** —— 本地 Gemma 4 推理真正驱动了智能体层，而不是配置好闲置
- **智能体（赛道 1）** —— 真实的多轮 MCP 工具调用，而非单轮提示词
- **开源技术栈** —— Express、Drizzle、vLLM、lightweight-charts、shadcn/ui
- **诚实** —— 声明与代码一致；愿景功能明确标注为计划中
