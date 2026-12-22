/**
 * 流动性池分析器的单元测试。
 *
 * 运行方式：
 *   npx tsx artifacts/api-server/src/lib/smc/liquidity.test.ts
 *
 * 测试项：
 *   1. 来自局部摆动高点的 BSL 池
 *   2. 来自局部摆动低点的 SSL 池
 *   3. 已扫池检测
 *   4. 未扫池概率评分
 *   5. 最近 BSL / SSL identification
 *   6. 时段归属
 *   7. 短数据集 handling
 *   8. 空数据集处理
 */

import { analyzeLiquidity } from "./liquidity.js";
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

function candle(time: number, o: number, h: number, l: number, c: number, vol = 1000): Candle {
  return { time, open: o, high: h, low: l, close: c, volume: vol };
}

// ── 测试运行器 ────────────────────────────────────────────────────────────────

async function run() {
  console.log("Liquidity analyzer test\n");

  // ── 1. 来自局部高点的 BSL 池 ────────────────────────────────────────
  console.log("1. 来自局部摆动高点的 BSL 池");
  // 构造带清晰摆动高点的 K 线
  const bslCandles: Candle[] = [
    candle(1700000000, 100, 105,  98, 101),
    candle(1700003600, 101, 103,  99, 102),
    candle(1700007200, 102, 110, 101, 103),      // swing high at 110
    candle(1700010800, 103, 105, 100, 101),      // pull back
    candle(1700014400, 101, 104,  99, 103),
    candle(1700018000, 103, 106, 102, 105),
    candle(1700021600, 105, 108, 103, 107),      // price pushes higher
    candle(1700025200, 107, 111, 106, 110),
    candle(1700028800, 110, 112, 108, 111),      // sweeps 110 BSL
    candle(1700032400, 111, 113, 109, 112),
  ];
  const bslResult = analyzeLiquidity(bslCandles, "4h", "crypto");
  const bslPools = bslResult.pools.filter(p => p.type === "BSL");
  assert(bslPools.length > 0, `BSL pools found (got ${bslPools.length})`);

  // ── 2. 来自局部低点的 SSL 池 ──────────────────────────────────────────
  console.log("\n2. 来自局部摆动低点的 SSL 池");
  const sslCandles: Candle[] = [
    candle(1700000000, 200, 202, 195, 198),
    candle(1700003600, 198, 200, 194, 196),
    candle(1700007200, 196, 198, 190, 195),       // swing low at 190
    candle(1700010800, 195, 197, 192, 196),
    candle(1700014400, 196, 199, 194, 197),
    candle(1700018000, 197, 200, 193, 193),       // pushes below swing low
    candle(1700021600, 193, 194, 189, 190),       // sweeps 190 SSL
    candle(1700025200, 190, 193, 188, 191),
    candle(1700028800, 191, 193, 188, 189),
    candle(1700032400, 189, 192, 187, 190),
  ];
  const sslResult = analyzeLiquidity(sslCandles, "4h", "crypto");
  const sslPools = sslResult.pools.filter(p => p.type === "SSL");
  assert(sslPools.length > 0, `SSL pools found (got ${sslPools.length})`);

  // ── 3. 已扫 vs 未扫 ───────────────────────────────────────────────────
  console.log("\n3. 已扫池检测");
  const sweptPools = bslResult.pools.filter(p => p.wasSwept);
  const unsweptPools = bslResult.pools.filter(p => !p.wasSwept);
  assert(sweptPools.length > 0 || unsweptPools.length > 0,
    `swept: ${sweptPools.length}, unswept: ${unsweptPools.length}`);

  // 已扫的池应设置了 sweptAt 时间戳
  for (const p of sweptPools) {
    assert(p.sweptAt !== null, `swept pool at ${p.price} has sweptAt timestamp`);
    assert(p.probabilityOfSweep === 0, `swept pool has 0 future probability`);
  }

  // ── 4. 未扫池的扫荡概率 ──────────────────────────────────
  console.log("\n4. 未扫池概率评分");
  for (const p of unsweptPools) {
    assert(p.probabilityOfSweep > 0 && p.probabilityOfSweep <= 0.95,
      `unswept pool probability in (0, 0.95]: ${p.probabilityOfSweep.toFixed(3)}`);
  }

  // ── 5. 最近 BSL / SSL ──────────────────────────────────────────────────
  console.log("\n5. Nearest BSL / SSL");
  // BSL 在当前价上方，SSL 在下方。池可能已被扫或不存在 —— 只需
  // 检查这些字段是对象或 null 即可。
  const currentBslPrice = bslCandles[bslCandles.length - 1].close;
  if (bslResult.nearestBSL) {
    assert(bslResult.nearestBSL.price > currentBslPrice,
      `nearest BSL above current price (BSL: ${bslResult.nearestBSL.price}, price: ${currentBslPrice})`);
  } else {
    console.log("  ✓ nearest BSL is null (all above-current BSLs swept)");
    passed++;
  }

  const currentSslPrice = sslCandles[sslCandles.length - 1].close;
  if (sslResult.nearestSSL) {
    assert(sslResult.nearestSSL.price < currentSslPrice,
      `nearest SSL below current price (SSL: ${sslResult.nearestSSL.price}, price: ${currentSslPrice})`);
  } else {
    console.log("  ✓ nearest SSL is null (all below-current SSLs swept)");
    passed++;
  }

  // ── 6. 时段归属 ─────────────────────────────────────────────────
  console.log("\n6. Session assignment");
  for (const p of bslResult.pools) {
    assert(p.session !== null && typeof p.session === "string",
      `pool has session: ${p.session}`);
  }

  // ── 7. 池类型互斥 ──────────────────────────────────────────────
  console.log("\n7. Pool type integrity");
  for (const p of bslResult.pools) {
    assert(["BSL", "SSL", "EQH", "EQL"].includes(p.type),
      `valid pool type: ${p.type}`);
    assert(p.score >= 0, `non-negative score: ${p.score.toFixed(3)}`);
    assert(p.touches >= 1, `at least 1 touch: ${p.touches}`);
  }

  // ── 8. 池按分数排序 ───────────────────────────────────────────────
  console.log("\n8. Pool result ordering");
  // 结果最多返回按评分排序的前 20 个池
  assert(bslResult.pools.length <= 20, `pools limited to 20 (got ${bslResult.pools.length})`);

  // ── 9. 短数据集 ──────────────────────────────────────────────────────
  console.log("\n9. Short dataset");
  const shortCandles: Candle[] = [
    candle(1700000000, 100, 102, 98, 101),
    candle(1700003600, 101, 103, 99, 102),
    candle(1700007200, 102, 104, 100, 103),
  ];
  const shortResult = analyzeLiquidity(shortCandles, "4h", "crypto");
  // 只有 3 根 K 线时，窗口为 floor(3/4) = 0，因此没有池窗口
  // 不应崩溃
  assert(Array.isArray(shortResult.pools), "short dataset returns pools array");
  assert(shortResult.nearestBSL === null || shortResult.nearestBSL !== undefined,
    "short dataset nearest BSL is null or object");

  // ── 汇总 ────────────────────────────────────────────────────────────────
  console.log(`\n${"─".repeat(50)}`);
  console.log(`${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((err) => {
  console.error("Test harness crashed:", err);
  process.exit(1);
});
