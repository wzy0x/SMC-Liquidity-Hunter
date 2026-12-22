import type { Candle, LiquidityPool, LiquidityResult } from "./types.js";
import { SMC_CONFIG } from "./config.js";

function getSession(timestamp: number): string {
  const hour = new Date(timestamp * 1000).getUTCHours();
  if (hour >= 0  && hour < 6)  return "asia";
  if (hour >= 6  && hour < 8)  return "overlap";
  if (hour >= 8  && hour < 12) return "london";
  if (hour >= 12 && hour < 17) return "newYork";
  return "offHours";
}

function getSessionWeight(session: string): number {
  return SMC_CONFIG.sessionWeights[session as keyof typeof SMC_CONFIG.sessionWeights] ?? 1.0;
}

function recencyDecay(index: number, totalBars: number, halfLife: number): number {
  const barsAgo = totalBars - 1 - index;
  return Math.exp(-Math.LN2 * barsAgo / halfLife);
}

/**
 * 流动性池是否已被"取走"（ICT 定义）：
 * 买方流动性（BSL/EQH）—— 任意后续 K 线的最高价刺穿池价位即视为流动性被扫；
 * 卖方流动性（SSL/EQL）—— 任意后续 K 线的最低价穿破池价位即视为流动性被扫。
 * 注意：插针扫荡与收盘突破都属于"流动性被取走"，该池不再是未来目标。
 */
function wasSwept(pool: { price: number; type: string }, candle: Candle): boolean {
  if (pool.type === "BSL" || pool.type === "EQH") return candle.high > pool.price;
  return candle.low < pool.price;
}

/**
 * 估算一个未扫的池在近期被扫荡的概率（0–1）。
 *
 * 因子：
 *  - 距当前价格的距离（指数衰减 —— 越近概率越高）
 *  - 等价位触碰次数（挂单越多越可能被猎杀）
 *  - 时段权重（伦敦 / 纽约时段扫荡更常见）
 *  - 近期度（新形成的池更有参考价值）
 *
 * 高周期偏好一致性与附近 OB/FVG 共振在 report.ts 中做目标排序时
 * 才会应用（那里才有这些上下文）。
 */
function estimateProbabilityOfSweep(
  price: number,
  currentPrice: number,
  touches: number,
  sessW: number,
  decay: number,
): number {
  const distancePct   = Math.abs(price - currentPrice) / currentPrice;
  // 指数距离惩罚：相距 5% ≈ 0.22，相距 1% ≈ 0.74
  const distanceFactor = Math.exp(-distancePct * 30);

  const touchFactor   = Math.min(1, touches / 4) * 0.25;
  const sessionFactor = ((sessW - 0.8) / 0.7) * 0.15;  // normalise 0.8–1.5 → 0–1
  const recencyFactor = decay * 0.15;

  return Math.min(0.95, Math.max(0.05,
    distanceFactor * 0.45 + touchFactor + sessionFactor + recencyFactor,
  ));
}

export function analyzeLiquidity(candles: Candle[], timeframe: string, market: string): LiquidityResult {
  const n          = candles.length;
  const halfLife   = SMC_CONFIG.liquidityHalfLifeBars[timeframe] ?? 200;
  const threshold  = SMC_CONFIG.equalLevelThreshold;
  const pools: LiquidityPool[] = [];

  const currentPrice = candles[n - 1].close;
  const windowSize   = Math.min(20, Math.floor(n / 4));

  for (let i = windowSize; i < n - 1; i++) {
    const hi = candles[i].high;
    const lo = candles[i].low;

    let isLocalHigh = true;
    let isLocalLow  = true;

    for (let j = i - windowSize; j <= Math.min(i + windowSize, n - 1); j++) {
      if (j === i) continue;
      if (candles[j].high >= hi) isLocalHigh = false;
      if (candles[j].low  <= lo) isLocalLow  = false;
    }

    if (isLocalHigh) {
      const session = getSession(candles[i].time);
      const sessW   = getSessionWeight(session);
      const decay   = recencyDecay(i, n, halfLife);

      let touches  = 1;
      let equalTouches = 0;
      let sweptIdx: number | null = null;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(candles[k].high - hi) / hi < threshold * 5) touches++;
        // 等高点：另一根 K 线的高点与当前高点相差在 0.1% 以内
        if (!wasSwept({ price: hi, type: "BSL" }, candles[k]) && Math.abs(candles[k].high - hi) / hi < threshold) {
          equalTouches++;
        }
        if (wasSwept({ price: hi, type: "BSL" }, candles[k])) { sweptIdx = k; break; }
      }

      const displaced         = sweptIdx !== null;
      const displacementFactor = displaced ? 1.5 : 1.0;
      const score             = touches * decay * sessW * displacementFactor;
      const probabilityOfSweep = displaced
        ? 0                // already swept — not a future target
        : estimateProbabilityOfSweep(hi, currentPrice, touches, sessW, decay);
      const poolType: LiquidityPool["type"] = equalTouches >= 1 ? "EQH" : "BSL";

      pools.push({
        price: hi, type: poolType, score, touches,
        wasSwept: displaced,
        sweptAt: sweptIdx !== null ? candles[sweptIdx].time : null,
        time: candles[i].time, index: i, session,
        probabilityOfSweep,
      });
    }

    if (isLocalLow) {
      const session = getSession(candles[i].time);
      const sessW   = getSessionWeight(session);
      const decay   = recencyDecay(i, n, halfLife);

      let touches  = 1;
      let equalTouches = 0;
      let sweptIdx: number | null = null;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(candles[k].low - lo) / lo < threshold * 5) touches++;
        if (!wasSwept({ price: lo, type: "SSL" }, candles[k]) && Math.abs(candles[k].low - lo) / lo < threshold) {
          equalTouches++;
        }
        if (wasSwept({ price: lo, type: "SSL" }, candles[k])) { sweptIdx = k; break; }
      }

      const displaced         = sweptIdx !== null;
      const displacementFactor = displaced ? 1.5 : 1.0;
      const score             = touches * decay * sessW * displacementFactor;
      const probabilityOfSweep = displaced
        ? 0
        : estimateProbabilityOfSweep(lo, currentPrice, touches, sessW, decay);
      const poolType: LiquidityPool["type"] = equalTouches >= 1 ? "EQL" : "SSL";

      pools.push({
        price: lo, type: poolType, score, touches,
        wasSwept: displaced,
        sweptAt: sweptIdx !== null ? candles[sweptIdx].time : null,
        time: candles[i].time, index: i, session,
        probabilityOfSweep,
      });
    }
  }

  const sortedByScore = [...pools].sort((a, b) => b.score - a.score);
  const topPools      = sortedByScore.slice(0, 20);
  const activePools   = topPools.filter(p => !p.wasSwept);
  const bslPools      = activePools.filter(p => (p.type === "BSL" || p.type === "EQH") && p.price > currentPrice);
  const sslPools      = activePools.filter(p => (p.type === "SSL" || p.type === "EQL") && p.price < currentPrice);

  const nearestBSL = bslPools.sort((a, b) => a.price - b.price)[0] ?? null;
  const nearestSSL = sslPools.sort((a, b) => b.price - a.price)[0] ?? null;

  return { pools: topPools, nearestBSL, nearestSSL };
}
