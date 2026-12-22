import type { Candle, FairValueGap } from "./types.js";
import { SMC_CONFIG } from "./config.js";

function avgVolume(candles: Candle[], i: number, period = 20): number {
  const start = Math.max(0, i - period);
  const slice = candles.slice(start, i);
  if (slice.length === 0) return 1;
  return slice.reduce((s, c) => s + c.volume, 0) / slice.length;
}

export function analyzeFVG(candles: Candle[], market: string): FairValueGap[] {
  const gaps: FairValueGap[] = [];
  const volumeMin = SMC_CONFIG.volumeSpikeMin[market] ?? 0;
  const n = candles.length;

  for (let i = 1; i < n - 1; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    const next = candles[i + 1];

    const bodySize = Math.abs(curr.close - curr.open);
    const rangeSize = curr.high - curr.low;
    if (rangeSize === 0) continue;
    const bodyRatio = bodySize / rangeSize;

    const avgVol = avgVolume(candles, i);
    const volumeSpike = avgVol === 0 ? true : curr.volume / avgVol >= volumeMin;
    const hasDisplacement = bodyRatio >= SMC_CONFIG.fvgMinBodyRatio;

    if (!volumeSpike && volumeMin > 0) continue;

    if (curr.close > curr.open && hasDisplacement) {
      const gapBottom = prev.high;
      const gapTop = next.low;
      if (gapTop > gapBottom) {
        const top = gapTop;
        const bottom = gapBottom;

        // 回补比例 = 价格向缺口内部回撤的最大深度 / 缺口高度（不重复累计多根 K 线）
        // 看涨缺口从上方（top）向下回补：最低价越低，回补越充分。
        let lowestLow = Infinity;
        let fillIdx = -1;
        for (let k = i + 2; k < n; k++) {
          lowestLow = Math.min(lowestLow, candles[k].low);
          if (lowestLow <= bottom) { fillIdx = k; break; }
        }
        const fillFraction = lowestLow === Infinity || lowestLow >= top
          ? 0
          : Math.min(1, (top - Math.max(lowestLow, bottom)) / (top - bottom));

        // Inversion FVG：缺口被完全回补后，后续 K 线收盘价跌破缺口下沿（bottom），
        // 该缺口由支撑转为阻力（反向 FVG）。
        let isInversion = false;
        if (fillIdx >= 0) {
          for (let k = fillIdx; k < n; k++) {
            if (candles[k].close < bottom) { isInversion = true; break; }
          }
        }

        gaps.push({ type: "bullish", top, bottom, time: curr.time, index: i, fillFraction, isInversion });
      }
    }

    if (curr.close < curr.open && hasDisplacement) {
      const gapTop = prev.low;
      const gapBottom = next.high;
      if (gapTop > gapBottom) {
        const top = gapTop;
        const bottom = gapBottom;

        // 看跌缺口从下方（bottom）向上回补：最高价越高，回补越充分。
        let highestHigh = -Infinity;
        let fillIdx = -1;
        for (let k = i + 2; k < n; k++) {
          highestHigh = Math.max(highestHigh, candles[k].high);
          if (highestHigh >= top) { fillIdx = k; break; }
        }
        const fillFraction = highestHigh === -Infinity || highestHigh <= bottom
          ? 0
          : Math.min(1, (Math.min(highestHigh, top) - bottom) / (top - bottom));

        // Inversion FVG：缺口被完全回补后，后续收盘价涨破缺口上沿（top），
        // 该缺口由阻力转为支撑（反向 FVG）。
        let isInversion = false;
        if (fillIdx >= 0) {
          for (let k = fillIdx; k < n; k++) {
            if (candles[k].close > top) { isInversion = true; break; }
          }
        }

        gaps.push({ type: "bearish", top, bottom, time: curr.time, index: i, fillFraction, isInversion });
      }
    }
  }

  return gaps.slice(-30);
}
