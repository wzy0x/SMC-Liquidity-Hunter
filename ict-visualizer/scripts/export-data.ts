/**
 * 导出币安 USDT-M 永续 K 线数据供 ICT 可视化页面使用。
 *
 * 运行：
 *   npx tsx ict-visualizer/scripts/export-data.ts [SYMBOL ...] [--tf 1m,5m,15m,1h,4h,1d]
 */
import fs from "node:fs";
import path from "node:path";
import { fetchBinanceFuturesCandlesWithSource } from "../../artifacts/api-server/src/lib/fetchers/binance.js";
import { SMC_CONFIG } from "../../artifacts/api-server/src/lib/smc/config.js";

const args = process.argv.slice(2);
let symbols = ["BTCUSDT", "ETHUSDT"];
let timeframes = ["1m", "5m", "15m", "1h", "4h", "1d"];
const rest: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--tf" && args[i + 1]) {
    timeframes = args[i + 1].split(",");
    i++;
  } else if (!args[i].startsWith("--")) {
    rest.push(args[i]);
  }
}
if (rest.length > 0) symbols = rest.map((s) => s.toUpperCase());

const outDir = path.resolve(process.cwd(), "ict-visualizer", "data");
fs.mkdirSync(outDir, { recursive: true });

const dailyCache = new Map<string, { candles: unknown[]; source: string }>();

async function main(): Promise<void> {
  for (const sym of symbols) {
    if (!dailyCache.has(sym)) {
      const daily = await fetchBinanceFuturesCandlesWithSource(sym, "1d");
      dailyCache.set(sym, {
        candles: daily.candles.slice(-SMC_CONFIG.maxDailyCandles),
        source: daily.source,
      });
      console.log(`[daily] ${sym}: ${daily.candles.length} 根（${daily.source}）`);
    }
  }

  for (const tf of timeframes) {
    for (const sym of symbols) {
      const fetched = await fetchBinanceFuturesCandlesWithSource(sym, tf);
      const daily = dailyCache.get(sym)!;
      const payload = {
        symbol: sym,
        market: "crypto",
        timeframe: tf,
        source: fetched.source,
        exportedAt: new Date().toISOString(),
        exchange: "Binance USDT-M Perpetual Futures (futures/um)",
        candles: fetched.candles,
        dailyCandles: daily.candles,
      };
      const file = path.join(outDir, `${sym}-${tf}.json`);
      fs.writeFileSync(file, JSON.stringify(payload), "utf8");
      console.log(`[export] ${sym} ${tf}: ${fetched.candles.length} 根（${fetched.source}）-> ${path.relative(process.cwd(), file)}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
