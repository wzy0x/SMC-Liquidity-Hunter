import { analyzeVolumeLiquidity } from "./volume-liquidity.js";
import type { Candle } from "./types.js";

function makeCandles(): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < 60; i++) {
    out.push({
      time: 1700000000 + i * 14400,
      open: price,
      high: price + 2,
      low: price - 2,
      close: price,
      volume: 100,
    });
    price += i % 4 < 2 ? 0.5 : -0.5;
  }
  // 两根显著放量极值 K 线
  out[45].high = 130;
  out[45].volume = 300;
  out[50].low = 70;
  out[50].volume = 250;
  return out;
}

console.log("1. 放量高低点识别");
const candles = makeCandles();
const levels = analyzeVolumeLiquidity(candles, "4h");
const high = levels.find((l) => l.index === 45);
const low = levels.find((l) => l.index === 50);
if (!high || high.kind !== "high" || Math.abs(high.price - 130) > 1e-9) throw new Error("missing volume high at 45");
if (!low || low.kind !== "low" || Math.abs(low.price - 70) > 1e-9) throw new Error("missing volume low at 50");
if (Math.abs(high.volRatio - 3) > 0.05) throw new Error(`unexpected volRatio ${high.volRatio}`);
if (high.swept || low.swept) throw new Error("should not be swept");
if (levels.length !== 2) throw new Error(`unexpected levels ${levels.length}`);
console.log(`  ✓ 2 个放量极值，volRatio=${high.volRatio.toFixed(2)}/${low.volRatio.toFixed(2)}`);

console.log("2. 后续影线穿透标记为已扫");
const swept = makeCandles();
swept[52].high = 131;
const levels2 = analyzeVolumeLiquidity(swept, "4h");
if (!levels2.find((l) => l.index === 45 && l.swept)) throw new Error("expected swept high at 45");
console.log("  ✓ 已扫标记正确");

console.log("3. 低成交量极值不计入");
const quiet = makeCandles();
quiet[45].volume = 120;
quiet[50].volume = 120;
const levels3 = analyzeVolumeLiquidity(quiet, "4h");
if (levels3.length !== 0) throw new Error(`expected no levels, got ${levels3.length}`);
console.log("  ✓ 1.2× 均量被过滤");
