/**
 * 候选交易分派入口与 AI 上下文压缩。
 *
 * 风格隔离：
 *   - ict.ts：用户自己的 ICT 规则（扫流动性 → 回踩扫荡段 OB 入场），默认启用
 *   - pa.ts ：参考项目自带的 EMA20 回踩/突破 PA 基线，仅作对照
 */
import type { Candle, SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import { buildIctCandidate } from "./ict.js";
import { buildPaCandidate } from "./pa.js";
import type { Candidate, SignalStyle, StrategyParams } from "./types.js";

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

/** 按指定风格生成候选交易（默认用户 ICT 规则） */
export function buildCandidate(
  report: SmcReport,
  params: StrategyParams,
  atr: number,
  style: SignalStyle = "ict",
  allCandles?: Candle[],
): Candidate | null {
  return style === "pa"
    ? buildPaCandidate(report, params, atr)
    : buildIctCandidate(allCandles ?? report.candles, report.timeframe, params, atr, report);
}
