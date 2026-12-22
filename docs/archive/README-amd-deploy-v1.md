# 在 AMD Developer Cloud（MI300X）上部署 SMC Pulse Predict（v1 旧版）

本目录包含在 AMD MI300X GPU 实例上部署 SMC Pulse Predict API 服务所需的全部内容 —— 服务与**本地大模型同机部署**，无需外部 AI 提供商。整个栈让 vLLM（ROCm 加速）与 API 服务并行运行，所有推理都留在你自己的硬件上。

## 架构

```
┌──────────────────────────────────────────────────────────────┐
│ AMD Developer Cloud 虚拟机（Ubuntu 22.04 + MI300X）           │
│                                                              │
│  ┌──────────────────┐     ┌──────────────────────────────┐   │
│  │ vLLM（ROCm）      │     │ SMC API 服务                 │   │
│  │ 端口 8000         │◄───►│ 端口 3001（REST）、          │   │
│  │                  │     │      3002（MCP）              │   │
│  │ GPU：MI300X       │     │                              │   │
│  │ 模型：Gemma 4      │     │ LLM_PROVIDER=amd             │   │
│  │                  │     │ LLM_BASE_URL=vllm:8000/v1    │   │
│  └──────────────────┘     └──────────┬───────────────────┘   │
│                                      │                       │
│                         外部 AI 智能体                        │
│                         通过 MCP（:3002）连接                 │
│                         交易者通过 REST（:3001）访问          │
└──────────────────────────────────────────────────────────────┘
```

## 前置条件

- **AMD Developer Cloud 虚拟机**，至少 1× MI300X（192 GB HBM3）
- **Ubuntu 22.04 LTS**（假定 ROCm 6.x；推荐 6.2+）
- **Docker**（若缺失，`setup.sh` 会安装）

Gemma 4 模型规格（单张 MI300X，仅 FP16 权重）：
| 变体 | 权重 | 最少 GPU | 说明 |
|---|---|---|---|
| Gemma 4 E2B | 约 18 GB | 1× MI300X | 轻量、快速 |
| Gemma 4 12B | 约 27 GB | 1× MI300X | 平衡 |
| **Gemma 4 26B A4B** | **约 58 GB** | **1× MI300X** | **默认 —— 强 MoE** |
| Gemma 4 31B | 约 70 GB | 1× MI300X | 单卡最大的选项 |

KV 缓存 + ROCm 运行时需另加约 20 GB。26B A4B MoE 在单张 MI300X（192 GB HBM3）上绰绰有余。多卡张量并行时把 `VLLM_TP_SIZE` 设为 GPU 数量。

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
# 如需不同模型、设置行情数据 API 密钥等，编辑 .env。
# 默认值在 MI300X 上开箱即用。
```

### 4. 启动

```bash
docker compose up -d
```

首次启动会从 HuggingFace 下载模型（5–10 分钟，后续重启有缓存）。查看进度：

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
| `VLLM_PORT` | `8000` | vLLM API 端口（内部） |
| `VLLM_MAX_MODEL_LEN` | `8192` | 最大上下文长度 |
| `VLLM_GPU_MEM_UTIL` | `0.92` | vLLM 占用的显存比例 |
| `VLLM_TP_SIZE` | `1` | 张量并行大小（设为 GPU 数量） |
| `API_PORT` | `3001` | API 服务 REST 端口 |
| `MCP_PORT` | `3002` | 面向外部 AI 智能体的 MCP 端点 |
| `HSA_OVERRIDE_GFX_VERSION` | `9.4.2` | ROCm 目标：MI300X = gfx942 |
| `BINANCE_API_KEY` | （可选） | 实时加密货币行情 |
| `FINNHUB_API_KEY` | （可选） | 实时外汇行情 |
| `DATABASE_URL` | （可选） | 用于用户状态持久化的 PostgreSQL |

## 如何使用 AMD 基础设施

1. **在 MI300X GPU 上推理** —— vLLM 以 ROCm 加速运行，通过标准的 OpenAI 兼容 `/v1` 端点提供服务。`LLM_PROVIDER=amd` 告诉 API 服务跳过 API 密钥鉴权（vLLM 在私有基础设施上无鉴权），并指向 `http://vllm:8000/v1`。

2. **同机部署在单台虚拟机上** —— 数据不离开实例。API 服务通过 Docker 网络访问 vLLM。由于两个容器共享同一台物理主机，7B 模型的推理延迟低于 10ms。

3. **ROCm 设备透传** —— `/dev/kfd` 和 `/dev/dri` 被映射进 vLLM 容器，使其可直接访问 MI300X 的计算与渲染设备。`HSA_OVERRIDE_GFX_VERSION=9.4.2` 确保 PyTorch/ROCm 指向正确的 GPU 架构（gfx942）。

4. **支持多 GPU** —— 把 `VLLM_TP_SIZE` 设为 MI300X 的 GPU 数量，即可跨多卡做张量并行推理。AMD Developer Cloud 提供最高 8× MI300X 的实例。

## 故障排查

**vLLM 报 "hipErrorNoBinaryForGpu"**
→ 模型可能没有预编译的 ROCm 二进制。在 vLLM 命令中加 `--enforce-eager`（docker-compose.yml 中已有）。若仍存在，尝试已知可在 vLLM+ROCm 上运行的模型，如 `mistralai/Mistral-7B-Instruct-v0.3`。

**vLLM 日志中出现 "No GPU found"**
→ 确认 `/dev/kfd` 与 `/dev/dri` 已映射。在宿主机上运行 `rocminfo`。若未安装 ROCm，重新运行 `setup.sh`。

**API 服务无法访问 vLLM**
→ 查看 `docker compose logs api`。若看到对 `http://vllm:8000` 的连接被拒绝，可能是 vLLM 还在加载模型。等待 vLLM 日志出现 `Uvicorn running on http://0.0.0.0:8000`。

**模型下载很慢**
→ 首次启动会从 HuggingFace 拉取权重。之后缓存在 `hf-cache` Docker 卷中，后续重启瞬时完成。

## 停止

```bash
docker compose down          # 停止容器，保留卷（模型缓存）
docker compose down -v       # 停止并删除一切（需重新下载模型）
```
