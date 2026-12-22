#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# SMC Pulse Predict —— AMD Developer Cloud 虚拟机初始化
# ──────────────────────────────────────────────────────────────────────────────
# 在全新的 AMD Developer Cloud Ubuntu 22.04 虚拟机（带 MI300X GPU）上运行一次。
#
# 用法：
#   chmod +x setup.sh
#   ./setup.sh
#
# 本脚本会：
#   1. 安装 Docker + NVIDIA/ROCm 容器工具包（如尚未安装）
#   2. 验证 ROCm GPU 是否可见
#   3. 拉取 vLLM ROCm 镜像
#   4. 打印后续步骤
# ──────────────────────────────────────────────────────────────────────────────

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # 无颜色

banner() {
  echo -e "${GREEN}╔══════════════════════════════════════════════════════════╗${NC}"
  echo -e "${GREEN}║${NC}  SMC Pulse Predict — AMD Developer Cloud 环境初始化      ${GREEN}║${NC}"
  echo -e "${GREEN}╚══════════════════════════════════════════════════════════╝${NC}"
  echo
}

fail() { echo -e "${RED}✗${NC} $*" >&2; exit 1; }
ok()   { echo -e "${GREEN}✓${NC} $*"; }
warn() { echo -e "${YELLOW}⚠${NC} $*"; }

# ── 前置检查 ──────────────────────────────────────────────────────────────────

banner

if [[ "${EUID}" -eq 0 ]]; then
  warn "正在以 root 身份运行。如果你希望使用非 root 用户，请去掉 sudo 重新运行。"
fi

# ── 第 1 步：Docker ───────────────────────────────────────────────────────────

echo "── 第 1/5 步：Docker ──────────────────────────────────────────────"

if command -v docker &>/dev/null; then
  ok "Docker $(docker --version) 已安装"
else
  echo "正在安装 Docker..."
  curl -fsSL https://get.docker.com | sudo sh
  ok "Docker 安装完成"
fi

# 允许当前用户无需 sudo 运行 docker
if ! docker ps &>/dev/null 2>&1; then
  echo "正在把 ${USER} 加入 docker 组..."
  sudo usermod -aG docker "${USER}"
  warn "你可能需要注销再登录，组变更才会生效。"
  warn "或运行：  newgrp docker"
fi

# ── 第 2 步：Docker Compose ───────────────────────────────────────────────────

echo
echo "── 第 2/5 步：Docker Compose ──────────────────────────────────────"

if docker compose version &>/dev/null 2>&1; then
  ok "Docker Compose $(docker compose version --short) 可用"
elif command -v docker-compose &>/dev/null; then
  ok "docker-compose $(docker-compose --version | grep -oP '\d+\.\d+\.\d+') 可用（旧版）"
else
  warn "未找到 docker compose 插件 —— 正在安装..."
  sudo apt-get update -qq && sudo apt-get install -y -qq docker-compose-plugin
  ok "Docker Compose 插件已安装"
fi

# ── 第 3 步：ROCm 验证 ────────────────────────────────────────────────────────

echo
echo "── 第 3/5 步：ROCm GPU 验证 ───────────────────────────────────────"

if command -v rocminfo &>/dev/null; then
  GPU_COUNT=$(rocminfo 2>/dev/null | grep -c "Marketing Name" || echo "0")
  ok "找到 rocminfo —— 检测到 ${GPU_COUNT} 块 GPU"
  rocminfo 2>/dev/null | grep "Marketing Name" | head -3 || true
elif command -v rocm-smi &>/dev/null; then
  rocm-smi --showproductname 2>/dev/null | head -10 || true
  ok "找到 rocm-smi"
else
  warn "PATH 中未找到 ROCm 工具 —— 正在检查 /opt/rocm..."
  if [[ -d /opt/rocm ]]; then
    export PATH="/opt/rocm/bin:${PATH}"
    ok "在 /opt/rocm 找到 ROCm"
    rocminfo 2>/dev/null | grep "Marketing Name" | head -3 || true
  else
    fail "未找到 ROCm。这是一台 AMD MI300X 实例吗？请检查：ls /opt/rocm"
  fi
fi

# 确认 /dev/kfd 与 /dev/dri 存在（容器透传需要）
for dev in /dev/kfd /dev/dri/renderD*; do
  if [[ -e "${dev}" ]]; then
    ok "设备 ${dev} 存在"
  else
    warn "未找到设备 ${dev} —— 容器访问 GPU 可能失败"
  fi
done

# ── 第 4 步：拉取 vLLM ROCm 镜像 ──────────────────────────────────────────────

echo
echo "── 第 4/5 步：拉取 vLLM ROCm 镜像 ─────────────────────────────────"

docker pull rocm/vllm:latest && ok "rocm/vllm:latest 拉取完成"

# ── 第 5 步：完成 ─────────────────────────────────────────────────────────────

echo
echo "── 第 5/5 步：完成 ────────────────────────────────────────────────"

echo
echo -e "${GREEN}╔══════════════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║${NC}  初始化完成！后续步骤：                                        ${GREEN}║${NC}"
echo -e "${GREEN}╠══════════════════════════════════════════════════════════════════╣${NC}"
echo -e "${GREEN}║${NC}                                                                ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  cd deploy/amd-developer-cloud                                 ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  cp .env.amd .env             # 查看并编辑                     ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  docker compose up -d         # 启动整个栈                     ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}                                                                ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  # 验证所有组件健康：                                          ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  curl http://localhost:3001/api/healthz   # API 服务           ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  curl http://localhost:8000/v1/models # vLLM                    ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  curl http://localhost:3002/mcp       # MCP 端点                ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}                                                                ${GREEN}║${NC}"
# 加载标准默认值，让打印出来的示例反映实际配置的模型，
# 而不是一份过期的硬编码副本。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_AMD="${SCRIPT_DIR}/.env.amd"
if [[ -f "${ENV_AMD}" ]]; then
  set -a; source "${ENV_AMD}"; set +a
fi
# 如果 LLM_MODEL 仍未设置（有 .env.amd 时不应发生），给出最后的兜底，
# 保证示例命令语法有效。
: "${LLM_MODEL:=google/gemma-4-26B-A4B-it}"

echo -e "${GREEN}║${NC}  # 运行一次测试推理：                                          ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}  curl http://localhost:8000/v1/chat/completions \\              ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}    -H "Content-Type: application/json" \\                       ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}    -d '{"model":"${LLM_MODEL}","messages":[{"role":"user","content":"Say hello from AMD MI300X"}]}' ${GREEN}║${NC}"
echo -e "${GREEN}║${NC}                                                                ${GREEN}║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════════════════════════╝${NC}"
echo
echo "模型会在 vLLM 首次启动时下载 —— 请预留 5-10 分钟。"
