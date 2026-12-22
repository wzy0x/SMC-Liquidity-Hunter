import { Router, type IRouter } from "express";
import type { Request, Response } from "express";
import { sseManager } from "../lib/realtime/sse-manager.js";
import { candleStore } from "../lib/realtime/candle-store.js";
import { binanceWs } from "../lib/realtime/binance-ws.js";
import { forexWs } from "../lib/realtime/forex-ws.js";

const router: IRouter = Router();

// 平台支持的全部周期 —— 用作默认订阅集合
const ALL_TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"];

// 可用于实时流的加密货币品种（Binance 支持这些）
const CRYPTO_SYMBOLS = new Set([
  "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT",
  "ADAUSDT", "DOGEUSDT", "AVAXUSDT", "DOTUSDT", "LINKUSDT",
]);

// 可用于实时流的外汇品种（Finnhub/Yahoo 支持）
const FOREX_SYMBOLS = new Set([
  "EURUSD=X", "GBPUSD=X", "USDJPY=X", "AUDUSD=X", "USDCAD=X",
  "USDCHF=X", "NZDUSD=X", "EURJPY=X", "GBPJPY=X", "XAUUSD=X",
]);

// ── GET /api/stream/status ──────────────────────────────────────────────────────
// 必须注册在 /stream/:symbol 之前，否则 "status" 会被当成 :symbol 捕获

router.get("/stream/status", (_req: Request, res: Response): void => {
  res.json({
    clients: sseManager.getClientCount(),
    clientList: sseManager.getStatus(),
    candles: candleStore.getStatus(),
    activeSymbols: candleStore.getActiveSymbols(),
    endpoint: "Binance USDT-M 永续 fstream.binance.com（不可达时回退官方归档 data.binance.vision）",
  });
});

// ── GET /api/stream/:symbol ─────────────────────────────────────────────────────

router.get("/stream/:symbol", (req: Request, res: Response): void => {
  const symbolParam = req.params.symbol;
  const symbol = (typeof symbolParam === "string" ? symbolParam : symbolParam?.[0] ?? "").toUpperCase();
  const tfsParam = req.query.timeframes as string | undefined;

  if (!symbol) {
    res.status(400).json({ error: "symbol path param is required" });
    return;
  }

  // 解析请求的周期（逗号分隔），默认全部
  const timeframes = tfsParam
    ? tfsParam.split(",").map((t) => t.trim()).filter((t) => ALL_TIMEFRAMES.includes(t))
    : [...ALL_TIMEFRAMES];

  if (timeframes.length === 0) {
    res.status(400).json({ error: "No valid timeframes requested" });
    return;
  }

  // 为该品种订阅对应的实时数据源
  if (CRYPTO_SYMBOLS.has(symbol)) {
    binanceWs.subscribe(symbol, timeframes);
  } else if (FOREX_SYMBOLS.has(symbol)) {
    forexWs.subscribe(symbol, timeframes);
  }

  // 注册 SSE 客户端 —— 这一步会设置响应头并开始推流
  sseManager.addClient(res, symbol, timeframes);
});

export default router;
