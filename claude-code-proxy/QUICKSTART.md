# 快速开始指南

## 🚀 三步上手

### 第 1 步：安装依赖
```bash
# 使用 UV（推荐）
uv sync

# 或使用 pip
pip install -r requirements.txt
```

### 第 2 步：配置你的提供商

选择你的大模型提供商并相应配置：

#### OpenAI
```bash
cp .env.example .env
# 编辑 .env：
# OPENAI_API_KEY="sk-your-openai-key"
# BIG_MODEL="gpt-4o"
# SMALL_MODEL="gpt-4o-mini"
```

#### Azure OpenAI
```bash
cp .env.example .env
# 编辑 .env：
# OPENAI_API_KEY="your-azure-key"
# OPENAI_BASE_URL="https://your-resource.openai.azure.com/openai/deployments/your-deployment"
# BIG_MODEL="gpt-4"
# SMALL_MODEL="gpt-35-turbo"
```

#### 本地模型（Ollama）
```bash
cp .env.example .env
# 编辑 .env：
# OPENAI_API_KEY="dummy-key"
# OPENAI_BASE_URL="http://localhost:11434/v1"
# BIG_MODEL="llama3.1:70b"
# SMALL_MODEL="llama3.1:8b"
```

### 第 3 步：启动并使用

```bash
# 启动代理服务
python start_proxy.py

# 在另一个终端里配合 Claude Code 使用
ANTHROPIC_BASE_URL=http://localhost:8082 claude
```

## 🎯 工作原理

| 你的输入 | 代理动作 | 结果 |
|-----------|--------------|--------|
| Claude Code 发送 `claude-3-5-sonnet-20241022` | 映射到你的 `BIG_MODEL` | 使用 `gpt-4o`（或你配置的任何模型） |
| Claude Code 发送 `claude-3-5-haiku-20241022` | 映射到你的 `SMALL_MODEL` | 使用 `gpt-4o-mini`（或你配置的任何模型） |

## 📋 你需要什么

- Python 3.9+
- 所选提供商的 API 密钥
- 已安装 Claude Code CLI
- 2 分钟配置时间

## 🔧 默认设置
- 服务运行在 `http://localhost:8082`
- haiku → SMALL_MODEL，sonnet/opus → BIG_MODEL
- 支持流式、函数调用、图像

## 🧪 测试你的配置
```bash
# 快速测试
python src/test_claude_to_openai.py
```

就这样！现在 Claude Code 可以使用任何 OpenAI 兼容的提供商了！ 🎉
