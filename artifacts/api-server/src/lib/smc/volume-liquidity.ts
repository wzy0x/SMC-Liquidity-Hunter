import type { Candle } from "./types.js";
import { SMC_CONFIG } from "./config.js";

/** 突然放量形成的高 / 低点（潜在流动性聚集位置） */
export interface VolumeSpikeLevel {
  index: number;
  time: number;
  /** 局部极值价：高点取 high，低点取 low */
  price: number;
  kind: "high" | "low";
  /** 当根成交量 / 前 20 根均量（不含当根） */
  volRatio: number;
  /** 全振幅 / 当根 ATR */
  rangeAtr: number;
  /** 影线长度 / 当根 ATR */
  wickAtr: number;
  /** 之后是否被影线扫过（被取走的流动性权重下降） */
  swept: boolean;
  /** 综合显著度，用于排序 */
  score: number;
}

export interface VolumeLiquidityOptions {
  /** 最小成交量倍数，默认 1.8× 前 20 根均量 */
  minVolRatio?: number;
  /** 最多保留的显著位置数量（按显著度，不按时间远近） */
  maxLevels?: number;
}

function calcATR(candles: Candle[], period: number): number[] {
  const atr = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    atr[i] = i < period ? tr : (atr[i - 1] * (period - 1) + tr) / period;
  }
  if (candles.length > 1 && atr[0] === 0) atr[0] = atr[1];
  return atr;
}

/**
 * 识别「突然放量的高低点」作为流动性位置。
 *
 * 与机械 BSL/SSL 池不同，这里要求极值 K 线本身伴随成交量突增：
 *   1. 当根成交量 ≥ minVolRatio × 前 20 根均量（不含当根）；
 *   2. 当根 high / low 是 ±lookback 窗口内的局部极值（尾端只检查已出现的右侧 K 线）；
 *   3. 当根振幅 ≥ 0.8 ATR 或影线 ≥ 0.4 ATR（排除缩量窄幅的假放量）；
 *   4. 同侧价位相近（0.3%）或相邻 K 线（≤3 根）去重，保留显著度更高者；
 *   5. 按显著度排序取前 maxLevels，已被影线扫过的位置降权，不按时间远近截断。
 */
export function analyzeVolumeLiquidity(
  candles: Candle[],
  timeframe = "4h",
  options: VolumeLiquidityOptions = {},
): VolumeSpikeLevel[] {
  const n = candles.length;
  const lookback = SMC_CONFIG.pivotLookbackPerTf[timeframe] ?? 3;
  const minVolRatio = options.minVolRatio ?? 1.8;
  const maxLevels = options.maxLevels ?? 8;
  if (n < 25) return [];

  const atrPeriod = SMC_CONFIG.atrPeriodPerTf[timeframe] ?? SMC_CONFIG.atrPeriod;
  const atr = calcATR(candles, atrPeriod);

  const candidates: VolumeSpikeLevel[] = [];
  let volSum = 0;
  for (let i = 20; i < n; i++) {
    if (i === 20) {
      for (let k = 0; k < 20; k++) volSum += candles[k].volume;
    } else {
      volSum += candles[i - 1].volume - candles[i - 21].volume;
    }
    const avgVol = volSum / 20;
    if (avgVol <= 0) continue;
    const c = candles[i];
    const volRatio = c.volume / avgVol;
    if (volRatio < minVolRatio) continue;

    const a = atr[i] || 1;
    const rangeAtr = (c.high - c.low) / a;
    const wickAtr = Math.max(c.high - Math.max(c.open, c.close), Math.min(c.open, c.close) - c.low) / a;
    if (rangeAtr < 0.8 && wickAtr < 0.4) continue;

    // ±lookback 局部极值（末端右侧不足时使用实际可用窗口，避免漏掉最新放量）
    const from = Math.max(0, i - lookback);
    const to = Math.min(n, i + lookback + 1);
    let isHigh = true;
    let isLow = true;
    for (let j = from; j < to; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high) isHigh = false;
      if (candles[j].low <= c.low) isLow = false;
    }
    if (!isHigh && !isLow) continue;

    const kinds: Array<"high" | "low"> = [];
    if (isHigh) kinds.push("high");
    if (isLow) kinds.push("low");
    for (const kind of kinds) {
      const price = kind === "high" ? c.high : c.low;
      let swept = false;
      for (let k = i + 1; k < n; k++) {
        if (kind === "high" ? candles[k].high > price : candles[k].low < price) {
          swept = true;
          break;
        }
      }
      const reaction = Math.max(rangeAtr, wickAtr * 1.4);
      const score = volRatio * (0.6 + 0.4 * Math.min(3, reaction)) * (swept ? 0.6 : 1);
      candidates.push({ index: i, time: c.time, price, kind, volRatio, rangeAtr, wickAtr, swept, score });
    }
  }

  // 去重：同侧价格相近（0.3%）或相邻 K 线（≤3 根）只保留显著度最高者
  candidates.sort((a, b) => b.score - a.score);
  const picked: VolumeSpikeLevel[] = [];
  for (const lv of candidates) {
    const dup = picked.some((p) =>
      p.kind === lv.kind &&
      (Math.abs(p.index - lv.index) <= 3 || Math.abs(p.price - lv.price) / lv.price <= 0.003),
    );
    if (!dup) picked.push(lv);
    if (picked.length >= maxLevels) break;
  }
  return picked.sort((a, b) => a.index - b.index);
}
