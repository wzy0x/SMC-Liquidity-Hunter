/**
 * 分析桥 —— 把实时 K 线管线接入 SMC 引擎。
 *
 * K 线收盘时我们：
 *   1. 从 K 线存储取出最新的 K 线数组
 *   2. 用这些 K 线运行完整 SMC 引擎（buildReport）
 *   3. 预热 REST 分析缓存，让下一次轮询返回新鲜数据
 *   4. 通过 SSE "report_update" 把 SmcReport 直接推给浏览器
 *
 * 这意味着仪表盘卡片在 K 线收盘时即时更新 —— 无需客户端再向
 * Yahoo Finance 发起一轮重新拉取。
 */

import { candleStore } from "./candle-store.js";
import { sseManager } from "./sse-manager.js";
import { buildReport } from "../smc/report.js";
import { fetchBinanceDailyCandles } from "../fetchers/binance.js";
import { fetchYahooDailyCandles } from "../fetchers/yahoo.js";
import { updateCachedReport } from "../../routes/analysis.js";
import { logger } from "../logger.js";
import type { Candle, Market } from "../smc/types.js";

// ── 事件接线 ─────────────────────────────────────────────────────────────────────

candleStore.on("candleClosed", async (evt: { symbol: string; timeframe: string; candle: Candle }) => {
  const { symbol, timeframe } = evt;

  // 根据品种格式判断市场类型
  const market = detectMarket(symbol);
  if (!market) return;
  if (!VALID_TFS.has(timeframe)) return;

  try {
    // 从存储获取完整 K 线历史（回补 + 实时）
    const candles = candleStore.getCandles(symbol, timeframe);
    if (candles.length < 10) {
      logger.debug({ symbol, timeframe, count: candles.length }, "Skipping report rebuild — insufficient candles");
      return;
    }

    // 拉取日线用于高周期偏好（尽力而为，可能失败）
    let dailyCandles: Candle[] | undefined;
    try {
      dailyCandles = market === "crypto"
        ? await fetchBinanceDailyCandles(symbol)
        : await fetchYahooDailyCandles(symbol);
    } catch {
      logger.debug({ symbol }, "Daily candles unavailable for report rebuild, using fallback");
    }

    // 用最新 K 线重建完整 SMC 报告
    const report = buildReport(candles, symbol, market, timeframe, {
      dailyCandles,
    });

    // 预热 REST 缓存，让下一次轮询返回这份最新报告
    updateCachedReport(market, symbol, timeframe, undefined, report);

    // 把报告推给所有关注该品种的浏览器
    sseManager.broadcastReport(symbol, timeframe, report);

    logger.info({
      symbol,
      timeframe,
      market,
      price: report.currentPrice,
      bias: report.structure.bias,
    }, "SMC report rebuilt after candle close");
  } catch (err) {
    logger.error({ err, symbol, timeframe }, "Failed to rebuild SMC report on candle close");
  }
});

// ── 守卫 ────────────────────────────────────────────────────────────────────────

/** 根据命名约定判断品种是加密货币还是外汇。 */
function detectMarket(symbol: string): Market | null {
  if (symbol.endsWith("=X") || symbol.includes("=X")) return "forex";
  if (symbol.endsWith("USDT")) return "crypto";
  // 对照已知集合检查
  if (CRYPTO_SYMBOLS.has(symbol)) return "crypto";
  if (FOREX_SYMBOLS.has(symbol)) return "forex";
  return null;
}

const CRYPTO_SYMBOLS = new Set([
  "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT",
  "ADAUSDT", "DOGEUSDT", "AVAXUSDT", "DOTUSDT", "LINKUSDT",
]);

const FOREX_SYMBOLS = new Set([
  "EURUSD=X", "GBPUSD=X", "USDJPY=X", "AUDUSD=X", "USDCAD=X",
  "USDCHF=X", "NZDUSD=X", "EURJPY=X", "GBPJPY=X", "XAUUSD=X",
]);

const VALID_TFS = new Set(["1m", "5m", "15m", "1h", "4h", "1d", "1w"]);
