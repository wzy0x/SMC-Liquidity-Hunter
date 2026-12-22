/**
 * 把 Binance 风格的加密货币品种映射为 Alpaca 与 TradingView 图表格式。
 * 始终使用模拟盘 URL（AlpacaAdapter 只支持模拟盘）。
 */

const CRYPTO_SYMBOL_MAP: Record<string, { alpaca: string; tradingview: string }> = {
  BTCUSDT: { alpaca: "BTC/USD", tradingview: "BINANCE:BTCUSDT" },
  BTCUSD:  { alpaca: "BTC/USD", tradingview: "BINANCE:BTCUSDT" },
  ETHUSDT: { alpaca: "ETH/USD", tradingview: "BINANCE:ETHUSDT" },
  ETHUSD:  { alpaca: "ETH/USD", tradingview: "BINANCE:ETHUSDT" },
  SOLUSDT: { alpaca: "SOL/USD", tradingview: "BINANCE:SOLUSDT" },
  SOLUSD:  { alpaca: "SOL/USD", tradingview: "BINANCE:SOLUSDT" },
  BNBUSDT: { alpaca: "BNB/USD", tradingview: "BINANCE:BNBUSDT" },
  BNBUSD:  { alpaca: "BNB/USD", tradingview: "BINANCE:BNBUSDT" },
  XRPUSDT: { alpaca: "XRP/USD", tradingview: "BINANCE:XRPUSDT" },
  XRPUSD:  { alpaca: "XRP/USD", tradingview: "BINANCE:XRPUSDT" },
  ADAUSDT: { alpaca: "ADA/USD", tradingview: "BINANCE:ADAUSDT" },
  ADAUSD:  { alpaca: "ADA/USD", tradingview: "BINANCE:ADAUSDT" },
  DOGEUSDT:{ alpaca: "DOGE/USD", tradingview: "BINANCE:DOGEUSDT" },
  DOGEUSD: { alpaca: "DOGE/USD", tradingview: "BINANCE:DOGEUSDT" },
};

/** 把 Binance 风格品种映射为 Alpaca 的 BTC/USD 格式，未映射则返回 null。 */
export function toAlpacaSymbol(symbol: string): string | null {
  return CRYPTO_SYMBOL_MAP[symbol.toUpperCase()]?.alpaca ?? null;
}

/** 映射为 TradingView 品种格式（如 BINANCE:BTCUSDT），未映射则返回 null。 */
export function toTradingViewSymbol(symbol: string): string | null {
  return CRYPTO_SYMBOL_MAP[symbol.toUpperCase()]?.tradingview ?? null;
}

/** 为给品种构建 Alpaca 模拟盘 TradingView 图表 URL。 */
export function alpacaChartUrl(symbol: string): string | null {
  const alpacaSymbol = toAlpacaSymbol(symbol);
  if (!alpacaSymbol) return null;
  return `https://app.alpaca.markets/trade/${alpacaSymbol}`;
}

/** 检查该品种能否被绘图（Alpaca 或 TradingView 均可）。 */
export function isChartable(symbol: string): boolean {
  return toAlpacaSymbol(symbol) !== null;
}
