/**
 * PA 风格基线逻辑（来自参考项目 wtiaw/self-evolving-trader 自带的策略思路）。
 *
 * 单独保留作为对照基线，与用户自己的 ICT 规则（ict.ts）严格区分：
 *   - EMA20 回踩 → limit 入场
 *   - 收盘突破前高/前低 → stop 入场
 * 入场几何与成本过滤由 risk.ts 统一执行，这里只产出候选。
 */
import type { Candle, SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import type { Candidate, StrategyParams } from "./types.js";

function calcEma(candles: Candle[], period = 20): number[] {
  const k = 2 / (period + 1);
  const out: number[] = new Array(candles.length);
  let ema = candles[0].close;
  for (let i = 0; i < candles.length; i++) {
    ema = i === 0 ? candles[0].close : candles[i].close * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function makeCandidate(
  kind: "limit" | "stop",
  side: "long" | "short",
  setup: "pa_ema_pullback" | "pa_breakout",
  entry: number,
  risk: number,
  params: StrategyParams,
  reason: string,
  report: SmcReport,
): Candidate {
  const sign = side === "long" ? 1 : -1;
  const tp2R = Math.max(params.tp2R, params.tp1R + 0.2, params.minRr);
  const score = Math.min(1, Math.max(0, 0.55 + params.confidence * 0.35));
  return {
    kind,
    side,
    setup,
    entry,
    sl: entry - sign * risk,
    tp1: entry + sign * risk * params.tp1R,
    tp2: entry + sign * risk * tp2R,
    score,
    reason,
    evidence: ["PA 基线：EMA20 回踩/前高低突破", `报告结构 ${report.structure?.bias ?? "unknown"}`],
    paramsVersion: params.version,
    candleTime: report.candles[report.candles.length - 1]?.time ?? 0,
  };
}

/** 参考项目原版 PA 候选生成：EMA20 回踩优先，其次前高/前低突破 */
export function buildPaCandidate(
  report: SmcReport,
  params: StrategyParams,
  atr: number,
): Candidate | null {
  const candles = report.candles;
  if (candles.length < 25 || report.currentPrice <= 0 || atr <= 0 || params.bias === "flat") {
    return null;
  }
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const emas = calcEma(candles, 20);
  const ema = emas[emas.length - 1];
  const prevEma = emas[emas.length - 2];
  const price = report.currentPrice;
  const risk = atr * params.stopAtr;
  const buffer = atr * params.entryBufferAtr;
  const allowLong = params.bias === "both" || params.bias === "long";
  const allowShort = params.bias === "both" || params.bias === "short";

  // A. 回踩 EMA20（limit）
  if (allowLong && last.close > ema && ema >= prevEma && last.low <= ema + atr * 0.65 && price > ema) {
    const entry = Math.min(ema + buffer, price - atr * 0.10);
    if (entry > 0 && entry < price) {
      return makeCandidate(
        "limit", "long", "pa_ema_pullback", entry, risk, params,
        "价格回踩 EMA20 支撑后维持上方结构", report,
      );
    }
  }
  if (allowShort && last.close < ema && ema <= prevEma && last.high >= ema - atr * 0.65 && price < ema) {
    const entry = Math.max(ema - buffer, price + atr * 0.10);
    if (entry > price) {
      return makeCandidate(
        "limit", "short", "pa_ema_pullback", entry, risk, params,
        "价格反弹至 EMA20 压力后维持下方结构", report,
      );
    }
  }

  // B. 突破前高 / 前低（stop）
  if (allowLong && last.close > ema && last.close >= prev.high) {
    return makeCandidate(
      "stop", "long", "pa_breakout", last.high + buffer, risk, params,
      "收盘站上 EMA20 并突破前一根高点", report,
    );
  }
  if (allowShort && last.close < ema && last.close <= prev.low) {
    return makeCandidate(
      "stop", "short", "pa_breakout", last.low - buffer, risk, params,
      "收盘跌破 EMA20 并跌破前一根低点", report,
    );
  }

  return null;
}

export interface PaContext {
  /** 注入 AI Prompt 的 PA 基线事实 */
  text: string;
  /** 脚本参考候选，仅作上下文/回退，不替 AI 下单 */
  reference: Candidate | null;
}

export function describePaContext(
  report: SmcReport,
  params: StrategyParams,
  atr: number,
): PaContext {
  const reference = buildPaCandidate(report, params, atr);
  const candles = report.candles;
  const emas = candles.length > 0 ? calcEma(candles, 20) : [];
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const lines = [
    "【PA 基线上下文（参考项目 EMA20 回踩 / 前高低突破，代码只提供事实）】",
    `- EMA20=${emas[emas.length - 1]?.toFixed(2) ?? "n/a"}，前高=${prev?.high.toFixed(2) ?? "n/a"}，前低=${prev?.low.toFixed(2) ?? "n/a"}，ATR=${atr.toFixed(2)}`,
    last ? `- 最新收盘=${last.close.toFixed(2)}` : "",
    reference
      ? `- 脚本参考候选：${reference.kind} ${reference.side} ${reference.setup} entry=${reference.entry.toFixed(2)} sl=${reference.sl.toFixed(2)} tp1=${reference.tp1.toFixed(2)} tp2=${reference.tp2.toFixed(2)}`
      : "- 脚本参考候选：无",
  ].filter(Boolean);
  return { text: lines.join("\n"), reference };
}
