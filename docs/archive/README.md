# 归档文档

本文件夹中的文档已被更新的工作取代或替代，仅作历史参考保留。

## MCP 相关

- **`MCP_IMPLEMENTATION_REPORT.md`** —— 最初的 MCP 设计方案，使用 `@anthropic-ai/mcp-sdk`、独立的 `artifacts/mcp-server/` 包和 stdio 传输。已被实际实现取代，见 [`MCP_TIER3_IMPLEMENTATION.md`](../../MCP_TIER3_IMPLEMENTATION.md)：采用 FastMCP v4.3.2 直接集成在 `artifacts/api-server/src/lib/mcp/` 中。

## AMD 部署

- **`README-amd-deploy-v1.md`** —— 最初的 AMD Developer Cloud 部署说明，默认模型为 Qwen2.5-VL-7B，使用 `/health` 端点。已被当前的 [`deploy/amd-developer-cloud/README.md`](../../deploy/amd-developer-cloud/README.md) 取代：改用 Gemma 4 26B A4B，增加了 vLLM 工具调用/推理解析器参数，并使用 `/api/healthz` 健康检查。
