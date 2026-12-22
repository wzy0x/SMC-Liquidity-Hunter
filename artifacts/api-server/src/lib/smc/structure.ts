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
 * 高点/低点完全由相对相邻 K 线的价格位置决定（±lookback 窗口内极值，
 * 带 0.5 ATR 的噪声容差以过滤微小毛刺）。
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
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high - noise) isHigh = false;
      if (candles[j].low <= c.low + noise) isLow = false;
    }

    if (isHigh) highs.push(i);
    if (isLow) lows.push(i);
  }

  return { highs, lows };
}

/**
 * 根据近期 BOS/CHoCH 形态推断当前 ICT 市场阶段。
 *   Expansion（扩张）      —— 连续同向 BOS
 *   Continuation（延续）   —— CHoCH 之后沿新方向出现 BOS
 *   Manipulation（操纵）   —— 看涨 CHoCH（空头趋势后的向上结构反转）
 *   Distribution（派发）   —— 看跌 CHoCH（多头趋势后的向下结构反转）
 *   Accumulation（吸筹）   —— 尚未出现任何结构突破
 */
function detectPhase(
  breaks: StructureBreak[],
  bias: "bullish" | "bearish" | "neutral",
): "accumulation" | "manipulation" | "expansion" | "distribution" | "continuation" | "unknown" {
  if (breaks.length === 0) return "accumulation";

  const recent = breaks.slice(-5);
  const last = recent[recent.length - 1];
  const prev = recent[recent.length - 2];

  if (last.type === "CHoCH") {
    return last.direction === "bullish" ? "manipulation" : "distribution";
  }

  // CHoCH 之后沿新方向出现 BOS → 延续确认
  if (prev?.type === "CHoCH" && prev.direction === last.direction) {
    return "continuation";
  }

  const sameDirBos = recent.filter((b) => b.type === "BOS" && b.direction === bias);
  if (sameDirBos.length >= 2) return "expansion";

  if (last.type === "BOS") return "continuation";

  return "unknown";
}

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
    manipulation: "Manipulation sweep detected — potential bullish reversal setup.",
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
  const hh = recent.filter((p) => p.type === "HH").length;
  const hl = recent.filter((p) => p.type === "HL").length;
  const ll = recent.filter((p) => p.type === "LL").length;
  const lh = recent.filter((p) => p.type === "LH").length;

  if (hh >= 2 && hl >= 1)      parts.push("HH–HL sequence intact.");
  else if (ll >= 2 && lh >= 1) parts.push("LL–LH sequence intact.");
  else if (hh >= 1 && ll >= 1) parts.push("Conflicting pivots — ranging.");

  return parts.join(" ");
}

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
    ev.push(`✓ ${lastBreak.type} ${lastBreak.direction} (close-confirmed)`);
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

/**
 * 标准 ICT/SMC 市场结构：
 *
 * 1. 摆动点（swing high / low）在枢轴 K 线之后 lookback 根 K 线才能确认。
 * 2. 摆动高点相对「上一个摆动高点」标记 HH/LH；摆动低点相对「上一个摆动低点」标记 LL/HL。
 * 3. 只有当某根 K 线**收盘价**越过当前未被破坏的摆动高点/低点时，才确认结构突破：
 *      - 顺势突破 → BOS（趋势延续）
 *      - 逆势突破 → CHoCH（趋势反转 / 性格改变）
 *    突破事件的时间戳与索引落在「确认突破的那根收盘 K 线」上，枢轴形成时不可提前预知，
 *    因此不存在未来函数（不重绘）。
 */
export function analyzeStructure(candles: Candle[], timeframe = "4h"): StructureResult {
  const pivotLookback = SMC_CONFIG.pivotLookbackPerTf[timeframe] ?? SMC_CONFIG.pivotLookback;
  const atrPeriod     = SMC_CONFIG.atrPeriodPerTf[timeframe]     ?? SMC_CONFIG.atrPeriod;

  const atr = calcATR(candles, atrPeriod);
  const { highs, lows } = findPivots(candles, atr, pivotLookback);

  const n = candles.length;

  interface PivotEvent {
    idx: number;
    confirmIdx: number;
    kind: "high" | "low";
    price: number;
  }

  const events: PivotEvent[] = [
    ...highs.map((idx) => ({
      idx,
      confirmIdx: idx + pivotLookback,
      kind: "high" as const,
      price: candles[idx].high,
    })),
    ...lows.map((idx) => ({
      idx,
      confirmIdx: idx + pivotLookback,
      kind: "low" as const,
      price: candles[idx].low,
    })),
  ].sort((a, b) => a.confirmIdx - b.confirmIdx || a.idx - b.idx);

  const pivots: StructurePoint[] = [];
  const breaks: StructureBreak[] = [];

  let lastSwingHighPrice: number | null = null;
  let lastSwingLowPrice: number | null = null;

  interface RefLevel {
    price: number;
    index: number;
    broken: boolean;
  }
  let activeHigh: RefLevel | null = null;
  let activeLow: RefLevel | null = null;

  let trend: "bullish" | "bearish" | "neutral" = "neutral";
  let evPtr = 0;

  for (let i = 0; i < n; i++) {
    // 1) 在本根 K 线收盘时，落对此前枢轴确认（枢轴右侧 lookback 根已全部走完）
    while (evPtr < events.length && events[evPtr].confirmIdx <= i) {
      const ev = events[evPtr++];
      if (ev.kind === "high") {
        const type: StructurePoint["type"] =
          lastSwingHighPrice === null || ev.price > lastSwingHighPrice ? "HH" : "LH";
        pivots.push({ index: ev.idx, price: ev.price, type, confirmed: true, time: candles[ev.idx].time });
        lastSwingHighPrice = ev.price;
        activeHigh = { price: ev.price, index: ev.idx, broken: false };
      } else {
        const type: StructurePoint["type"] =
          lastSwingLowPrice === null || ev.price < lastSwingLowPrice ? "LL" : "HL";
        pivots.push({ index: ev.idx, price: ev.price, type, confirmed: true, time: candles[ev.idx].time });
        lastSwingLowPrice = ev.price;
        activeLow = { price: ev.price, index: ev.idx, broken: false };
      }
    }

    // 2) 用本根 K 线的收盘价检查结构突破
    const close = candles[i].close;

    if (activeHigh && !activeHigh.broken && close > activeHigh.price) {
      const type: StructureBreak["type"] = trend === "bearish" ? "CHoCH" : "BOS";
      breaks.push({
        index: i,
        price: activeHigh.price,
        type,
        direction: "bullish",
        time: candles[i].time,
      });
      activeHigh.broken = true;
      trend = "bullish";
    } else if (activeLow && !activeLow.broken && close < activeLow.price) {
      const type: StructureBreak["type"] = trend === "bullish" ? "CHoCH" : "BOS";
      breaks.push({
        index: i,
        price: activeLow.price,
        type,
        direction: "bearish",
        time: candles[i].time,
      });
      activeLow.broken = true;
      trend = "bearish";
    }
  }

  // ── 偏好与置信度 ──────────────────────────────────────────────────────────
  const recentPivots = pivots.slice(-12);
  const bullishPivots = recentPivots.filter((p) => p.type === "HH" || p.type === "HL");
  const bearishPivots = recentPivots.filter((p) => p.type === "LH" || p.type === "LL");
  const totalPivots = bullishPivots.length + bearishPivots.length;

  let bias: "bullish" | "bearish" | "neutral" = "neutral";
  if (breaks.length > 0) {
    bias = breaks[breaks.length - 1].direction;
  } else if (totalPivots > 0) {
    if (bullishPivots.length / totalPivots > 0.65) bias = "bullish";
    else if (bullishPivots.length / totalPivots < 0.35) bias = "bearish";
  }

  const resultTrend: "bullish" | "bearish" | "ranging" =
    bias === "neutral" ? "ranging" : bias;

  let confidence = 0.5;
  if (totalPivots > 0 && bias !== "neutral") {
    const aligned = bias === "bullish" ? bullishPivots.length : bearishPivots.length;
    const alignment = aligned / totalPivots; // 0..1
    const lastDir = bias;
    const sameDirBreaks = breaks.filter((b) => b.direction === lastDir).length;
    confidence = Math.min(0.95, Math.max(0.5, 0.5 + (alignment - 0.5) * 0.6 + Math.min(2, sameDirBreaks >= 2 ? 1 : 0) * 0.05));
  } else if (totalPivots > 0) {
    confidence = Math.max(0.3, 0.65 - Math.abs(bullishPivots.length / totalPivots - 0.5) * 0.5);
  }

  const phase = detectPhase(breaks, bias);
  const narrative = buildNarrative(phase, bias, breaks, pivots);
  const evidence = buildEvidence(bias, phase, breaks, confidence);

  return {
    trend: resultTrend,
    bias,
    confidence,
    pivots: pivots.slice(-50),
    breaks: breaks.slice(-20),
    phase,
    narrative,
    evidence,
  };
}
