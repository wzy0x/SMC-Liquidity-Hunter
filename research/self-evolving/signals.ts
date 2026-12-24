/**
 * 从 SMC/ICT 报告生成确定性候选交易，并压缩为 AI 可读上下文。
 *
 * 与参考项目用 EMA20 回踩/突破不同，这里直接使用本仓库 SMC 引擎的
 * OB / FVG / 扫荡 / BOS·CHoCH / PD Array / 日线偏好 / SMT 作为结构依据。
 */
import type { Candle, SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import type { Candidate, SetupType, Side, StrategyParams } from "./types.js";

export interface CompactContext {
  symbol: string;
  timeframe: string;
  price: number;
  atr: number;
  structureBias: string;
  structurePhase: string;
  structureConfidence: number;
  dailyBias: string;
  pdBias: string;
  sessionState: string;
  smt: string;
  nearestBSL: number | null;
  nearestSSL: number | null;
  activeOBs: number;
  unfilledFvgs: number;
  lastBreak: string;
  narrative: string;
  recentBars: Candle[];
}

export function summarizeReport(report: SmcReport, atr: number, recentBars = 20): CompactContext {
  const lastBreak = report.structure.breaks[report.structure.breaks.length - 1];
  return {
    symbol: report.symbol,
    timeframe: report.timeframe,
    price: report.currentPrice,
    atr,
    structureBias: report.structure.bias,
    structurePhase: report.structure.phase,
    structureConfidence: report.structure.confidence,
    dailyBias: report.dailyBias.bias,
    pdBias: report.pdArray.currentBias,
    sessionState: report.sessionState,
    smt: report.smt.detected ? report.smt.type ?? "detected" : "none",
    nearestBSL: report.liquidity.nearestBSL?.price ?? null,
    nearestSSL: report.liquidity.nearestSSL?.price ?? null,
    activeOBs: report.orderBlocks.filter((ob) => ob.valid && !ob.isMitigated).length,
    unfilledFvgs: report.fvg.filter((g) => g.fillFraction < 0.5).length,
    lastBreak: lastBreak ? `${lastBreak.type} ${lastBreak.direction}` : "none",
    narrative: report.narrative,
    recentBars: report.candles.slice(-recentBars),
  };
}

interface RawIdea {
  kind: "limit" | "stop";
  side: Side;
  setup: SetupType;
  entry: number;
  baseScore: number;
  reason: string;
  evidence: string[];
}

function buildIdeas(report: SmcReport, price: number, atr: number, params: StrategyParams): RawIdea[] {
  const ideas: RawIdea[] = [];
  const buffer = atr * params.entryBufferAtr;
  const minGap = atr * 0.08;
  const recent = report.candles;
  const recentHigh = Math.max(...recent.slice(-3).map((c) => c.high));
  const recentLow = Math.min(...recent.slice(-3).map((c) => c.low));
  const lastBreak = report.structure.breaks[report.structure.breaks.length - 1];

  const allowLong = params.bias === "both" || params.bias === "long";
  const allowShort = params.bias === "both" || params.bias === "short";

  if (allowLong) {
    for (const ob of report.orderBlocks) {
      if (!ob.valid || ob.isMitigated || ob.type !== "bullish") continue;
      if (price < ob.distal * 0.99 || price > ob.proximal * 1.02) continue;
      const entry = Math.min(ob.proximal + buffer, price - minGap);
      if (entry <= 0 || entry >= price) continue;
      ideas.push({
        kind: "limit", side: "long", setup: "ob_retest", entry,
        baseScore: 0.42 + ob.confidence * 0.38 + (ob.hasFvg ? 0.08 : 0),
        reason: `回踩看涨订单块入场（置信度 ${Math.round(ob.confidence * 100)}%）`,
        evidence: [`Bullish OB ${ob.proximal.toFixed(2)}..${ob.distal.toFixed(2)}`, ...ob.confidenceFactors.slice(0, 2)],
      });
    }
    for (const gap of report.fvg) {
      if (gap.type !== "bullish" || gap.fillFraction >= 0.5) continue;
      if (Math.abs(price - gap.top) > atr * 1.5) continue;
      const entry = Math.min(gap.top + buffer, price - minGap);
      if (entry <= 0 || entry >= price) continue;
      ideas.push({
        kind: "limit", side: "long", setup: "fvg_retest", entry,
        baseScore: 0.40 + (1 - gap.fillFraction) * 0.25,
        reason: `回踩未回补看涨 FVG 入场（回补 ${Math.round(gap.fillFraction * 100)}%）`,
        evidence: [`Bullish FVG ${gap.bottom.toFixed(2)}..${gap.top.toFixed(2)}`],
      });
    }
    const sweptSSL = report.liquidity.pools.find((p) => p.type === "SSL" && p.wasSwept);
    if (lastBreak?.direction === "bullish" && sweptSSL && lastBreak.index >= recent.length - 30) {
      ideas.push({
        kind: "stop", side: "long", setup: "sweep_reversal", entry: recentHigh + buffer,
        baseScore: 0.38 + report.structure.confidence * 0.25,
        reason: "SSL 扫荡后结构转多，突破确认入场",
        evidence: [`${lastBreak.type} bullish`, `Swept SSL @ ${sweptSSL.price.toFixed(2)}`],
      });
    }
    if (report.structure.bias === "bullish" && report.pdArray.currentBias === "discount") {
      ideas.push({
        kind: "stop", side: "long", setup: "bos_continuation", entry: recentHigh + buffer,
        baseScore: 0.36 + report.structure.confidence * 0.22,
        reason: "折价区顺多头结构延续入场",
        evidence: ["Discount PD Array", `Bias ${report.structure.bias}`],
      });
    }
  }

  if (allowShort) {
    for (const ob of report.orderBlocks) {
      if (!ob.valid || ob.isMitigated || ob.type !== "bearish") continue;
      if (price > ob.distal * 1.01 || price < ob.proximal * 0.98) continue;
      const entry = Math.max(ob.proximal - buffer, price + minGap);
      if (entry <= price) continue;
      ideas.push({
        kind: "limit", side: "short", setup: "ob_retest", entry,
        baseScore: 0.42 + ob.confidence * 0.38 + (ob.hasFvg ? 0.08 : 0),
        reason: `反弹至看跌订单块入场（置信度 ${Math.round(ob.confidence * 100)}%）`,
        evidence: [`Bearish OB ${ob.proximal.toFixed(2)}..${ob.distal.toFixed(2)}`, ...ob.confidenceFactors.slice(0, 2)],
      });
    }
    for (const gap of report.fvg) {
      if (gap.type !== "bearish" || gap.fillFraction >= 0.5) continue;
      if (Math.abs(price - gap.bottom) > atr * 1.5) continue;
      const entry = Math.max(gap.bottom - buffer, price + minGap);
      if (entry <= price) continue;
      ideas.push({
        kind: "limit", side: "short", setup: "fvg_retest", entry,
        baseScore: 0.40 + (1 - gap.fillFraction) * 0.25,
        reason: `反弹至未回补看跌 FVG 入场（回补 ${Math.round(gap.fillFraction * 100)}%）`,
        evidence: [`Bearish FVG ${gap.bottom.toFixed(2)}..${gap.top.toFixed(2)}`],
      });
    }
    const sweptBSL = report.liquidity.pools.find((p) => p.type === "BSL" && p.wasSwept);
    if (lastBreak?.direction === "bearish" && sweptBSL && lastBreak.index >= recent.length - 30) {
      ideas.push({
        kind: "stop", side: "short", setup: "sweep_reversal", entry: recentLow - buffer,
        baseScore: 0.38 + report.structure.confidence * 0.25,
        reason: "BSL 扫荡后结构转空，跌破确认入场",
        evidence: [`${lastBreak.type} bearish`, `Swept BSL @ ${sweptBSL.price.toFixed(2)}`],
      });
    }
    if (report.structure.bias === "bearish" && report.pdArray.currentBias === "premium") {
      ideas.push({
        kind: "stop", side: "short", setup: "bos_continuation", entry: recentLow - buffer,
        baseScore: 0.36 + report.structure.confidence * 0.22,
        reason: "溢价区顺空头结构延续入场",
        evidence: ["Premium PD Array", `Bias ${report.structure.bias}`],
      });
    }
  }

  return ideas;
}

/** 生成确定性候选交易；没有合格结构时返回 null */
export function buildCandidate(
  report: SmcReport,
  params: StrategyParams,
  atr: number,
): Candidate | null {
  if (params.validUntil <= 0 || params.bias === "flat") return null;
  const price = report.currentPrice;
  if (!(price > 0) || !(atr > 0)) return null;

  const ideas = buildIdeas(report, price, atr, params);
  if (ideas.length === 0) return null;

  const scored = ideas.map((idea) => {
    let score = idea.baseScore;
    const evidence = [...idea.evidence];
    const aligned = (b: string, side: Side) =>
      (side === "long" && b === "bullish") || (side === "short" && b === "bearish");

    if (aligned(report.dailyBias.bias, idea.side)) {
      score += 0.10;
      evidence.push("✓ 日线偏好共振");
    }
    if (aligned(report.smt.type ?? "", idea.side) && report.smt.detected) {
      score += 0.08;
      evidence.push("✓ SMT 背离共振");
    }
    if (
      (idea.side === "long" && report.pdArray.currentBias === "discount") ||
      (idea.side === "short" && report.pdArray.currentBias === "premium")
    ) {
      score += 0.08;
      evidence.push("✓ PD 区间共振");
    }
    const topDraw = report.draw.find((d) => d.direction === idea.side);
    if (topDraw) {
      score += Math.min(0.06, topDraw.score * 0.02);
      evidence.push(`✓ 目标位 ${topDraw.type} @ ${topDraw.price.toFixed(2)}`);
    }
    return { ...idea, score: Math.min(1, score), evidence };
  });

  const maxDistAtr = (kind: "limit" | "stop") => (kind === "limit" ? 4.0 : 2.5);
  const viable = scored
    .filter((i) => Math.abs(i.entry - price) <= atr * maxDistAtr(i.kind))
    .sort((a, b) => b.score - a.score);
  const best = viable[0];
  if (!best || best.score < params.minConfidence) return null;

  const risk = atr * params.stopAtr;
  const sign = best.side === "long" ? 1 : -1;
  return {
    kind: best.kind,
    side: best.side,
    setup: best.setup,
    entry: best.entry,
    sl: best.entry - sign * risk,
    tp1: best.entry + sign * risk * params.tp1R,
    tp2: best.entry + sign * risk * Math.max(params.tp2R, params.tp1R + 0.2, params.minRr),
    score: best.score,
    reason: best.reason,
    evidence: best.evidence,
    paramsVersion: params.version,
    candleTime: report.candles[report.candles.length - 1]?.time ?? 0,
  };
}
