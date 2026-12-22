# Claude Code Proxy（Claude Code 代理）

一个代理服务，让 **Claude Code** 能够使用 OpenAI 兼容的 API 提供商。它把 Claude API 请求转换为 OpenAI API 调用，让你能通过 Claude Code CLI 使用多种大模型提供商。

![Claude Code Proxy](demo.png)

## 特性

- **完整兼容 Claude API**：完整支持 `/v1/messages` 端点
- **多提供商支持**：OpenAI、Azure OpenAI、本地模型（Ollama）以及任意 OpenAI 兼容 API
- **智能模型映射**：通过环境变量配置 BIG 和 SMALL 模型
- **函数调用**：完整支持工具使用并正确转换
- **流式响应**：实时 SSE 流式支持
- **图像支持**：Base64 编码图像输入
- **自定义请求头**：自动为 API 请求注入自定义 HTTP 请求头
- **错误处理**：完善的错误处理与日志

## 快速开始

### 1. 安装依赖

```bash
# 使用 UV（推荐）
uv sync

# 或使用 pip
pip install -r requirements.txt
```

### 2. 配置

```bash
cp .env.example .env
# 编辑 .env 填入你的 API 配置
# 注意：环境变量会自动从 .env 文件加载
```

### 3. 启动服务

```bash
# 直接运行
python start_proxy.py

# 或使用 UV
uv run claude-code-proxy

# 或使用 docker compose
docker compose up -d
```

### 4. 配合 Claude Code 使用

```bash
# 如果代理中未设置 ANTHROPIC_API_KEY：
ANTHROPIC_BASE_URL=http://localhost:8082 ANTHROPIC_API_KEY="any-value" claude

# 如果代理中设置了 ANTHROPIC_API_KEY：
ANTHROPIC_BASE_URL=http://localhost:8082 ANTHROPIC_API_KEY="exact-matching-key" claude
```

## 配置

应用通过 `python-dotenv` 自动从项目根目录的 `.env` 文件加载环境变量。也可以直接在 shell 中设置环境变量。

### 环境变量

**必需：**

- `OPENAI_API_KEY` —— 目标提供商的 API 密钥

**安全：**

- `ANTHROPIC_API_KEY` —— 用于客户端校验的预期 Anthropic API 密钥
  - 若设置，客户端必须提供完全一致的 API 密钥才能访问代理
  - 若不设置，任意 API 密钥都会被接受

**模型配置：**

- `BIG_MODEL` —— Claude opus 请求使用的模型（默认：`gpt-4o`）
- `MIDDLE_MODEL` —— Claude opus 请求使用的模型（默认：`gpt-4o`）
- `SMALL_MODEL` —— Claude haiku 请求使用的模型（默认：`gpt-4o-mini`）

**API 配置：**

- `OPENAI_BASE_URL` —— API 基础 URL（默认：`https://api.openai.com/v1`）

**服务设置：**

- `HOST` —— 服务主机（默认：`0.0.0.0`）
- `PORT` —— 服务端口（默认：`8082`）
- `LOG_LEVEL` —— 日志级别（默认：`WARNING`）

**性能：**

- `MAX_TOKENS_LIMIT` —— token 上限（默认：`4096`）
- `REQUEST_TIMEOUT` —— 请求超时秒数（默认：`90`）

**自定义请求头：**

- `CUSTOM_HEADER_*` —— API 请求的自定义请求头（如 `CUSTOM_HEADER_ACCEPT`、`CUSTOM_HEADER_AUTHORIZATION`）
  - 在 `.env` 文件中取消注释即可启用

### 自定义请求头配置

通过设置带 `CUSTOM_HEADER_` 前缀的环境变量，为 API 请求添加自定义请求头：

```bash
# 取消注释以启用自定义请求头
# CUSTOM_HEADER_ACCEPT="application/jsonstream"
# CUSTOM_HEADER_CONTENT_TYPE="application/json"
# CUSTOM_HEADER_USER_AGENT="your-app/1.0.0"
# CUSTOM_HEADER_AUTHORIZATION="Bearer your-token"
# CUSTOM_HEADER_X_API_KEY="your-api-key"
# CUSTOM_HEADER_X_CLIENT_ID="your-client-id"
# CUSTOM_HEADER_X_CLIENT_VERSION="1.0.0"
# CUSTOM_HEADER_X_REQUEST_ID="unique-request-id"
# CUSTOM_HEADER_X_TRACE_ID="trace-123"
# CUSTOM_HEADER_X_SESSION_ID="session-456"
```

### 请求头转换规则

带 `CUSTOM_HEADER_` 前缀的环境变量会自动转换为 HTTP 请求头：

- 环境变量：`CUSTOM_HEADER_ACCEPT`
- HTTP 请求头：`ACCEPT`

- 环境变量：`CUSTOM_HEADER_X_API_KEY`
- HTTP 请求头：`X-API-KEY`

- 环境变量：`CUSTOM_HEADER_AUTHORIZATION`
- HTTP 请求头：`AUTHORIZATION`

### 支持的请求头类型

- **内容类型**：`ACCEPT`、`CONTENT-TYPE`
- **鉴权**：`AUTHORIZATION`、`X-API-KEY`
- **客户端标识**：`USER-AGENT`、`X-CLIENT-ID`、`X-CLIENT-VERSION`
- **追踪**：`X-REQUEST-ID`、`X-TRACE-ID`、`X-SESSION-ID`

### 使用示例

```bash
# 基础配置
OPENAI_API_KEY="sk-your-openai-api-key-here"
OPENAI_BASE_URL="https://api.openai.com/v1"

# 启用自定义请求头（按需取消注释）
CUSTOM_HEADER_ACCEPT="application/jsonstream"
CUSTOM_HEADER_CONTENT_TYPE="application/json"
CUSTOM_HEADER_USER_AGENT="my-app/1.0.0"
CUSTOM_HEADER_AUTHORIZATION="Bearer my-token"
```

代理会自动把这些请求头加入发往目标大模型提供商的所有 API 请求。

### 模型映射

代理把你请求的 Claude 模型映射到配置的模型：

| Claude 请求 | 映射到 | 环境变量 |
| ------------------------------ | ------------- | ---------------------- |
| 含 "haiku" 的模型 | `SMALL_MODEL` | 默认：`gpt-4o-mini` |
| 含 "sonnet" 的模型 | `MIDDLE_MODEL`| 默认：`BIG_MODEL` |
| 含 "opus" 的模型 | `BIG_MODEL` | 默认：`gpt-4o` |

### 提供商示例

#### OpenAI

```bash
OPENAI_API_KEY="sk-your-openai-key"
OPENAI_BASE_URL="https://api.openai.com/v1"
BIG_MODEL="gpt-4o"
MIDDLE_MODEL="gpt-4o"
SMALL_MODEL="gpt-4o-mini"
```

#### Azure OpenAI

```bash
OPENAI_API_KEY="your-azure-key"
OPENAI_BASE_URL="https://your-resource.openai.azure.com/openai/deployments/your-deployment"
BIG_MODEL="gpt-4"
MIDDLE_MODEL="gpt-4"
SMALL_MODEL="gpt-35-turbo"
```

#### 本地模型（Ollama）

```bash
OPENAI_API_KEY="dummy-key"  # 必填，但可以是随便的值
OPENAI_BASE_URL="http://localhost:11434/v1"
BIG_MODEL="llama3.1:70b"
MIDDLE_MODEL="llama3.1:70b"
SMALL_MODEL="llama3.1:8b"
```

#### 其他提供商

设置合适的 `OPENAI_BASE_URL` 即可使用任意 OpenAI 兼容 API。

## 使用示例

### 基础对话

```python
import httpx

response = httpx.post(
    "http://localhost:8082/v1/messages",
    json={
        "model": "claude-3-5-sonnet-20241022",  # 映射到 MIDDLE_MODEL
        "max_tokens": 100,
        "messages": [
            {"role": "user", "content": "Hello!"}
        ]
    }
)
```

## 与 Claude Code 集成

本代理专为与 Claude Code CLI 无缝配合而设计：

```bash
# 启动代理
python start_proxy.py

# 让 Claude Code 使用代理
ANTHROPIC_BASE_URL=http://localhost:8082 claude

# 或永久设置
export ANTHROPIC_BASE_URL=http://localhost:8082
claude
```

## 测试

测试代理功能：

```bash
# 运行完整测试
python src/test_claude_to_openai.py
```

## 开发

### 使用 UV

```bash
# 安装依赖
uv sync

# 运行服务
uv run claude-code-proxy

# 格式化代码
uv run black src/
uv run isort src/

# 类型检查
uv run mypy src/
```

### 项目结构

```
claude-code-proxy/
├── src/
│   ├── main.py                     # 主服务
│   ├── test_claude_to_openai.py    # 测试
│   └── [其他模块...]
├── start_proxy.py                  # 启动脚本
├── .env.example                    # 配置模板
└── README.md                       # 本文件
```

## 性能

- **异步/await** 支撑高并发
- **连接池** 提升效率
- **流式支持** 实时响应
- **可配置超时** 与重试
- **智能错误处理** 与详细日志

## 许可证

MIT License
