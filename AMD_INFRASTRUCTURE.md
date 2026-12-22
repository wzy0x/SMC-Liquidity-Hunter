# SMC Liquidity Hunter 如何使用 AMD Developer Cloud

> **状态（2026 年 7 月）：** 本文描述的 vLLM-on-ROCm 部署已在**真实的 AMD Developer Cloud 硬件**上使用 MI300X GPU **端到端跑通**。
> 智能体推理管线（`LLM_PROVIDER=amd`）通过 `deploy/amd-developer-cloud/docker-compose.yml` 成功提供 Gemma 4 26B 推理 —— SMC 分析、多智能体流水线、MCP 工具调用均在线上部署中验证通过。
> 下文中标为"计划中"的**视觉语言图表分析**目前**尚未实现** —— 它是已定范围的未来工作，不是已交付的代码。本文档其余内容都对应仓库中今天已存在的代码。

## 架构

```
┌─────────────────────────────────────────────────────────────┐
│                   React 前端（Vite）                          │
│  Dashboard · ChartView · IntelligenceSheet · Analytics        │
│  AI Market Briefing（从 /api/agents/ask 流式获取）             │
└──────────────────────────────────────────────────────────┬────┘
                           │ HTTP REST + SSE
┌──────────────────────────▼──────────────────────────────────┐
│              Express 5 API 服务                               │
│  /api/analysis/*  /api/agents/*  /api/agents/ask-mcp          │
│  /api/ledger/*  /api/stream/:symbol（SSE）  /api/healthz       │
│  ┌──────────────────────────────────────────────────────┐    │
│  │  大模型提供商抽象（lib/llm/provider.ts）               │    │
│  │  OpenAI 兼容的 /v1/chat/completions                   │    │
│  │  resolveLlmConfig() → amd | fireworks | openai       │    │
│  └──────────────────────┬───────────────────────────────┘    │
└──────────────────────────│───────────────────────────────────┘
                           │ HTTP（OpenAI 兼容）
┌──────────────────────────▼──────────────────────────────────┐
│              AMD Developer Cloud 虚拟机                        │
│  ┌──────────────────────────────────────────────────────┐    │
│  │  AMD Instinct™ MI300X（192 GB HBM3）                  │    │
│  │                                                       │    │
│  │  ┌─────────────────────────────────────┐              │    │
│  │  │  vLLM 服务（端口 8000）              │              │    │
│  │  │  ┌─────────────────────────────┐    │              │    │
│  │  │  │  google/gemma-4-26B-A4B-it  │    │  智能体      │    │
│  │  │  │  （SMC 分析 + 问答，          │    │  模型        │    │
│  │  │  │   原生工具调用）              │    │              │    │
│  │  │  └─────────────────────────────┘    │              │    │
│  │  └─────────────────────────────────────┘              │    │
│  │                                                       │    │
│  │  ROCm · vLLM（vllm-openai-rocm）                       │    │
│  └──────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

## AMD 基础设施接入点

### 1. MI300X 上的 AI 智能体推理（已实现）

**作用：** SMC 分析师智能体 —— 自由问答端点（`/api/agents/ask`）、4 阶段分析流水线（`/api/agents/pipeline`）以及 MCP 工具调用智能体（`/api/agents/ask-mcp`）—— 把大模型调用路由到 MI300X 上自托管的 vLLM 实例（运行 Gemma 4 26B A4B）。用本地推理替代按 token 计费的 Fireworks API 支出。

**使用的 AMD 硬件：** 1× AMD Instinct™ MI300X（192 GB HBM3）、ROCm、`vllm/vllm-openai-rocm`。

**模型：** `google/gemma-4-26B-A4B-it`，启动参数
`--tool-call-parser gemma4 --reasoning-parser gemma4 --enable-auto-tool-choice`，
让 Gemma 的原生函数调用驱动 MCP 智能体的工具选择。

**为什么选 MI300X：** Gemma 4 26B 是混合专家（MoE）模型；192 GB HBM3 为权重 + KV 缓存提供了充足余量（可设较高的 `--gpu-memory-utilization`），并且单卡即可服务该模型，无需张量并行切分。

**相关文件（均已存在）：**
- `artifacts/api-server/src/lib/llm/provider.ts` —— 多提供商抽象；`amd` 分支指向 `http://vllm:8000/v1`
- `artifacts/api-server/src/routes/agents.ts` —— `/agents/ask` + `/agents/pipeline` 调用解析出的提供商
- `artifacts/api-server/src/routes/agents-mcp.ts` —— 通过同一提供商运行的 MCP 工具调用智能体
- `deploy/amd-developer-cloud/docker-compose.yml` —— `vllm` 服务，含 ROCm 设备透传、Gemma 4 解析器、权重缓存

### 2. 实时 SMC 引擎（无需 GPU —— 运行在 API 主机上）

确定性的 SMC 引擎（`artifacts/api-server/src/lib/smc/*`）和实时管线（Binance WebSocket → K 线存储 → 分析桥 → SSE）运行在 API 服务器的 CPU 上。它们是智能体进行推理的锚定层 —— GPU 只用于上面的大模型推理，不用于引擎。这种分离让 GPU 利用率与实际智能体查询挂钩。

### 3. 视觉语言图表分析（计划中 —— 尚未实现）

> **未开发。** 当前代码库中不存在 `lib/ml/` 目录，没有 `/api/vision/analyze` 路由，没有 `analyze_chart_image` MCP 工具，也没有图表截图管线。本节记录的是多模态赛道 3 扩展的*已定范围未来工作*，不属于本次提交。

**它将会做什么：** 用户在图表上点击 "AI Vision" → ChartView 渲染高分辨率 K 线截图 → base64 编码 → 发送到 MI300X 上的视觉语言模型（如 Qwen2.5-VL）→ 返回结构化 SMC 分析，并与确定性引擎的结果对比以达成共识。

**为什么这里 MI300X 有价值：** 192 GB HBM3 可以同时容纳视觉模型（约 14 GB BF16）和智能体模型，处理全分辨率图表截图无需切块，并为两类工作负载同时留有余量。

**需要开发的内容：** `lib/ml/vllm-client.ts`、`lib/ml/chart-vision.ts` 截图管线、`analyze_chart_image` MCP 工具、`POST /api/vision/analyze` 路由、ChartView 截图捕获路径，以及导出/训练数据脚本。这些目前都不存在。

## ROCm / vLLM 部署（已配置）

标准部署方式是 Docker Compose（`deploy/amd-developer-cloud/`），而不是下面的裸 `docker run` —— 但两者参数等价，有助于理解 compose 文件配置了什么：

```bash
# 等价于 deploy/amd-developer-cloud/docker-compose.yml 中的 `vllm` 服务
docker run --rm -d \
    --device=/dev/kfd --device=/dev/dri \
    --group-add video --cap-add=SYS_PTRACE --ipc=host \
    --security-opt seccomp=unconfined \
    -e HSA_OVERRIDE_GFX_VERSION=9.4.2 \
    -v vllm-cache:/root/.cache/vllm \
    -v hf-cache:/root/.cache/huggingface \
    -p 8000:8000 \
    vllm/vllm-openai-rocm:latest \
    --model google/gemma-4-26B-A4B-it \
    --host 0.0.0.0 --port 8000 \
    --max-model-len 8192 \
    --gpu-memory-utilization 0.92 \
    --dtype auto \
    --tool-call-parser gemma4 --reasoning-parser gemma4 \
    --enable-auto-tool-choice --trust-remote-code --enforce-eager
```

说明：
- `--enforce-eager` 用于 ROCm 兼容性（不使用 CUDA graphs）。
- 需要 `--trust-remote-code`，因为 Gemma 4 自带自定义建模代码；这是 compose 文件中记录过的供应链考量。
- `vllm-cache` + `hf-cache` 卷在重启后保留 Gemma 4 权重，模型无需重新下载（省去约 30 秒冷启动）。

## 模型显存预算（单张 MI300X —— 192 GB HBM3）

| 模型 | 精度 | 显存（约） | 用途 | 状态 |
|---|---|---|---|---|
| `google/gemma-4-26B-A4B-it` | auto/BF16 | 远低于 192 GB | AI 智能体流水线 + 问答 | **已配置** |
| 视觉语言模型（如 Qwen2.5-VL-7B） | BF16 | 约 14 GB | 图表截图 → SMC 分析 | **计划中，未开发** |

## 对比：Fireworks vs. AMD 自托管

| 维度 | Fireworks（兜底） | AMD Developer Cloud（默认，`LLM_PROVIDER=amd`） |
|---|---|---|
| **推理提供商** | 托管 API | MI300X 上自托管 vLLM |
| **成本** | 按 token 付费 | AMD 额度（已包含）—— 无按 token 账单 |
| **模型控制** | 固定目录 | 完全可控；任意 OpenAI 兼容模型 |
| **工具调用** | 取决于提供商 | 通过 vLLM 解析器使用 Gemma 4 原生工具调用 |
| **多模态 / 视觉** | 目前不支持 | 已定范围（见 §3，尚未开发） |
| **延迟** | 网络往返 | 同区域云虚拟机 |
| **切换方式** | 一个环境变量（`LLM_PROVIDER`） | 同一抽象、同一代码路径 |

`FIREWORKS_API_KEY` 仍保留在 compose 文件中，作为无 GPU 访问时的可选兜底（`LLM_PROVIDER=fireworks`）；默认路径是 MI300X 上的本地推理。
