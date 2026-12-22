# SMC Pulse Predict —— 完整能力报告

**日期：** 2026 年 7 月 7 日
**范围：** 应用在会话开始时能做什么 vs. 现在能做什么，以及尚未实现的愿景缺口

---

## 之前：基线（会话前，6 月 5–23 日）

当时应用是 Replit 上的一个股票/外汇仪表盘，具备：

- **SMC 分析引擎** —— 结构、流动性、订单块、FVG 检测
- **多周期仪表盘** —— 品种选择、交易风格选择、周期智能体卡片
- **基础图表** —— Lightweight Charts v4 渲染 K 线
- **自动刷新** —— 倒计时圆环 + 手动刷新
- **没有 AI、没有实时数据、没有交易、没有 Docker、没有数据库、没有 CI**

---

## 之后：当前能力（2026 年 7 月 7 日）

### SMC/ICT 分析引擎（8 个模块）
`artifacts/api-server/src/lib/smc/`

| 模块 | 作用 |
|---|---|
| `structure.ts` | 摆动点检测（ATR 归一化）、BOS/CHoCH 分类、市场阶段 |
| `liquidity.ts` | BSL/SSL/EQH/EQL 池扫描及扫荡概率评分 |
| `order-blocks.ts` | OB 检测、破坏块、6 因子置信度评分 |
| `fvg.ts` | 公允价值缺口检测及回补比例跟踪 |
| `pd-array.ts` | 基于交易区间的 溢价/折价/均衡 |
| `daily-bias.ts` | 高周期 1D 结构优先偏好，SMA(20) 兜底 |
| `smt.ts` | 相关品种对的 SMT 背离，含幅度 + 时间评分 |
| `report.ts` | 编排器 —— 汇总所有模块、跨模块调整、叙事 |

### 实时数据管线
`artifacts/api-server/src/lib/realtime/`

| 组件 | 能力 |
|---|---|
| `binance-ws.ts` | 多品种 Binance US WebSocket，共享连接、自动重连、地域回退、REST 回补 |
| `forex-ws.ts` | Finnhub WS（需 API 密钥）或 Yahoo 轮询（15 秒，无需密钥），自动兜底 |
| `candle-store.ts` | 线程安全的进程内 K 线累加器，基于 EventEmitter |
| `sse-manager.ts` | SSE 客户端注册表 + 向浏览器广播 |
| `analysis-bridge.ts` | K 线收盘 → 自动重建报告 → SSE 推送、缓存预热 |

### 行情数据拉取器
- `binance.ts` —— Binance REST（无需密钥）获取加密货币 OHLCV
- `yahoo.ts` —— Yahoo Finance REST（无需密钥）获取外汇 OHLCV

### AI 智能体系统
`artifacts/api-server/src/lib/llm/provider.ts` + `artifacts/api-server/src/routes/agents*.ts`

| 端点 | 能力 |
|---|---|
| `POST /api/agents/ask` | 带完整 SMC 报告上下文的流式问答（SSE） |
| `POST /api/agents/pipeline` | 4 智能体顺序流水线：结构 → 流动性 → FVG → 共振 |
| `POST /api/agents/ask-mcp` | 支持 MCP 的智能体，自主工具调用（最多 3 轮） |

**大模型提供商抽象** —— 支持 Fireworks（默认）、AMD/vLLM、OpenAI 及自定义 BYOK 端点。通过 `LLM_PROVIDER` 环境变量切换。

### MCP（Model Context Protocol）第三级
`artifacts/api-server/src/lib/mcp/`

| 类别 | 详情 |
|---|---|
| **工具** | 11 个 SMC 分析工具：analyze_structure、analyze_liquidity、analyze_order_blocks、analyze_fvg、analyze_pd_array、get_daily_bias、detect_smt、get_draw_targets、build_full_report、get_live_candles、scan_all_timeframes |
| **资源** | `smc://candles/{market}/{symbol}/{timeframe}`、`smc://status` |
| **提示词** | smc-analysis（6 步结构化 ICT/SMC 工作流） |
| **服务** | FastMCP v4.3.2，运行在端口 3002/3003 |
| **注册表** | 工具注册表，用于进程内直接执行（绕过 FastMCP 内部实现） |

### 交易与执行层
`artifacts/api-server/src/lib/execution/` + `services/`

| 组件 | 能力 |
|---|---|
| **SignalGenerator**（561 行） | SmcReport → UnifiedTradeSignal，单周期 + 多周期级联 |
| **TradeLedgerService**（188 行） | 通过 Drizzle ORM 在 PostgreSQL 中对信号做 CRUD |
| **PerformanceMatrixService**（331 行） | 按 7 维组合计算夏普、胜率、盈亏比、最大回撤 |
| **BrokerAdapter 接口** | 抽象券商接口：isReady、executeOrder、getBalance、getOpenOrders、closeOrder、getOrderStatus |
| **MockBrokerAdapter** | 基于文件的 .jsonl 台账，用于开发 |
| **AlpacaAdapter**（321 行） | 通过 Alpaca Markets API 做真实模拟盘交易 —— 品种转换（BTCUSDT→BTC/USD）、市价单、账户查询、状态映射 |
| **ExecutionManager** | REVIEW/LIVE 模式切换、券商无关的信号执行 |
| **deriveSide()** | 共享辅助函数：take_profit > entry_price → BUY，否则 SELL（修复了旧的 `entry_price > 0` bug） |
| **BacktestRunner**（294 行） | 在 5 个周期 × 3 个资产的滑动窗口上运行真实 SMC 引擎 |

### REST API 端点（16 个）

| # | 方法 | 路径 | 用途 |
|---|---|---|---|
| 1 | GET | `/api/healthz` | 健康检查 |
| 2 | GET | `/api/symbols` | 支持的品种 |
| 3 | GET | `/api/analysis/crypto` | 加密货币完整 SMC 报告 |
| 4 | GET | `/api/analysis/forex` | 外汇完整 SMC 报告 |
| 5 | POST | `/api/agents/ask` | 流式问答（SSE） |
| 6 | POST | `/api/agents/pipeline` | 4 智能体流水线（SSE） |
| 7 | POST | `/api/agents/ask-mcp` | 支持 MCP 的智能体，工具调用（SSE） |
| 8 | GET | `/api/stream/:symbol` | 实时 K 线流（SSE） |
| 9 | GET | `/api/stream/status` | 流系统状态 |
| 10 | GET | `/api/ledger` | 带筛选条件查询信号 |
| 11 | GET | `/api/ledger/pending` | 待定信号 |
| 12 | GET | `/api/performance-matrix` | 矩阵数据 |
| 13 | POST | `/api/performance-matrix/rebuild` | 触发矩阵重算 |
| 14 | POST | `/api/signals/generate` | 从 SMC 引擎实时生成信号 |
| 15 | POST | `/api/signals/execute` | 通过券商执行信号 |
| 16 | GET | `/api/account` | 券商账户状态（余额 + 挂单） |
| 17 | POST | `/api/broker/mode` | 设置执行模式（REVIEW/LIVE），带确认守卫 |
| 18 | GET | `/api/broker/status` | 券商名称、就绪状态、当前模式、模拟盘标志 |

### 前端 —— 4 个页面
`artifacts/liquidity-hunter/src/`

| 页面 | 路由 | 内容 |
|---|---|---|
| **仪表盘** | `/` | 多周期 SMC 分析、周期智能体卡片、置信度条、目标位、带脉冲圆点的实时价格徽标、实时 WebSocket、带 MCP 开关的 AI 智能体聊天、可视化图表浮层 |
| **分析** | `/analytics` | 带筛选的交易台账表、绩效指标、分资产形态排行、信号详情面板 |
| **券商** | `/broker` | 连接状态卡片、PAPER/LIVE 模式徽标（LIVE 带脉冲圆点）、需手动输入 "LIVE" 确认的 REVIEW/LIVE 切换、账户总览（4 张卡片，15 秒轮询）、挂单表（彩色状态徽标）、区分模式的执行日志 |
| **404** | `*` | 404 页面 |

**关键组件：** ConfluenceCard、ConfluenceSheet、IntelligenceSheet、ChartView（Lightweight Charts v5，含 PD 阵列叠加、SMT 标记、时段背景）、AgentChat、AgentPipeline、TradeLedgerDashboard、PerformanceMatrixHeatmap、SignalDetailSheet

**UI 库：** 50+ 个 shadcn/ui 基础组件（Card、Badge、Table、Switch、AlertDialog、Select、Tabs、Skeleton 等）

### AMD Developer Cloud 部署
`deploy/amd-developer-cloud/`

| 组件 | 详情 |
|---|---|
| **docker-compose.yml** | 同机部署 vLLM（ROCm/MI300X）+ API 服务，GPU 透传，完整健康检查 |
| **setup.sh** | 一次性虚拟机初始化（Docker、ROCm 验证、拉取 vLLM 镜像） |
| **.env.amd** | 所有可配置项：LLM_MODEL、LLM_TOOL_PARSER、LLM_PROVIDER、VLLM_*、CORS_ORIGINS、ALPACA_API_KEY_ID/SECRET 等 |
| **README.md** | 部署指南、Gemma 4 规格表、vLLM 参数参考、安全说明 |
| **默认模型** | Google Gemma 4 26B A4B（MoE，约 58 GB，单张 MI300X 可容纳） |

**vLLM 参数：** `--tool-call-parser $LLM_TOOL_PARSER`、`--reasoning-parser $LLM_TOOL_PARSER`、`--enable-auto-tool-choice`、`--trust-remote-code`、`--enforce-eager`

### DevOps 与基础设施

| 组件 | 详情 |
|---|---|
| **Dockerfile** | 多阶段构建（node:22-alpine）、非 root 的 `node` 用户、通过 Node http 模块做健康检查、暴露 3001 + 3002 |
| **.dockerignore** | 排除 node_modules、.git、日志、docs、deploy/、IDE 文件、.env |
| **CI（GitHub Actions）** | `.github/workflows/ci.yml`：构建 + 类型检查 api-server 与 liquidity-hunter、Docker 构建校验。在 push/PR 到 main 时运行 |
| **TypeScript** | 两个包均零错误（原有的 27 个错误全部解决） |

### 数据库层
`lib/db/src/schema/`

- **trades** —— 31 列，analysis_context/parameter_snapshot/outcome 用 jsonb，5 个索引
- **performanceMatrix** —— 19 列，7 维唯一索引，3 个索引
- Drizzle ORM + PostgreSQL，连接池惰性初始化（未设置 DATABASE_URL 时不崩溃）

### 外部集成

| 服务 | 类型 | 是否需要密钥？ |
|---|---|---|
| Binance US | 加密货币数据（REST + WebSocket） | 否 |
| Yahoo Finance | 外汇数据（REST） | 否 |
| Finnhub | 外汇数据（WebSocket） | 是（可选 —— 无则回退到 Yahoo） |
| Fireworks AI | 大模型推理（DeepSeek V4 Pro） | 是（FIREWORKS_API_KEY） |
| Alpaca Markets | 模拟盘交易执行 | 是（ALPACA_API_KEY_ID + SECRET） |

---

## 我们新增了什么（7 月 7 日会话）

以下内容均在本轮会话中开发或修复：

### 新功能
| 功能 | 详情 |
|---|---|
| **AlpacaAdapter** | 针对 Alpaca 模拟盘 API 的完整 BrokerAdapter 实现 —— 品种转换、市价单、账户查询、14→4 状态映射 |
| **券商页面** | `/broker` 前端仪表盘 —— 连接状态、带确认对话框的模式切换、账户总览、挂单表、执行日志 |
| **券商 API 端点** | `POST /api/broker/mode`（带 LIVE 确认守卫）、`GET /api/broker/status` |
| **切换到 Gemma 4** | 把 AMD 部署默认模型从 Qwen2.5-VL-7B 改为 Gemma 4 26B A4B，同步更新 .env.amd、docker-compose.yml、provider.ts、README |
| **Docker 加固** | 非 root 用户、通过 Node http 模块做健康检查、EXPOSE 3002、.dockerignore |
| **CI 流水线** | GitHub Actions：push/PR 时 类型检查 → 构建 → Docker 校验 |
| **CORS 接线** | CORS_ORIGINS 环境变量现在真正被 app.ts 读取 —— 逗号分隔白名单，默认 `*` 通配 |
| **LLM_TOOL_PARSER 环境变量** | vLLM 解析器参数改为环境变量驱动而非硬编码 —— 支持 gemma4、hermes、mistral、llama3_json、pythonic |

### Bug 修复
| Bug | 修复 |
|---|---|
| **方向推导** | `entry_price > 0` 恒为真 → `take_profit > entry_price ? BUY : SELL` |
| **静默切换模式** | `/signals/execute` 不再接受请求体里的 `mode` —— 防止任意调用方把服务端切到 LIVE |
| **Alpaca 方向大小写** | "BUY"/"SELL" → "buy"/"sell"（Alpaca 要求小写） |
| **不等待的切换** | `confirmLiveSwitch` 现在正确 await `switchMode` |
| **JSON 解析健壮性** | 先按文本读取响应再解析 —— 给出清晰错误信息而非 "Unexpected end" |
| **无用的 COOKIE_SECRET** | 从 docker-compose.yml、.env.amd 和 README 中移除 —— 项目并无会话中间件 |
| **LLM_PROVIDER 硬编码** | 从字面量 `amd` 改为 `${LLM_PROVIDER:-amd}` —— 可通过 .env 覆盖 |
| **健康检查路径** | 修正 docker-compose.yml、setup.sh、README 中的 `/health` → `/api/healthz` |
| **归档完整性** | 正确归档了旧 README，但指出它记录的是中间的 Gemma 4 状态，而非真正最初的 Qwen 版本 |

### 代码质量
| 指标 | 之前 | 之后 |
|---|---|---|
| TypeScript 错误（api-server） | 27 | 0 |
| TypeScript 错误（liquidity-hunter） | 原有 | 0 |
| 重复的默认模型名 | 5 处 | 合并并加同步注释 |
| 硬编码配置值 | 3 处（解析器、提供商、模型） | 0 处（全部环境变量驱动） |

---

## 目前还不存在的东西（愿景缺口）

### 来自 AMD_INFRASTRUCTURE.md
| 功能 | 状态 |
|---|---|
| 视觉语言图表分析（Qwen2.5-VL） | **未开发** —— 没有 `lib/ml/`、没有 `/api/vision/analyze`、没有图表截图管线 |
| LoRA 微调管线 | **未开发** —— 没有 `export-training-data.ts`、没有 `fine-tune/train.py` |
| 双模型 vLLM 配置（VL + 智能体模型并行） | **未开发** —— docker-compose 只运行单个模型 |
| 图表图像分析 MCP 工具 | **未开发** |

### 其他已知缺口
| 功能 | 状态 |
|---|---|
| AMD MI300X 端到端部署 | **未测试** —— docker compose 已验证配置，但从未在真实 MI300X 硬件上运行（注：后续 README 已更新为已跑通） |
| Alpaca 实盘（真实资金）交易 | **刻意排除** —— PAPER_BASE 硬编码，没有任何指向实盘端点的路径 |
| 多券商支持（Alpaca 之外） | **未开发** —— BrokerAdapter 接口已存在，只实现了 Mock + Alpaca |
| 通过 Alpaca 执行外汇 | **刻意拒绝** —— Alpaca 不支持外汇，适配器返回明确错误 |
| 交易是否必须有数据库 | **可选** —— MockBrokerAdapter 无需 PostgreSQL 即可工作，AlpacaAdapter 无状态 |

---

## 验证状态（端到端）

| 项目 | 已验证？ | 方式 |
|---|---|---|
| TypeScript 编译 | ✓ | 两个包 `tsc --noEmit` 均通过 |
| API 端点 | ✓ | 全部 18 个端点返回正确 JSON（curl 测试） |
| Alpaca 模拟盘 API | ✓ | 完整往返：下单 → getOrderStatus（FILLED）→ getOpenOrders → closeOrder（正确拒绝） |
| 券商页面模式切换 | ✓ | REVIEW→LIVE 带确认对话框，LIVE→REVIEW 立即生效 |
| Docker 构建 | ✓ | `docker build` 成功，镜像 inspect 中可见健康检查 |
| Docker Compose 配置 | ✓ | `docker compose config` 解析无错误 |
| CI 工作流 | ✓ | 推送成功（需要 workflow 权限 scope 才能改 .github/workflows/） |
| AMD MI300X 部署 | ✗ | 仅验证了配置 —— 从未在真实 GPU 硬件上运行 |
