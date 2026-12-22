import type { Candle, StructureResult, StructurePoint, StructureBreak } from "./types.js";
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

/**
 * ICT 摆动点检测 —— 只看结构，不按 K 线颜色过滤。
 * 高点和低点完全由相对相邻 K 线的价格位置决定。
 * 要求摆动高点必须是阳线、摆动低点必须是阴线是错误的，
 * 会抑制掉大量有效的 ICT 摆动点。
 */
function findPivots(
  candles: Candle[],
  atr: number[],
  lookback: number,
): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  const n = candles.length;

  for (let i = lookback; i < n - lookback; i++) {
    const c = candles[i];
    const noise = atr[i] * 0.5;

    let isHigh = true;
    let isLow  = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high - noise) isHigh = false;
      if (candles[j].low  <= c.low  + noise) isLow  = false;
    }

    // ICT：摆动点只取决于价格结构，与 K 线颜色无关
    if (isHigh) highs.push(i);
    if (isLow)  lows.push(i);
  }

  return { highs, lows };
}

/**
 * 根据近期 BOS/CHoCH 形态推断当前 ICT 市场阶段。
 *   Expansion（扩张）      —— 沿偏好方向连续出现 BOS
 *   Continuation（延续）   —— CHoCH 之后沿偏好方向出现 BOS
 *   Manipulation（操纵）   —— 逆先前偏好的 CHoCH（猎杀止损 / 抓取流动性）
 *   Distribution（派发）   —— 看涨结构之后的看跌 CHoCH
 *   Accumulation（吸筹）   —— 无明确突破或方向交替（震荡）
 */
function detectPhase(
  breaks: StructureBreak[],
  bias: "bullish" | "bearish" | "neutral",
): "accumulation" | "manipulation" | "expansion" | "distribution" | "continuation" | "unknown" {
  if (breaks.length === 0) return "accumulation";

  const recent = breaks.slice(-5);
  const last   = recent[recent.length - 1];
  const prev   = recent[recent.length - 2];

  // 与当前偏好同向出现两次及以上 BOS → 扩张
  const bosSameDir = recent.filter(b => b.type === "BOS" && b.direction === bias);
  if (bosSameDir.length >= 2) return "expansion";

  // CHoCH 之后紧接同向 BOS → 确认延续
  if (prev?.type === "CHoCH" && last?.type === "BOS" && last.direction === bias) {
    return "continuation";
  }

  // 最后一个 CHoCH —— 决定反转类型
  if (last.type === "CHoCH") {
    if (last.direction === "bullish") return "manipulation";   // bullish sweep of lows then reversal up
    if (last.direction === "bearish") return "distribution";   // bearish sweep of highs then roll over
  }

  // BOS 方向混杂 → 吸筹 / 震荡
  const hasMixed =
    recent.some(b => b.direction === "bullish") &&
    recent.some(b => b.direction === "bearish");
  if (hasMixed) return "accumulation";

  if (bias !== "neutral" && recent.some(b => b.direction === bias)) return "continuation";

  return "unknown";
}

/** 根据结构要素构建一句可读的叙事。 */
function buildNarrative(
  phase: string,
  bias: string,
  breaks: StructureBreak[],
  pivots: StructurePoint[],
): string {
  const parts: string[] = [];

  const phaseLines: Record<string, string> = {
    expansion:    `${bias === "bullish" ? "Bullish" : "Bearish"} expansion in progress.`,
    continuation: `${bias === "bullish" ? "Bullish" : "Bearish"} continuation confirmed.`,
    manipulation: "Manipulation sweep detected — potential reversal setup.",
    distribution: "Distribution phase underway — watch for bearish reversal.",
    accumulation: "Price consolidating inside accumulation range.",
    unknown:      "Structure unclear — wait for confirmation.",
  };
  if (phaseLines[phase]) parts.push(phaseLines[phase]);

  const lastBreak = breaks[breaks.length - 1];
  if (lastBreak) {
    parts.push(`${lastBreak.type} ${lastBreak.direction} confirmed.`);
  }

  const recent = pivots.slice(-6);
  const hh = recent.filter(p => p.type === "HH").length;
  const hl = recent.filter(p => p.type === "HL").length;
  const ll = recent.filter(p => p.type === "LL").length;
  const lh = recent.filter(p => p.type === "LH").length;

  if (hh >= 2 && hl >= 1)      parts.push("HH–HL sequence intact.");
  else if (ll >= 2 && lh >= 1) parts.push("LL–LH sequence intact.");
  else if (hh >= 1 && ll >= 1) parts.push("Conflicting pivots — ranging.");

  return parts.join(" ");
}

/** 解释方向偏好与置信度的证据要点。 */
function buildEvidence(
  bias: string,
  phase: string,
  breaks: StructureBreak[],
  confidence: number,
): string[] {
  const ev: string[] = [];

  if (bias !== "neutral") {
    ev.push(`${bias === "bullish" ? "✓" : "✗"} ${bias.charAt(0).toUpperCase() + bias.slice(1)} bias`);
  }

  const lastBreak = breaks[breaks.length - 1];
  if (lastBreak) {
    ev.push(`✓ ${lastBreak.type} ${lastBreak.direction}`);
  }

  const phaseEv: Record<string, string> = {
    expansion:    "✓ Expansion phase",
    continuation: "✓ Continuation phase",
    manipulation: "◐ Manipulation sweep",
    distribution: "✗ Distribution phase",
    accumulation: "◐ Accumulation / ranging",
  };
  if (phaseEv[phase]) ev.push(phaseEv[phase]);

  if (confidence > 0.75) ev.push("✓ High confidence structure");
  else if (confidence < 0.45) ev.push("◐ Low confidence — wait");

  return ev;
}

export function analyzeStructure(candles: Candle[], timeframe = "4h"): StructureResult {
  const pivotLookback = SMC_CONFIG.pivotLookbackPerTf[timeframe] ?? SMC_CONFIG.pivotLookback;
  const atrPeriod     = SMC_CONFIG.atrPeriodPerTf[timeframe]     ?? SMC_CONFIG.atrPeriod;

  const atr = calcATR(candles, atrPeriod);
  const { highs, lows } = findPivots(candles, atr, pivotLookback);

  const pivots: StructurePoint[] = [];
  const breaks: StructureBreak[] = [];

  let lastHH: number | null = null;
  let lastHL: number | null = null;
  let lastLH: number | null = null;
  let lastLL: number | null = null;

  const allPivotIndices = [
    ...highs.map(i => ({ i, isHigh: true  })),
    ...lows.map( i => ({ i, isHigh: false })),
  ].sort((a, b) => a.i - b.i);

  for (const { i, isHigh } of allPivotIndices) {
    const price     = isHigh ? candles[i].high : candles[i].low;

    if (isHigh) {
      if (lastHH === null || price > lastHH) {
        pivots.push({ index: i, price, type: "HH", confirmed: true, time: candles[i].time });
        // 看涨 BOS：HH 突破已知 LH 上方，确认看涨延续
        if (lastLH !== null && price > lastLH) {
          breaks.push({ index: i, price, type: "BOS", direction: "bullish", time: candles[i].time });
        }
        lastHH = price;
      } else {
        pivots.push({ index: i, price, type: "LH", confirmed: true, time: candles[i].time });
        // 看跌 CHoCH：在已知 HL 之后形成 LH —— 潜在趋势反转
        if (lastHL !== null) {
          breaks.push({ index: i, price, type: "CHoCH", direction: "bearish", time: candles[i].time });
        }
        lastLH = price;
      }
    } else {
      if (lastLL === null || price < lastLL) {
        pivots.push({ index: i, price, type: "LL", confirmed: true, time: candles[i].time });
        // 看跌 BOS：LL 跌破已知 HL 下方，确认看跌延续
        if (lastHL !== null && price < lastHL) {
          breaks.push({ index: i, price, type: "BOS", direction: "bearish", time: candles[i].time });
        }
        lastLL = price;
      } else {
        pivots.push({ index: i, price, type: "HL", confirmed: true, time: candles[i].time });
        // 看涨 CHoCH：在已知 LH 之后形成 HL —— 潜在趋势反转
        if (lastLH !== null) {
          breaks.push({ index: i, price, type: "CHoCH", direction: "bullish", time: candles[i].time });
        }
        lastHL = price;
      }
    }
  }

  // ── 通过加权近期度推导偏好 ────────────────────────────────────────────────
  const recentPivots = pivots.slice(-12);
  const bullishPivots = recentPivots.filter(p => p.type === "HH" || p.type === "HL");
  const bearishPivots = recentPivots.filter(p => p.type === "LH" || p.type === "LL");

  const totalBars = candles.length;
  const weightedBullish = bullishPivots.reduce((acc, p) => acc + (0.5 + 0.5 * (p.index / totalBars)), 0);
  const weightedBearish = bearishPivots.reduce((acc, p) => acc + (0.5 + 0.5 * (p.index / totalBars)), 0);
  const totalWeight = weightedBullish + weightedBearish;

  let trend: "bullish" | "bearish" | "ranging" = "ranging";
  let bias:  "bullish" | "bearish" | "neutral"  = "neutral";
  let confidence = 0.5;

  if (totalWeight > 0) {
    const bullishRatio = weightedBullish / totalWeight;
    if (bullishRatio > 0.65) {
      trend = "bullish"; bias = "bullish"; confidence = Math.min(0.95, bullishRatio);
    } else if (bullishRatio < 0.35) {
      trend = "bearish"; bias = "bearish"; confidence = Math.min(0.95, 1 - bullishRatio);
    } else {
      trend = "ranging"; bias = "neutral"; confidence = 1 - Math.abs(bullishRatio - 0.5) * 4;
    }
  }

  // 最近一次结构突破覆盖偏好（最后的 BOS/CHoCH 才是事实依据）
  const lastBreaks = breaks.slice(-3);
  if (lastBreaks.length > 0) {
    bias = lastBreaks[lastBreaks.length - 1].direction;
  }

  const phase    = detectPhase(breaks, bias);
  const narrative = buildNarrative(phase, bias, breaks, pivots);
  const evidence  = buildEvidence(bias, phase, breaks, confidence);

  return {
    trend,
    bias,
    confidence,
    pivots:  pivots.slice(-50),
    breaks:  breaks.slice(-20),
    phase,
    narrative,
    evidence,
  };
}
