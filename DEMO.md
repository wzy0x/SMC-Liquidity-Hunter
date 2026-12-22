# 演示指南 — SMC Pulse Predict

端到端运行应用的分步说明，用于黑客松演示。
依赖装好后的目标演示准备时间：**2 分钟以内**。

> 应用在缺少配置时会优雅降级 —— **只设置 `PORT`** 也能启动。
> 没有数据库时分析页显示空状态（不会崩溃）；没有大模型密钥时 AI 接口返回"未配置"。
> 所以即使还没接 Postgres 或 vLLM，你也能演示仪表盘 + 图表 + 实时管线。

## 前置条件

- Node.js 22+，pnpm 9（`corepack enable && corepack prepare pnpm@9 --activate`）
- （可选）Postgres 实例 —— 仅用于交易台账 / 绩效矩阵
- （可选）vLLM 服务或 `FIREWORKS_API_KEY` —— 仅用于 AI 智能体

## 1. 配置环境变量

```bash
cp .env.example .env
# 无数据库、无密钥的仪表盘演示用默认值即可。
# 要启用 AI：设置 LLM_PROVIDER + LLM_BASE_URL（或 FIREWORKS_API_KEY）。
# 要启用台账：设置 DATABASE_URL。
```

## 2. 安装 + 构建

```bash
pnpm install
pnpm --filter @workspace/db run build        # 构建 db 包
pnpm --filter @workspace/api-zod run build   # 构建 zod 模式
pnpm --filter @workspace/api-server run build
```

## 3. 启动 API 服务

```bash
pnpm --filter @workspace/api-server run start
# → 服务监听在 http://localhost:3001
# → MCP 服务在 http://localhost:3002/mcp
# → Binance WS 已连接（实时 BTC K 线流）
```

快速检查：

```bash
curl http://localhost:3001/api/healthz     # {"status":"ok"}
curl http://localhost:3001/api/symbols     # gzip 压缩的 JSON
curl http://localhost:3001/api/analysis/crypto?symbol=BTCUSDT&timeframe=1h
```

## 4. 启动前端

```bash
pnpm --filter @workspace/liquidity-hunter run dev
# → http://localhost:5173
```

## 5. 演示流程（3 分钟）

1. 打开 `http://localhost:5173` → **仪表盘**加载实时 BTC 数据，显示脉冲的 **LIVE** 徽标（真实的 Binance WS 价格）。
2. **CRYPTO → BTC/USDT → INTRADAY** → 观察周期级联：H4 定方向、H1 确认、M15 触发。ConfluenceCard 显示有多少周期一致。
3. 点击任意周期卡片 → 打开**情报面板**：市场总览、带证据的日线偏好、流动性地图（BSL/SSL 池）、带置信度的订单块、FVG、PD 阵列、目标位，以及推导出的交易方案（入场/止损/止盈/盈亏比）。
4. 点击 **CHART** → 带 SMC 叠加层的 K 线图，全部绘制在画布上（订单块、FVG 矩形、BOS/CHoCH 线、PD 溢价/折价区域、时段色带、SMT 标记）。
5. **AI 市场简报**（若已配置大模型）→ 流式输出当前报告的结构化解读；在聊天框里追问。
6. 打开**智能体流水线**标签 → 观看 4 个智能体依次流式输出（结构 → 流动性 → FVG → 共振）；共振智能体综合前三个的结果。
7. `/analytics` → 交易台账 + 绩效矩阵（无数据库时为空状态；配置后有种子数据）。实时生成一个信号。
8. `/broker` → 券商状态、账户、REVIEW/LIVE 模式切换（切到 LIVE 需要显式确认）。

## AMD / vLLM 演示（如果你有 MI300X 虚拟机）

```bash
cd deploy/amd-developer-cloud
cp .env.amd .env   # 填写 HF_TOKEN，可选填 FIREWORKS_API_KEY
docker compose up -d
# vllm（MI300X，Gemma 4）→ 健康
# api（LLM_PROVIDER=amd）→ 把智能体推理路由到 vllm:8000
# db、frontend → 健康
```

之后 AI 市场简报和智能体接口就运行在**本地 Gemma 4 推理**上 —— 无任何外部 API 调用。

## 故障排查

| 现象 | 原因 / 解决办法 |
|---|---|
| 仪表盘能加载但 AI 显示"未配置" | 没有大模型密钥且 vLLM 不可达。设置 `FIREWORKS_API_KEY` 或以 `LLM_PROVIDER=amd` 启动 vLLM |
| `/analytics` 显示空状态 | 没有 `DATABASE_URL`。属正常现象 —— 设置后即可写入台账，或运行 `pnpm --filter @workspace/api-server run generate-demo-backtest` 生成演示数据 |
| 没有实时价格 / 没有 "LIVE" 徽标 | Binance WS 端点被屏蔽。服务会自动从 US 回退到全球站；检查网络。外汇始终可用（Yahoo 轮询） |
| 外汇没有 "Pro Chart" 按钮 | TradingView 组件仅支持加密货币；lightweight-charts 的 ChartView 对外汇仍然可用 |
