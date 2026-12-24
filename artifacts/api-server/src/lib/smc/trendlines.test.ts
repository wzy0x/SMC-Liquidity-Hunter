import { analyzeTrendlines } from "./trendlines.js";
import type { Candle, StructurePoint } from "./types.js";

/** 沿给定斜率生成窄幅横盘噪声 + 锚点摆动点 */
function makeSeries(slope: number, anchorIdx: number[]): { candles: Candle[]; pivots: StructurePoint[] } {
  const n = 60;
  const candles: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const mid = 100 + slope * i;
    candles.push({
      time: 1700000000 + i * 14400,
      open: mid - 0.3,
      high: mid + 0.35,
      low: mid - 0.35,
      close: mid,
      volume: 100,
    });
  }
  const pivots: StructurePoint[] = anchorIdx.map((i, k) => ({
    index: i,
    time: candles[i].time,
    price: candles[i].low,
    type: k % 2 === 0 ? "HL" : "LL",
    confirmed: true,
  }));
  return { candles, pivots };
}

console.log("1. 多触点平缓上升支撑线");
const gentle = makeSeries(0.2, [5, 20, 35, 50]);
const lines = analyzeTrendlines(gentle.candles, gentle.pivots, "4h");
if (lines.length !== 1 || lines[0].kind !== "support") throw new Error("expected one support trendline");
if (lines[0].touches < 3) throw new Error(`touches too few: ${lines[0].touches}`);
if (lines[0].angleDeg < 3 || lines[0].angleDeg > 45) throw new Error(`angle out of range: ${lines[0].angleDeg}`);
console.log(`  ✓ ${lines[0].touches} 触 · ${lines[0].angleDeg.toFixed(1)}°`);

console.log("2. 仅两触点的连线被过滤");
const twoTouch = makeSeries(0.2, [5, 50]);
const lines2 = analyzeTrendlines(twoTouch.candles, twoTouch.pivots, "4h");
if (lines2.length !== 0) throw new Error(`expected no trendline, got ${lines2.length}`);
console.log("  ✓ 两触点连线已忽略");

console.log("3. 角度超过 45° 的陡线被过滤");
const steep = makeSeries(0.45, [5, 20, 35, 50]);
const lines3 = analyzeTrendlines(steep.candles, steep.pivots, "4h");
if (lines3.length !== 0) throw new Error(`expected steep line rejected, got ${JSON.stringify(lines3)}`);
console.log("  ✓ 陡线已排除");
