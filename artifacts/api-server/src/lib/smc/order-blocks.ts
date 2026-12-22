import type { Candle, OrderBlock, FairValueGap } from "./types.js";
import { SMC_CONFIG } from "./config.js";

function calcATR(candles: Candle[], period: number): number[] {
  const atr: number[] = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) {
    const high = candles[i].high;
    const low = candles[i].low;
    const prevClose = candles[i - 1].close;
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    atr[i] = i < period ? tr : (atr[i - 1] * (period - 1) + tr) / period;
  }
  return atr;
}

function hasFVGInWindow(fvgs: FairValueGap[], obIndex: number, lookForward: number): boolean {
  return fvgs.some(g => g.index >= obIndex && g.index <= obIndex + lookForward);
}

/**
 * 基于 ICT 质量因子给出 0–1 的 OB 置信度评分。
 * 与高周期偏好的一致性在 report.ts 中稍后应用（那里才有偏好信息）。
 */
function scoreOBConfidence(
  ob: {
    hasFvg: boolean;
    isMitigated: boolean;
    isBreaker: boolean;
    strength: number;
    index: number;
  },
  totalCandles: number,
): { confidence: number; factors: string[] } {
  let score = 0.45; // ICT baseline
  const factors: string[] = [];

  // FVG 共振是强质量信号
  if (ob.hasFvg) {
    score += 0.18;
    factors.push("✓ FVG confluence");
  }

  // 未消耗的块更新鲜、价值更高
  if (!ob.isMitigated) {
    score += 0.15;
    factors.push("✓ Unmitigated");
  }

  // 破坏块已失效 —— 降低置信度
  if (ob.isBreaker) {
    score -= 0.20;
    factors.push("✗ Breaker (invalidated)");
  }

  // 位移强度高于平均
  if (ob.strength > 1.5) {
    score += 0.10;
    factors.push("✓ Strong displacement");
  }

  // 近期度：位于数据集最近 40% 的 OB 更新鲜
  const recency = ob.index / totalCandles;
  if (recency > 0.6) {
    score += 0.10;
    factors.push("✓ Recent OB");
  } else if (recency < 0.25) {
    score -= 0.08;
    factors.push("◐ Old OB");
  }

  return { confidence: Math.min(0.95, Math.max(0.05, score)), factors };
}

export function analyzeOrderBlocks(candles: Candle[], fvgs: FairValueGap[]): OrderBlock[] {
  const blocks: OrderBlock[] = [];
  const seen  = new Set<string>();
  const atr = calcATR(candles, SMC_CONFIG.atrPeriod);
  const n  = candles.length;
  const lf = SMC_CONFIG.obLookForward;

  for (let i = lf; i < n - lf; i++) {
    const curr = candles[i];
    const isBearishCandle = curr.close < curr.open;
    const isBullishCandle = curr.close > curr.open;

    // ── 看涨 OB：看涨脉冲之前的最后一根看跌 K 线 ─────────────────────────────
    if (isBearishCandle) {
      let impulseIdx = -1;
      for (let k = i + 1; k <= Math.min(i + lf, n - 2); k++) {
        if (candles[k].close > candles[k].open) {
          const impulseSize = candles[k].close - candles[k].open;
          if (impulseSize > atr[k] * 0.5) { impulseIdx = k; break; }
        }
      }
      if (impulseIdx === -1) continue;

      // 在脉冲之前的整理区里找最后一根看跌 K 线
      let lastBearishIdx = i;
      for (let scan = impulseIdx - 1; scan >= Math.max(0, impulseIdx - lf - 1); scan--) {
        if (candles[scan].close < candles[scan].open) { lastBearishIdx = scan; break; }
      }

      const ob = candles[lastBearishIdx];

      // 同一个 OB 会被多个起点的循环重复命中 —— 以 (方向, K线索引) 去重
      const obKey = `bullish|${lastBearishIdx}`;
      if (seen.has(obKey)) continue;
      seen.add(obKey);

      /**
       * ICT 看涨 OB 区域：open（实体顶部）→ low（远端影线）
       * proximal = candle.open  （价格回踩时最先反应的水平）
       * distal   = candle.low   （收盘跌破则失效）
       */
      const proximal = ob.open;
      const distal   = ob.low;

      const hasFvg = SMC_CONFIG.obRequireFvg ? hasFVGInWindow(fvgs, impulseIdx, lf) : true;
      if (!hasFvg) continue;

      let isMitigated = false;
      let isBreaker   = false;
      for (let k = impulseIdx + 1; k < n; k++) {
        if (candles[k].low <= proximal) {
          isMitigated = true;
          if (candles[k].close < distal) isBreaker = true;
          break;
        }
      }

      const strength = (ob.high - ob.low) / (atr[lastBearishIdx] || 1);
      const { confidence, factors } = scoreOBConfidence(
        { hasFvg, isMitigated, isBreaker, strength, index: lastBearishIdx },
        n,
      );

      blocks.push({
        type: "bullish",
        proximal,
        distal,
        time: ob.time,
        index: lastBearishIdx,
        // 只有未被缓解的 OB 才有效；已破坏的块仅作为 Breaker 参考，不再视为有效 OB
        valid: !isMitigated,
        isMitigated,
        isBreaker,
        strength: Math.min(3, strength),
        hasFvg,
        confidence,
        confidenceFactors: factors,
      });
    }

    // ── 看跌 OB：看跌脉冲之前的最后一根看涨 K 线 ─────────────────────────────
    if (isBullishCandle) {
      let impulseIdx = -1;
      for (let k = i + 1; k <= Math.min(i + lf, n - 2); k++) {
        if (candles[k].close < candles[k].open) {
          const impulseSize = candles[k].open - candles[k].close;
          if (impulseSize > atr[k] * 0.5) { impulseIdx = k; break; }
        }
      }
      if (impulseIdx === -1) continue;

      let lastBullishIdx = i;
      for (let scan = impulseIdx - 1; scan >= Math.max(0, impulseIdx - lf - 1); scan--) {
        if (candles[scan].close > candles[scan].open) { lastBullishIdx = scan; break; }
      }

      const ob = candles[lastBullishIdx];

      const obKey = `bearish|${lastBullishIdx}`;
      if (seen.has(obKey)) continue;
      seen.add(obKey);

      /**
       * ICT 看跌 OB 区域：open（实体底部）→ high（远端影线）
       * proximal = candle.open  （价格回踩时最先反应的水平 ——
       *                         阳线实体下端，价格向上回抽进 OB 时第一触及位）
       * distal   = candle.high  （收盘涨破则失效）
       */
      const proximal = ob.open;
      const distal   = ob.high;

      const hasFvg = SMC_CONFIG.obRequireFvg ? hasFVGInWindow(fvgs, impulseIdx, lf) : true;
      if (!hasFvg) continue;

      let isMitigated = false;
      let isBreaker   = false;
      for (let k = impulseIdx + 1; k < n; k++) {
        if (candles[k].high >= proximal) {
          isMitigated = true;
          if (candles[k].close > distal) isBreaker = true;
          break;
        }
      }

      const strength = (ob.high - ob.low) / (atr[lastBullishIdx] || 1);
      const { confidence, factors } = scoreOBConfidence(
        { hasFvg, isMitigated, isBreaker, strength, index: lastBullishIdx },
        n,
      );

      blocks.push({
        type: "bearish",
        proximal,
        distal,
        time: ob.time,
        index: lastBullishIdx,
        // 只有未被缓解的 OB 才有效；已破坏的块仅作为 Breaker 参考，不再视为有效 OB
        valid: !isMitigated,
        isMitigated,
        isBreaker,
        strength: Math.min(3, strength),
        hasFvg,
        confidence,
        confidenceFactors: factors,
      });
    }
  }

  return blocks.slice(-20);
}
