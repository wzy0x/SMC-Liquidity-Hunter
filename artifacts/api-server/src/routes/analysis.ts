import { Router, type IRouter } from "express";
import { fetchBinanceCandles, fetchBinanceDailyCandles } from "../lib/fetchers/binance.js";
import { fetchYahooCandles, fetchYahooDailyCandles } from "../lib/fetchers/yahoo.js";
import { buildReport } from "../lib/smc/report.js";

const router: IRouter = Router();

// ── 轻量级进程内 TTL 缓存 ────────────────────────────────────────────────────
// 缓存 OHLCV + 报告响应 60 秒。
// 键：market|symbol|timeframe|correlatedSymbol
// 不需要任何外部基础设施 —— 纯进程内 Map。

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60_000;

function cacheKey(market: string, symbol: string, tf: string, corrSym?: string): string {
  return `${market}|${symbol}|${tf}|${corrSym ?? ""}`;
}

function getCached(key: string): unknown | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) { cache.delete(key); return null; }
  return entry.data;
}

function setCached(key: string, data: unknown): void {
  // 缓存条目过多（>500）时淘汰最旧的条目，避免内存泄漏
  if (cache.size > 500) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

// ── 加密货币分析 ──────────────────────────────────────────────────────────────

router.get("/analysis/crypto", async (req, res): Promise<void> => {
  const symbol = Array.isArray(req.query.symbol) ? req.query.symbol[0] : req.query.symbol;
  const timeframe = Array.isArray(req.query.timeframe)
    ? req.query.timeframe[0]
    : (req.query.timeframe ?? "4h");
  const correlatedSymbol = Array.isArray(req.query.correlatedSymbol)
    ? req.query.correlatedSymbol[0]
    : req.query.correlatedSymbol;

  if (!symbol || typeof symbol !== "string") {
    res.status(400).json({ error: "symbol query param is required" });
    return;
  }

  const tf      = typeof timeframe          === "string" ? timeframe          : "4h";
  const corrSym = typeof correlatedSymbol   === "string" ? correlatedSymbol   : undefined;
  const key     = cacheKey("crypto", symbol, tf, corrSym);

  const cached = getCached(key);
  if (cached) { res.json(cached); return; }

  try {
    const [candles, dailyCandles, correlatedCandles] = await Promise.all([
      fetchBinanceCandles(symbol, tf),
      fetchBinanceDailyCandles(symbol),
      corrSym ? fetchBinanceCandles(corrSym, tf) : Promise.resolve(undefined),
    ]);

    const report = buildReport(candles, symbol, "crypto", tf, {
      dailyCandles,
      correlatedCandles: correlatedCandles ?? undefined,
      primarySymbol: symbol,
      correlatedSymbol: corrSym,
    });

    setCached(key, report);
    res.json(report);
  } catch (err) {
    req.log.error({ err, symbol }, "Failed to fetch crypto analysis");
    const message = err instanceof Error ? err.message : "Unknown error";
    res.status(500).json({ error: `Failed to analyze ${symbol}: ${message}` });
  }
});

// ── 外汇分析 ──────────────────────────────────────────────────────────────────

router.get("/analysis/forex", async (req, res): Promise<void> => {
  const symbol = Array.isArray(req.query.symbol) ? req.query.symbol[0] : req.query.symbol;
  const timeframe = Array.isArray(req.query.timeframe)
    ? req.query.timeframe[0]
    : (req.query.timeframe ?? "4h");
  const correlatedSymbol = Array.isArray(req.query.correlatedSymbol)
    ? req.query.correlatedSymbol[0]
    : req.query.correlatedSymbol;

  if (!symbol || typeof symbol !== "string") {
    res.status(400).json({ error: "symbol query param is required" });
    return;
  }

  const tf      = typeof timeframe          === "string" ? timeframe          : "4h";
  const corrSym = typeof correlatedSymbol   === "string" ? correlatedSymbol   : undefined;
  const key     = cacheKey("forex", symbol, tf, corrSym);

  const cached = getCached(key);
  if (cached) { res.json(cached); return; }

  try {
    const [candles, dailyCandles, correlatedCandles] = await Promise.all([
      fetchYahooCandles(symbol, tf),
      fetchYahooDailyCandles(symbol),
      corrSym ? fetchYahooCandles(corrSym, tf) : Promise.resolve(undefined),
    ]);

    const report = buildReport(candles, symbol, "forex", tf, {
      dailyCandles,
      correlatedCandles: correlatedCandles ?? undefined,
      primarySymbol: symbol,
      correlatedSymbol: corrSym,
    });

    setCached(key, report);
    res.json(report);
  } catch (err) {
    req.log.error({ err, symbol }, "Failed to fetch forex analysis");
    const message = err instanceof Error ? err.message : "Unknown error";
    res.status(500).json({ error: `Failed to analyze ${symbol}: ${message}` });
  }
});

/**
 * 更新（或创建）缓存的报告。实时管线在 K 线收盘时用它预热缓存，
 * 这样下一次 REST 轮询无需访问 Yahoo Finance 就能拿到最新的 SMC 报告。
 */
export function updateCachedReport(
  market: "crypto" | "forex",
  symbol: string,
  timeframe: string,
  correlatedSymbol: string | undefined,
  report: unknown,
): void {
  const key = cacheKey(market, symbol, timeframe, correlatedSymbol);
  setCached(key, report);
}

export default router;
