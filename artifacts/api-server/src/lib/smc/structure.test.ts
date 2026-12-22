/**
 * ICT 市场结构分析器的单元测试。
 *
 * 运行方式：
 *   npx tsx artifacts/api-server/src/lib/smc/structure.test.ts
 */

import { analyzeStructure } from "./structure.js";
import type { Candle } from "./types.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string): void {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${label}`);
    failed++;
  }
}

function c(time: number, o: number, h: number, l: number, cl: number, vol = 1000): Candle {
  return { time, open: o, high: h, low: l, close: cl, volume: vol };
}

/**
 * 构造横盘前奏以播种合理的 ATR 值。
 * 否则第一根尖峰会设定自己的 ATR，产生巨大的
 * 噪声阈值，把附近的柱都吞掉。
 */
function preamble(base: number, count: number): Candle[] {
  const candles: Candle[] = [];
  let t = 1700000000;
  for (let i = 0; i < count; i++) {
    candles.push(c(t, base, base + 0.3, base - 0.3, base + 0.1));
    t += 3600;
  }
  return candles;
}

/**
 * 纯阶梯式上升趋势。每一步产生一个 HH（尖峰）和一个 HL
 * （回调）。每步 12 根柱，让相邻回调低点相隔 12 根柱 ——
 * 略微超出回看 5（±5 = 11 根柱）窗口，因此它们永不
 * 互相干扰。
 *
 * 尖峰柱的低点位于回抽区之上，避免干扰
 * 回调低点摆动检测。
 */
function buildUptrend(steps: number): Candle[] {
  const candles = preamble(100, 30);
  let t = candles[candles.length - 1].time + 3600;
  let level = 100;

  for (let s = 0; s < steps; s++) {
    // 当前水平的 2 根横盘柱
    candles.push(c(t, level, level + 0.3, level - 0.3, level + 0.1)); t += 3600;
    candles.push(c(t, level + 0.1, level + 0.4, level - 0.2, level + 0.15)); t += 3600;

    // 1 根位移尖峰 → HH 摆动点（低点远高于回调区）
    const spike = level + 12;
    candles.push(c(t, level + 0.15, spike, level + 4.0, spike - 0.3)); t += 3600;

    // 1 根深度回调 → HL 摆动点（其窗口内明显最低点）
    candles.push(c(t, spike - 0.3, spike - 6, level - 3.0, level + 1.5)); t += 3600;

    // 8 根恢复/整理柱 —— 低点远高于摆动低点
    candles.push(c(t, level + 1.5, level + 3.0, level + 1.0, level + 2.2)); t += 3600;
    candles.push(c(t, level + 2.2, level + 3.2, level + 1.3, level + 2.5)); t += 3600;
    candles.push(c(t, level + 2.5, level + 3.5, level + 1.8, level + 3.0)); t += 3600;
    candles.push(c(t, level + 3.0, level + 3.8, level + 2.0, level + 3.3)); t += 3600;
    candles.push(c(t, level + 3.3, level + 4.0, level + 2.5, level + 3.5)); t += 3600;
    candles.push(c(t, level + 3.5, level + 4.0, level + 2.8, level + 3.7)); t += 3600;
    candles.push(c(t, level + 3.7, level + 4.0, level + 3.0, level + 3.8)); t += 3600;
    candles.push(c(t, level + 3.8, level + 4.2, level + 3.3, level + 4.0)); t += 3600;

    level += 3;
    t += 3600;
  }
  return candles;
}

function buildDowntrend(steps: number): Candle[] {
  const candles = preamble(200, 30);
  let t = candles[candles.length - 1].time + 3600;
  let level = 200;

  for (let s = 0; s < steps; s++) {
    // 2 根横盘柱
    candles.push(c(t, level, level + 0.3, level - 0.3, level - 0.1)); t += 3600;
    candles.push(c(t, level - 0.1, level + 0.2, level - 0.4, level - 0.15)); t += 3600;

    // 1 根位移尖峰 → LL 摆动点（高点远低于回抽区）
    const spike = level - 12;
    candles.push(c(t, level - 0.15, level - 4.0, spike, spike + 0.3)); t += 3600;

    // 1 根回调 → LH 摆动点（其窗口内明显最高点）
    candles.push(c(t, spike + 0.3, level + 3.0, spike + 6, level - 1.5)); t += 3600;

    // 8 根恢复柱 —— 高点低于摆动高点
    candles.push(c(t, level - 1.5, level - 1.0, level - 3.0, level - 2.2)); t += 3600;
    candles.push(c(t, level - 2.2, level - 1.3, level - 3.2, level - 2.5)); t += 3600;
    candles.push(c(t, level - 2.5, level - 1.8, level - 3.5, level - 3.0)); t += 3600;
    candles.push(c(t, level - 3.0, level - 2.0, level - 3.8, level - 3.3)); t += 3600;
    candles.push(c(t, level - 3.3, level - 2.5, level - 4.0, level - 3.5)); t += 3600;
    candles.push(c(t, level - 3.5, level - 2.8, level - 4.0, level - 3.7)); t += 3600;
    candles.push(c(t, level - 3.7, level - 3.0, level - 4.0, level - 3.8)); t += 3600;
    candles.push(c(t, level - 3.8, level - 3.3, level - 4.2, level - 4.0)); t += 3600;

    level -= 3;
    t += 3600;
  }
  return candles;
}

function buildRanging(count: number): Candle[] {
  const candles = preamble(150, 30);
  let t = candles[candles.length - 1].time + 3600;
  for (let i = 0; i < count; i++) {
    const mid = 150 + Math.sin(i * 0.15) * 2;
    const o = mid + (Math.random() - 0.5) * 0.4;
    const cl = mid + (Math.random() - 0.5) * 0.4;
    candles.push(c(t, o, Math.max(o, cl) + 0.3, Math.min(o, cl) - 0.3, cl));
    t += 3600;
  }
  return candles;
}

/**
 * 反转形态：上升趋势 → CHoCH → 看跌 BOS。
 *
 * 阶段 1：3 步上升趋势（HH → HL 序列）
 * 阶段 2：形成 LH（失败的 HH）→ 看跌 CHoCH
 * 阶段 3：LL 跌破上一个 HL → 看跌 BOS
 */
function buildReversal(): Candle[] {
  const candles = preamble(100, 30);
  let t = candles[candles.length - 1].time + 3600;

  // ── 阶段 1：3 步上升趋势（每步 12 根柱，与 buildUptrend 相同） ──────────
  let level = 100;
  for (let s = 0; s < 3; s++) {
    candles.push(c(t, level, level + 0.3, level - 0.3, level + 0.1)); t += 3600;
    candles.push(c(t, level + 0.1, level + 0.4, level - 0.2, level + 0.15)); t += 3600;
    const spike = level + 12;
    candles.push(c(t, level + 0.15, spike, level + 4.0, spike - 0.3)); t += 3600;
    candles.push(c(t, spike - 0.3, spike - 6, level - 3.0, level + 1.5)); t += 3600;
    candles.push(c(t, level + 1.5, level + 3.0, level + 1.0, level + 2.2)); t += 3600;
    candles.push(c(t, level + 2.2, level + 3.2, level + 1.3, level + 2.5)); t += 3600;
    candles.push(c(t, level + 2.5, level + 3.5, level + 1.8, level + 3.0)); t += 3600;
    candles.push(c(t, level + 3.0, level + 3.8, level + 2.0, level + 3.3)); t += 3600;
    candles.push(c(t, level + 3.3, level + 4.0, level + 2.5, level + 3.5)); t += 3600;
    candles.push(c(t, level + 3.5, level + 4.0, level + 2.8, level + 3.7)); t += 3600;
    candles.push(c(t, level + 3.7, level + 4.0, level + 3.0, level + 3.8)); t += 3600;
    candles.push(c(t, level + 3.8, level + 4.2, level + 3.3, level + 4.0)); t += 3600;
    level += 3;
  }
  // 上升趋势后：lastHH ≈ 118，lastHL ≈ 106（level≈112-3=109，HL 低点≈109-3=106）

  // ── 阶段 2：LH 尖峰 —— 未能创新高（看跌 CHoCH） ──────────
  candles.push(c(t, level, level + 0.3, level - 0.3, level + 0.1)); t += 3600;
  candles.push(c(t, level + 0.1, level + 0.4, level - 0.2, level + 0.15)); t += 3600;
  // LH 峰值远低于上一个 HH（约 118）—— 这是 CHoCH 触发点
  const lhPeak = level + 5;
  candles.push(c(t, level + 0.15, lhPeak, level + 3.0, lhPeak - 0.3)); t += 3600;
  // 回调 + 延续
  candles.push(c(t, lhPeak - 0.3, lhPeak - 4, level - 3.0, level + 0.5)); t += 3600;

  // ── 阶段 3：LL 尖峰 —— 跌破上一个 HL（约 106）→ 看跌 BOS ──────────
  candles.push(c(t, level + 0.5, level + 1.5, level - 4.0, level - 2.0)); t += 3600;
  candles.push(c(t, level - 2.0, level - 0.5, level - 6.0, level - 4.0)); t += 3600;
  candles.push(c(t, level - 4.0, level - 2.0, level - 8.0, level - 5.0)); t += 3600;
  // 大幅 LL 尖峰 —— 远跌破上一个 HL
  candles.push(c(t, level - 5.0, level - 2.0, level - 13.0, level - 10.0)); t += 3600;
  // LL 之后的恢复
  candles.push(c(t, level - 10.0, level - 6.0, level - 10.5, level - 7.0)); t += 3600;
  candles.push(c(t, level - 7.0, level - 4.0, level - 7.5, level - 5.0)); t += 3600;
  candles.push(c(t, level - 5.0, level - 3.0, level - 5.5, level - 4.0)); t += 3600;

  return candles;
}

// ── 测试 ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log("Structure analyzer test\n");

  // ── 1. 清晰上升趋势 → 看涨偏好 ───────────────────────────────────────
  console.log("1. Uptrend (12 steps + 30 preamble = ~150 bars)");
  const bullCandles = buildUptrend(12);
  const bull = analyzeStructure(bullCandles, "4h");
  console.log(`    bias=${bull.bias} conf=${bull.confidence.toFixed(3)} pivots=${bull.pivots.length} breaks=${bull.breaks.length} phase=${bull.phase}`);
  assert(bull.bias === "bullish", `uptrend bias (got: ${bull.bias})`);
  assert(bull.pivots.length > 0, `pivots detected (${bull.pivots.length})`);

  // ── 2. 清晰下降趋势 → 看跌偏好 ─────────────────────────────────────
  console.log("\n2. Downtrend (12 steps + preamble)");
  const bearCandles = buildDowntrend(12);
  const bear = analyzeStructure(bearCandles, "4h");
  console.log(`    bias=${bear.bias} conf=${bear.confidence.toFixed(3)} pivots=${bear.pivots.length} breaks=${bear.breaks.length} phase=${bear.phase}`);
  assert(bear.bias === "bearish", `downtrend bias (got: ${bear.bias})`);

  // ── 3. 震荡 → 中性 ──────────────────────────────────────────────────
  console.log("\n3. Ranging market");
  const rangingResult = analyzeStructure(buildRanging(120), "4h");
  console.log(`    trend=${rangingResult.trend} bias=${rangingResult.bias} conf=${rangingResult.confidence.toFixed(3)}`);
  assert(rangingResult.trend === "ranging" || rangingResult.bias === "neutral", "ranging detected");

  // ── 4. 短数据集 resilience ────────────────────────────────────────────
  console.log("\n4. Short dataset");
  const short = analyzeStructure(buildUptrend(1), "4h");
  assert(short !== null, "doesn't crash on short data");

  // ── 5. 叙事文本非空 ────────────────────────────────────────────
  console.log("\n5. Narratives");
  assert(bull.narrative.length > 0, `bull: "${bull.narrative.slice(0, 70)}..."`);
  assert(bear.narrative.length > 0, `bear: "${bear.narrative.slice(0, 70)}..."`);

  // ── 6. 阶段取值合法 ──────────────────────────────────────────────
  console.log("\n6. Phase detection");
  const valid = ["accumulation","manipulation","expansion","distribution","continuation","unknown"];
  assert(valid.includes(bull.phase), `bull: ${bull.phase}`);
  assert(valid.includes(bear.phase), `bear: ${bear.phase}`);

  // ── 7. 证据要点 ────────────────────────────────────────────────────
  console.log("\n7. Evidence bullets");
  assert(bull.evidence.length > 0, `bull: [${bull.evidence.join(", ")}]`);
  assert(bear.evidence.length > 0, `bear: [${bear.evidence.join(", ")}]`);

  // ── 8. 置信度边界 [0,1] ─────────────────────────────────────────────
  console.log("\n8. Confidence ∈ [0,1]");
  for (const r of [bull, bear, rangingResult]) {
    assert(r.confidence >= 0 && r.confidence <= 1, `${r.bias}: ${r.confidence.toFixed(3)}`);
  }

  // ── 9. 1m vs 1w 摆动点密度 ─────────────────────────────────────────────
  console.log("\n9. Timeframe pivot density");
  const tf = buildUptrend(10);
  const m1 = analyzeStructure(tf, "1m");
  const w1 = analyzeStructure(tf, "1w");
  console.log(`    1m: ${m1.pivots.length} pivots, 1w: ${w1.pivots.length} pivots`);
  assert(m1.pivots.length >= w1.pivots.length, `1m (${m1.pivots.length}) >= 1w (${w1.pivots.length})`);

  // ── 10. 摆动点类型合法性 ────────────────────────────────────────────────
  console.log("\n10. Pivot type validity");
  for (const p of [...bull.pivots, ...bear.pivots]) {
    assert(["HH","HL","LH","LL"].includes(p.type), `${p.type} @ ${p.price.toFixed(1)}`);
  }

  // ── 11. 价格方向与趋势一致 ──────────────────────────────────────
  console.log("\n11. Price direction");
  assert(bullCandles[bullCandles.length-1].close > bullCandles[0].close, "uptrend prices rise");
  assert(bearCandles[bearCandles.length-1].close < bearCandles[0].close, "downtrend prices fall");

  // ── 12. CHoCH/BOS 检测（反转形态） ─────────────────────────────
  console.log("\n12. Reversal pattern (CHoCH + BOS)");
  const reversal = analyzeStructure(buildReversal(), "4h");
  console.log(`    bias=${reversal.bias} pivots=${reversal.pivots.length} breaks=${reversal.breaks.length} phase=${reversal.phase}`);
  const breakList = reversal.breaks.map(b => `${b.type}_${b.direction}`);
  console.log(`    breaks: [${breakList.join(", ")}]`);
  assert(reversal.pivots.length > 0, "reversal pattern has pivots");
  // 反转应产生若干突破（CHoCH 和/或 BOS）
  assert(reversal.breaks.length > 0, `reversal has breaks: ${breakList.join(", ")}`);

  // ── 汇总 ────────────────────────────────────────────────────────────────
  console.log(`\n${"─".repeat(50)}`);
  console.log(`${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((err) => {
  console.error("Test harness crashed:", err);
  process.exit(1);
});
