/**
 * ICT SMT 背离分析器的单元测试。
 *
 * 运行方式：
 *   npx tsx artifacts/api-server/src/lib/smc/smt.test.ts
 */

import { analyzeSMT } from "./smt.js";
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
 * 构造每根摆动柱都是明确单柱极值的 K 线。
 * 每个“周期”为 12 根柱：10 根横盘 + 1 根摆动柱 + 1 根间隔柱。
 * 所有横盘柱都保持极小区间，因此永远不会在 SMT 回看窗口中
 * 与摆动柱竞争。
 */
function buildHHSequence(highs: number[], t0: number): Candle[] {
  const candles: Candle[] = [];
  let t = t0;
  for (const h of highs) {
    // 5 根横盘柱（区间窄、高点低）
    for (let i = 0; i < 5; i++) {
      candles.push(c(t, 95, 96, 94, 95.5));
      t += 3600;
    }
    // 1 根清晰 HH —— ±5 窗口内唯一高点这么高的柱
    candles.push(c(t, h - 2, h, h - 4, h - 1));
    t += 3600;
    // 再 6 根横盘柱
    for (let i = 0; i < 6; i++) {
      candles.push(c(t, 95, 96, 94, 95.5));
      t += 3600;
    }
  }
  return candles;
}

/**
 * 未能创新高的关联品种（看跌 SMT 形态）。
 * 摆动柱每次保持相同的高点水平。
 */
function buildFailedHHSequence(highs: number[], t0: number): Candle[] {
  const candles: Candle[] = [];
  let t = t0;
  for (const h of highs) {
    for (let i = 0; i < 5; i++) {
      candles.push(c(t, 95, 96, 94, 95.5));
      t += 3600;
    }
    // 高点保持水平（不升高）
    candles.push(c(t, h - 2, 100, h - 4, h - 1)); // peak always 100
    t += 3600;
    for (let i = 0; i < 6; i++) {
      candles.push(c(t, 95, 96, 94, 95.5));
      t += 3600;
    }
  }
  return candles;
}

/**
 * 主品种形成更低低点（看涨 SMT）。
 */
function buildLLSequence(lows: number[], t0: number): Candle[] {
  const candles: Candle[] = [];
  let t = t0;
  for (const lo of lows) {
    for (let i = 0; i < 5; i++) {
      candles.push(c(t, 195, 196, 194, 195.5));
      t += 3600;
    }
    // 清晰 LL —— 窗口内唯一低点这么低的柱
    candles.push(c(t, lo + 2, lo + 4, lo, lo + 1));
    t += 3600;
    for (let i = 0; i < 6; i++) {
      candles.push(c(t, 195, 196, 194, 195.5));
      t += 3600;
    }
  }
  return candles;
}

/**
 * 未能创新低的关联品种（看涨 SMT 形态）。
 */
function buildFailedLLSequence(lows: number[], t0: number): Candle[] {
  const candles: Candle[] = [];
  let t = t0;
  for (const lo of lows) {
    for (let i = 0; i < 5; i++) {
      candles.push(c(t, 195, 196, 194, 195.5));
      t += 3600;
    }
    // 低点保持水平
    candles.push(c(t, 192, 194, 190, 191)); // low always 190
    t += 3600;
    for (let i = 0; i < 6; i++) {
      candles.push(c(t, 195, 196, 194, 195.5));
      t += 3600;
    }
  }
  return candles;
}

// ── 测试运行器 ────────────────────────────────────────────────────────────────

async function run() {
  console.log("SMT Divergence analyzer test\n");

  const t0 = 1700000000;

  // ── 1. 看跌 SMT：主品种创新高，关联品种未确认 ────────────────────
  console.log("1. Bearish SMT (primary HH, correlated fails)");
  const primHigh = buildHHSequence([105, 115, 125], t0);
  const corrFail = buildFailedHHSequence([105, 115, 125], t0 + 100);
  const bearishSmt = analyzeSMT(primHigh, corrFail, "ES", "NQ");
  console.log(`    detected=${bearishSmt.detected} type=${bearishSmt.type} conf=${bearishSmt.confidence.toFixed(3)}`);
  assert(bearishSmt.detected === true, "bearish SMT detected");
  assert(bearishSmt.type === "bearish_smt", `type is bearish_smt (got: ${bearishSmt.type})`);
  assert(bearishSmt.primarySymbol === "ES", "primarySymbol ES");
  assert(bearishSmt.correlatedSymbol === "NQ", "correlatedSymbol NQ");

  // ── 2. 看涨 SMT：主品种创新低，关联品种守住 ────────────────────
  console.log("\n2. Bullish SMT (primary LL, correlated holds)");
  const primLow = buildLLSequence([185, 175, 165], t0);
  const corrHold = buildFailedLLSequence([185, 175, 165], t0 + 100);
  const bullishSmt = analyzeSMT(primLow, corrHold, "ES", "NQ");
  console.log(`    detected=${bullishSmt.detected} type=${bullishSmt.type} conf=${bullishSmt.confidence.toFixed(3)}`);
  assert(bullishSmt.detected === true, "bullish SMT detected");
  assert(bullishSmt.type === "bullish_smt", `type is bullish_smt (got: ${bullishSmt.type})`);

  // ── 3. 两者同步波动时无 SMT ──────────────────────────────────────
  console.log("\n3. No SMT when both move in sync");
  const bothHH = buildHHSequence([105, 115, 125], t0);
  const alsoHH = buildHHSequence([105, 115, 125], t0 + 100);
  const noSmt = analyzeSMT(bothHH, alsoHH, "ES", "NQ");
  console.log(`    detected=${noSmt.detected} type=${noSmt.type}`);
  assert(noSmt.detected === false, "no SMT when both make HH");
  assert(noSmt.type === null, "type is null");
  assert(noSmt.confidence === 0, "confidence is 0");

  // ── 4. 短数据集 → no divergence ──────────────────────────────────────
  console.log("\n4. Short dataset (< 20 bars)");
  const short: Candle[] = [];
  for (let i = 0; i < 10; i++) {
    short.push(c(1700000000 + i * 3600, 100, 101, 99, 100.5));
  }
  const shortSmt = analyzeSMT(short, short, "ES", "NQ");
  assert(shortSmt.detected === false, "short dataset: not detected");
  assert(shortSmt.type === null, "type is null");
  assert(shortSmt.confidence === 0, "confidence is 0");

  // ── 5. 未检测到时的品种透传 ─────────────────────────────────
  console.log("\n5. Symbol passthrough");
  assert(noSmt.primarySymbol === "ES", "primarySymbol present on no-detect");
  assert(noSmt.correlatedSymbol === "NQ", "correlatedSymbol present on no-detect");

  // ── 6. 置信度边界 [0, 0.92] ────────────────────────────────────────
  console.log("\n6. Confidence bounds");
  assert(bearishSmt.confidence > 0.45, `bearish conf > 0.45: ${bearishSmt.confidence.toFixed(3)}`);
  assert(bearishSmt.confidence <= 0.92, `bearish conf ≤ 0.92: ${bearishSmt.confidence.toFixed(3)}`);
  assert(bullishSmt.confidence > 0.45, `bullish conf > 0.45: ${bullishSmt.confidence.toFixed(3)}`);
  assert(bullishSmt.confidence <= 0.92, `bullish conf ≤ 0.92: ${bullishSmt.confidence.toFixed(3)}`);

  // ── 7. 时间字段已设置 ─────────────────────────────────────────────────────
  console.log("\n7. Time field");
  assert(bearishSmt.time !== null && bearishSmt.time > 0,
    `bearish SMT time: ${bearishSmt.time}`);
  assert(bullishSmt.time !== null && bullishSmt.time > 0,
    `bullish SMT time: ${bullishSmt.time}`);

  // ── 汇总 ───────────────────────────────────────────────────────────────
  console.log(`\n${"─".repeat(50)}`);
  console.log(`${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((err) => {
  console.error("Test harness crashed:", err);
  process.exit(1);
});
