import app from "./app";
import { logger } from "./lib/logger";
import { binanceWs } from "./lib/realtime/binance-ws.js";
import { forexWs } from "./lib/realtime/forex-ws.js";
// 副作用：把 candleClosed → SMC 引擎 → 缓存 → SSE 广播 串起来
import "./lib/realtime/analysis-bridge.js";
import { createSmcMcpServer } from "./lib/mcp/index.js";
import { TradeSettlementService } from "./lib/services/TradeSettlementService.js";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  // 启动时为默认加密货币品种订阅 Binance WebSocket
  binanceWs.subscribe("BTCUSDT", ["1m", "5m", "15m", "1h", "4h", "1d", "1w"]);

  // 为默认外汇对启动实时数据（Finnhub WS 或 Yahoo 轮询）
  forexWs.subscribe("EURUSD=X", ["1m", "5m", "15m", "1h", "4h", "1d", "1w"]);
});

// ── 交易自动结算 ──────────────────────────────────────────────────────────────
// 只有在配置了数据库时才启动结算守护进程。否则每个轮询周期都会抛错；
// 跳过它能让演示日志保持干净，且 SMC 引擎 / AI 智能体 / 图表 都不依赖它。

const settlementService = new TradeSettlementService();
if (process.env.DATABASE_URL) {
  settlementService.start();
} else {
  logger.info("TradeSettlementService skipped — no DATABASE_URL configured");
}

// ── MCP 服务（供外部 AI 智能体访问） ─────────────────────────────────────────

const mcpPort = Number(process.env.MCP_PORT || 3002);

const mcpServer = createSmcMcpServer();
mcpServer
  .start({
    transportType: "httpStream",
    httpStream: {
      host: "0.0.0.0",
      port: mcpPort,
      endpoint: "/mcp",
      cors: true,
    },
  })
  .then(() => {
    logger.info({ port: mcpPort, endpoint: "/mcp" }, "MCP server listening — external AI agents can connect");
  })
  .catch((err) => {
    logger.error({ err, port: mcpPort }, "MCP server failed to start — AI agent access unavailable");
  });

// ── 优雅关闭 ──────────────────────────────────────────────────────────────────

function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down");
  settlementService.stop();
  binanceWs.shutdown();
  forexWs.shutdown();
  mcpServer.stop().catch(() => {});
  server.close(() => {
    logger.info("Server closed");
    process.exit(0);
  });
  // 若优雅关闭卡住，5 秒后强制退出
  setTimeout(() => {
    logger.warn("Forced shutdown after timeout");
    process.exit(1);
  }, 5000);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
