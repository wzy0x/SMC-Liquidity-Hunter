# 在 AMD Developer Cloud（MI300X）上部署 SMC Pulse Predict

本目录包含在 AMD MI300X GPU 实例上部署 SMC Pulse Predict API 服务所需的全部内容 —— 服务与**自托管大模型同机部署**，无需外部 AI 提供商。整个栈在 Docker 内让 vLLM（ROCm 加速）与 API 服务并行运行，所有推理都留在你自己的硬件上。

## 架构

```
┌──────────────────────────────────────────────────────────────┐
│              AMD Developer Cloud 虚拟机（MI300X）              │
│                                                              │
│  ┌──────────────────────┐      ┌────────────────────────────┐│
│  │  vLLM（ROCm）         │      │  SMC API 服务               ││
│  │  端口 8000            │◄────►│  端口 3001 — REST + SSE    ││
│  │  模型：可配置           │      │  端口 3002 — MCP           ││
│  │  通过 LLM_MODEL       │      │                            ││
│  │  GPU：MI300X          │      │  LLM_PROVIDER=amd          ││
│  │  /dev/kfd, /dev/dri   │      │  LLM_BASE_URL=vllm:8000/v1 ││
│  └──────────────────────┘      └─────────────┬──────────────┘│
│                                               │              │
│                          外部 AI 智能体通过 MCP 连接            │
│                          （如智能体交易层）                     │
│                          交易者通过 REST（:3001）访问           │
└──────────────────────────────────────────────────────────────┘
```

两个容器定义在 `docker-compose.yml` 中，同机运行在同一台 AMD Developer Cloud 虚拟机上。API 服务通过 Docker 网络访问 vLLM —— 没有任何流量离开实例。

## 如何使用 AMD 基础设施

### 1. 在 MI300X 上通过 vLLM 自托管推理

API 服务的大模型调用 —— 4 智能体 SMC 分析流水线和 MCP 工具调用智能体（`/api/agents/ask-mcp`）—— 都通过**提供商抽象**路由，而非硬编码到某一家厂商：

```ts
// artifacts/api-server/src/lib/llm/provider.ts
LLM_PROVIDER=amd               // 切换基础 URL，跳过 API 密钥鉴权
LLM_BASE_URL=http://vllm:8000/v1
LLM_MODEL=google/gemma-4-26B-A4B-it   // 默认值（见下方规格表）
```

当 `LLM_PROVIDER=amd` 时，`resolveLlmConfig()` 会把所有对话补全 —— 流式与非流式 —— 路由到本地 vLLM 端点而非 Fireworks，无需其他代码改动。Fireworks 仍是默认；AMD 需显式启用。同一抽象也支持 OpenAI 及任意 OpenAI 兼容的 BYOK 端点。

### 2. 为什么选 Gemma 4 26B A4B（MoE）

Google 的 Gemma 4 首日即支持 vLLM，并针对 AMD ROCm 做了明确优化。选择 26B A4B（混合专家）变体的原因：

- **推理高效**：每个 token 仅激活约 4B 参数，以更低的单次调用延迟给出接近 31B 稠密模型的推理质量 —— 这很重要，因为 MCP 智能体循环要做多轮工具调用往返，而不是一次长生成。
- **原生函数调用**：与 MCP 服务已采用的工具注册表模式直接契合。
- **vLLM 原生工具/推理解析器**：vLLM 服务配置为 `--tool-call-parser gemma4 --reasoning-parser gemma4 --enable-auto-tool-choice`。

其他 Gemma 4 规格（`gemma-4-12b-it`、`gemma-4-31b-it`）可通过 `LLM_MODEL` 变量直接替换。

### 3. ROCm 设备透传

`/dev/kfd` 和 `/dev/dri` 被映射进 vLLM 容器，使其可直接访问 MI300X 的计算与渲染设备。
`HSA_OVERRIDE_GFX_VERSION=9.4.2` 确保 PyTorch/ROCm 指向正确的 GPU 架构（gfx942）。vLLM 服务还传入了 `--trust-remote-code` 和 `--enforce-eager`，以在 ROCm 上获得最大兼容性。

### 4. 支持多 GPU

把 `VLLM_TP_SIZE` 设为 MI300X 的 GPU 数量，即可跨多卡做张量并行推理。AMD Developer Cloud 提供最高 8× MI300X 的实例。

## 前置条件

- **AMD Developer Cloud 虚拟机**，至少 1× MI300X（192 GB HBM3）
- **Ubuntu 22.04 LTS**（假定 ROCm 6.x；推荐 6.2+）
- **Docker**（若缺失，`setup.sh` 会安装）

## 模型规格

单张 MI300X 上的 Gemma 4 各变体（仅 FP16 权重）：

| 变体 | 权重 | 最少 GPU | 说明 |
|---|---|---|---|
| Gemma 4 E2B | 约 18 GB | 1× MI300X | 轻量、快速 |
| Gemma 4 12B | 约 27 GB | 1× MI300X | 平衡 |
| **Gemma 4 26B A4B** | **约 58 GB** | **1× MI300X** | **默认 —— 强 MoE** |
| Gemma 4 31B | 约 70 GB | 1× MI300X | 单卡最大的选项 |

KV 缓存 + ROCm 运行时需另加约 20 GB。26B A4B MoE 在单张 MI300X（192 GB HBM3）上绰绰有余。切换模型只需修改 `.env` 中的 `LLM_MODEL` 并重启。

> **⚠ 非 Gemma 模型**：如果切换到非 Gemma 模型（Mistral、Llama、Qwen 等），还必须把 `.env` 中的 `LLM_TOOL_PARSER` 改成对应解析器或清空。支持的解析器名称见下方 [vLLM 参数](#vllm-参数-docker-composeyml) 一节。

## 快速开始

### 1. 开通 AMD Developer Cloud 虚拟机

通过 [AMD Developer Cloud 门户](https://developer.amd.com/) 启动一台带 MI300X GPU 的 Ubuntu 22.04 虚拟机。以 `ubuntu` 用户 SSH 登录。

### 2. 克隆并初始化

```bash
git clone <your-repo-url> smc-pulse-predict
cd smc-pulse-predict/deploy/amd-developer-cloud

# 一次性操作：安装 Docker、验证 ROCm、拉取 vLLM 镜像
chmod +x setup.sh
./setup.sh
```

### 3. 配置

```bash
cp .env.amd .env
# 编辑 .env 以修改模型、设置行情数据 API 密钥等。
# 默认值在 MI300X 上开箱即用。
```

### 4. 启动

```bash
docker compose up -d
```

首次启动会从 HuggingFace 下载模型（5–10 分钟；后续重启有缓存）。查看进度：

```bash
docker compose logs -f vllm
# 等待出现："Uvicorn running on http://0.0.0.0:8000"
```

### 5. 验证

```bash
# vLLM 正在服务
curl http://localhost:8000/v1/models

# API 服务已启动
curl http://localhost:3001/api/healthz

# MCP 端点正在接受连接（外部 AI 智能体）
curl http://localhost:3002/mcp

# 端到端：向 AI 提问（SSE 流式）
curl -N http://localhost:3001/api/agents/ask-mcp \
  -H "Content-Type: application/json" \
  -d '{"question":"What is the current BTC structure on the 4h timeframe?"}'
```

## 环境变量参考

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LLM_MODEL` | `google/gemma-4-26B-A4B-it` | 任意 vLLM+ROCm 可服务的 HF 模型 |
| `LLM_TOOL_PARSER` | `gemma4` | 工具调用的 vLLM 解析器名称 —— 见 vLLM 参数一节 |
| `LLM_PROVIDER` | `amd` | 可通过 `.env` 覆盖（fireworks / openai / custom） |
| `VLLM_PORT` | `8000` | vLLM API 端口（内部） |
| `VLLM_MAX_MODEL_LEN` | `8192` | 最大上下文长度 |
| `VLLM_GPU_MEM_UTIL` | `0.92` | vLLM 占用的显存比例 |
| `VLLM_TP_SIZE` | `1` | 张量并行大小（设为 GPU 数量） |
| `VLLM_DTYPE` | `auto` | 模型精度类型 |
| `API_PORT` | `3001` | API 服务 REST 端口 |
| `MCP_PORT` | `3002` | 面向外部 AI 智能体的 MCP 端点 |
| `CORS_ORIGINS` | `*` | 允许的 CORS 来源（`*` = 任意，或逗号分隔列表） |
| `HSA_OVERRIDE_GFX_VERSION` | `9.4.2` | ROCm 目标：MI300X = gfx942 |
| `BINANCE_API_KEY` | （可选） | 实时加密货币行情 |
| `FINNHUB_API_KEY` | （可选） | 实时外汇行情 |
| `DATABASE_URL` | （可选） | 用于用户状态持久化的 PostgreSQL |

## vLLM 参数（docker-compose.yml）

vLLM 服务用以下参数启动。所有参数均可通过环境变量配置 —— 没有任何硬编码：

| 参数 | 取值 | 说明 |
|---|---|---|
| `--model` | `$LLM_MODEL` | 默认 `google/gemma-4-26B-A4B-it` |
| `--tool-call-parser` | `$LLM_TOOL_PARSER` | 默认 `gemma4`。支持：`gemma4`、`hermes`、`mistral`、`llama3_json`、`pythonic`，或留空（禁用） |
| `--reasoning-parser` | `$LLM_TOOL_PARSER` | 默认 `gemma4`。取值同 tool-call-parser |
| `--enable-auto-tool-choice` | — | 让模型自行决定何时调用工具 |
| `--trust-remote-code` | — | 见下方安全说明 |
| `--enforce-eager` | — | 避免 ROCm 上的 `hipErrorNoBinaryForGpu` |
| `--max-model-len` | `$VLLM_MAX_MODEL_LEN` | 默认 8192 |
| `--gpu-memory-utilization` | `$VLLM_GPU_MEM_UTIL` | 默认 0.92 |
| `--tensor-parallel-size` | `$VLLM_TP_SIZE` | 默认 1 |
| `--dtype` | `$VLLM_DTYPE` | 默认 auto |

### 安全说明：`--trust-remote-code`

该参数告诉 vLLM 在加载时执行 HuggingFace 模型仓库中的任意 Python 代码（如自定义的 `modeling_*.py`、`configuration_*.py`）。这是**供应链风险** —— 被篡改或恶意的模型仓库可以在容器内以 GPU 设备权限运行代码。

目前 Gemma 4 模型在 ROCm 上需要它，因为它们自带自定义建模代码。如果你换成不自带自定义代码的模型（如许多 Llama 和 Mistral 变体），请移除该参数以消除风险。启用 `--trust-remote-code` 加载任何模型前，务必核实其来源可信。

## 相关源码文件

| 文件 | 用途 |
|---|---|
| `artifacts/api-server/src/lib/llm/provider.ts` | 提供商抽象（Fireworks / AMD / OpenAI / custom） |
| `artifacts/api-server/src/routes/agents-mcp.ts` | MCP 工具调用智能体，提供商无关 |
| `deploy/amd-developer-cloud/docker-compose.yml` | 双服务栈定义 |
| `deploy/amd-developer-cloud/setup.sh` | 一次性虚拟机初始化脚本 |
| `deploy/amd-developer-cloud/.env.amd` | 默认环境变量值 |

## 故障排查

**vLLM 报 "hipErrorNoBinaryForGpu"**
→ docker-compose.yml 中已有 `--enforce-eager`。若仍存在，尝试用已知可在 vLLM+ROCm 上运行的模型，如 `mistralai/Mistral-7B-Instruct-v0.3`。
**如果换成非 Gemma 模型，同时清空 `.env` 中的 `LLM_TOOL_PARSER`** —— Gemma 4 的解析器参数会破坏其他模型家族的工具调用。

**vLLM 日志中出现 "No GPU found"**
→ 确认 `/dev/kfd` 与 `/dev/dri` 已映射。在宿主机上运行 `rocminfo`。若未安装 ROCm，重新运行 `setup.sh`。

**API 服务无法访问 vLLM**
→ 查看 `docker compose logs api`。若看到对 `http://vllm:8000` 的连接被拒绝，可能是 vLLM 还在加载模型。等待 vLLM 日志出现 `Uvicorn running on http://0.0.0.0:8000`。

**模型下载很慢**
→ 首次启动会从 HuggingFace 拉取权重。之后缓存在 `hf-cache` Docker 卷中，后续重启瞬时完成。

**模型或健康检查路径不对？**
→ 本 README 对应当前默认值（Gemma 4 26B A4B、`/api/healthz`）。如果你是从旧版本仓库过来的，旧版 Qwen2.5 配置见 `docs/archive/README-amd-deploy-v1.md`。

## 停止

```bash
docker compose down          # 停止容器，保留卷（模型缓存）
docker compose down -v       # 停止并删除一切（需重新下载模型）
```

## 已验证可用

- **MCP 服务**：可启动并正确响应真实的 `initialize` JSON-RPC 握手，返回工具/资源/提示词能力。
- **Docker Compose 配置**：结构正确（健康检查有效、设备映射正确、环境变量与 `provider.ts` 接线正确）。
- **API 服务镜像**：可从仓库根目录 `Dockerfile` 成功构建。
- **TypeScript**：编译干净（`tsc --noEmit` 零错误）。
- **MI300X 端到端**：✅ 已在真实 AMD Developer Cloud 硬件上验证 —— 完整栈（vLLM + Gemma 4 26B + API 服务 + 前端 + 数据库）在 MI300X GPU 实例上端到端运行。
