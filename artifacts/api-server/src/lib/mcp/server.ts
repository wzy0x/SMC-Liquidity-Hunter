/**
 * SMC Pulse Predict —— MCP 服务工厂
 *
 * 创建一个 FastMCP 服务，把 SMC 引擎、K 线存储和实时管线封装为
 * MCP 工具、资源和提示词。通过 HTTP 流式传输与 Express API 服务
 * 在同一进程、同一端口运行。
 */

import { FastMCP } from "fastmcp";
import { registerStructureTool } from "./tools/structure.js";
import { registerLiquidityTool } from "./tools/liquidity.js";
import { registerOrderBlocksTool } from "./tools/order-blocks.js";
import { registerFvgTool } from "./tools/fvg.js";
import { registerPdArrayTool } from "./tools/pd-array.js";
import { registerDailyBiasTool } from "./tools/daily-bias.js";
import { registerSmtTool } from "./tools/smt.js";
import { registerDrawTargetsTool } from "./tools/draw-targets.js";
import { registerFullReportTool } from "./tools/full-report.js";
import { registerLiveCandlesTool } from "./tools/live-candles.js";
import { registerScanAllTool } from "./tools/scan-all.js";
import { registerCandleResource } from "./resources/candles.js";
import { registerStatusResource } from "./resources/status.js";
import { registerSmcAnalysisPrompt } from "./prompts/analysis.js";

export function createSmcMcpServer(): FastMCP {
  const server = new FastMCP({
    name: "SMC Pulse Predict — Liquidity Hunter",
    version: "1.0.0",
  });

  // ── 工具（11 个） ────────────────────────────────────────────────────────
  registerStructureTool(server);
  registerLiquidityTool(server);
  registerOrderBlocksTool(server);
  registerFvgTool(server);
  registerPdArrayTool(server);
  registerDailyBiasTool(server);
  registerSmtTool(server);
  registerDrawTargetsTool(server);
  registerFullReportTool(server);
  registerLiveCandlesTool(server);
  registerScanAllTool(server);

  // ── 资源（2 个） ─────────────────────────────────────────────────────────
  registerCandleResource(server);
  registerStatusResource(server);

  // ── 提示词（1 个） ───────────────────────────────────────────────────────
  registerSmcAnalysisPrompt(server);

  return server;
}
