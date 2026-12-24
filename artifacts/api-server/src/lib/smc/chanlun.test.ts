import { mergeCandles, findFractals, buildStrokes, analyzeChanLiquidity } from "./chanlun.js";
import type { Candle } from "./types.js";

function bar(time: number, high: number, low: number, volume = 100): Candle {
  return { time, open: (high + low) / 2, high, low, close: (high + low) / 2, volume };
}

console.log("1. K 线包含处理");
const merged = mergeCandles([
  bar(1, 10, 5),   // 基准向上
  bar(2, 11, 4),   // 包含前一根（向上合并 → 11/5）
  bar(3, 12, 7),   // 再向上
  bar(4, 9, 2),    // 独立向下
]);
if (merged.length !== 3) throw new Error(`expected 3 merged bars, got ${merged.length}`);
if (merged[0].high !== 11 || merged[0].low !== 5) throw new Error("up merge failed");
console.log("  ✓ 包含关系合并正确");

console.log("2. 顶 / 底分型与确认时刻");
const fs = findFractals(merged);
if (fs.length !== 1 || fs[0].kind !== "top" || fs[0].price !== 12) throw new Error("unexpected fractals");
if (fs[0].confirmedAt !== 3) throw new Error("future function in fractal confirmation");
console.log("  ✓ 分型与右侧确认时刻正确");

console.log("3. 笔端点是一小波的顶/底（而非单根放量 K 线）");
const cs: Candle[] = [];
let t = 1700000000;
// 30 根横盘（低量）
for (let i = 0; i < 30; i++) cs.push(bar(t + i * 14400, 100, 98, 100));
// 底分型（一小波起点）
cs.push(bar(t + 30 * 14400, 99, 95, 100));
cs.push(bar(t + 31 * 14400, 100, 98, 100));
// 一小波上涨 8 根：逐根抬高，其中一根放量大阳线，但最高点是这一小波的顶分型 115
const wave = [
  { h: 102, l: 100, v: 100 }, { h: 104, l: 102, v: 100 }, { h: 106, l: 104, v: 100 },
  { h: 108, l: 106, v: 100 }, { h: 110, l: 108, v: 100 }, { h: 112, l: 110, v: 100 },
  { h: 115, l: 112, v: 320 }, { h: 114, l: 111, v: 120 },
];
for (let i = 0; i < wave.length; i++) cs.push(bar(t + (32 + i) * 14400, wave[i].h, wave[i].l, wave[i].v));
// 回落形成新的底分型
for (let i = 0; i < 14; i++) cs.push(bar(t + (40 + i) * 14400, 110 - i * 0.6, 108 - i * 0.6, 100));
const mc = mergeCandles(cs);
const strokes = buildStrokes(cs, mc, findFractals(mc));
const up = strokes.find((s) => s.direction === "up");
if (!up) throw new Error("missing up stroke");
if (up.end.price !== 115) throw new Error(`stroke top should be 115 (wave high), got ${up.end.price}`);
const chan = analyzeChanLiquidity(cs, "4h");
const highLv = chan.levels.find((l) => l.kind === "high");
if (!highLv || highLv.price !== 115) throw new Error("Chan volume level should mark wave high 115");
console.log(`  ✓ 笔端点=${up.end.price}（整小波高点），放量 ${highLv.volRatio.toFixed(1)}×`);

console.log("4. 分型未确认前不产出未来信号");
const shortCs = cs.slice(0, 36);
const shortRes = analyzeChanLiquidity(shortCs, "4h");
if (shortRes.levels.some((l) => l.time > shortCs[shortCs.length - 1].time)) throw new Error("future level leaked");
console.log("  ✓ 无未来信号");
