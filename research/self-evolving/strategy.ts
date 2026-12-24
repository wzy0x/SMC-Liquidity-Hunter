/**
 * 有界、可版本化的策略参数。
 *
 * 参考思路：AI 只能提交受范围限制的补丁，所有数值 clamp 后生效；
 * 只有参数实际变化才递增 version，并携带 TTL，过期信号不进入订单流程。
 */
import type { Bias, ParamsSource, StrategyParams, StrategyPatch } from "./types.js";

export const PARAM_BOUNDS = {
  riskMultiplier: [0.25, 1.25],
  entryBufferAtr: [0, 0.5],
  stopAtr: [0.5, 3.0],
  tp1R: [0.5, 4.0],
  tp2R: [0.5, 8.0],
  minRr: [1.0, 4.0],
  minConfidence: [0, 1],
  confidence: [0, 1],
  validSeconds: [300, 21_600],
} as const;

const VALID_BIAS: readonly Bias[] = ["long", "short", "both", "flat"];

function clamp(value: unknown, [lo, hi]: readonly [number, number], fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

export function defaultParams(nowSec: number): StrategyParams {
  return {
    version: 1,
    bias: "both",
    riskMultiplier: 1.0,
    entryBufferAtr: 0.05,
    stopAtr: 2.0,
    tp1R: 1.2,
    tp2R: 2.2,
    minRr: 1.4,
    minConfidence: 0.45,
    confidence: 0,
    validUntil: 0,
    updatedAt: nowSec,
    source: "defaults",
    reason: "初始默认参数",
  };
}

/** 规范化策略补丁：clamp 数值、修正 TP2 几何关系，返回完整新参数 */
export function applyStrategyPatch(
  prev: StrategyParams,
  patch: StrategyPatch | undefined,
  nowSec: number,
  source: ParamsSource,
  reason: string,
): StrategyParams {
  const p: StrategyPatch = patch ?? {};
  const bias: Bias =
    typeof p.bias === "string" && VALID_BIAS.includes(p.bias.toLowerCase() as Bias)
      ? (p.bias.toLowerCase() as Bias)
      : prev.bias;

  const next: StrategyParams = {
    ...prev,
    bias,
    riskMultiplier: clamp(p.riskMultiplier, PARAM_BOUNDS.riskMultiplier, prev.riskMultiplier),
    entryBufferAtr: clamp(p.entryBufferAtr, PARAM_BOUNDS.entryBufferAtr, prev.entryBufferAtr),
    stopAtr: clamp(p.stopAtr, PARAM_BOUNDS.stopAtr, prev.stopAtr),
    tp1R: clamp(p.tp1R, PARAM_BOUNDS.tp1R, prev.tp1R),
    tp2R: clamp(p.tp2R, PARAM_BOUNDS.tp2R, prev.tp2R),
    minRr: clamp(p.minRr, PARAM_BOUNDS.minRr, prev.minRr),
    minConfidence: clamp(p.minConfidence, PARAM_BOUNDS.minConfidence, prev.minConfidence),
    confidence: clamp(p.confidence, PARAM_BOUNDS.confidence, prev.confidence),
    updatedAt: nowSec,
    source,
    reason,
  };

  // TP2 必须优于 TP1 且满足最低盈亏比
  next.tp2R = Math.min(
    PARAM_BOUNDS.tp2R[1],
    Math.max(next.tp2R, next.tp1R + 0.2, next.minRr),
  );

  const ttl = clamp(p.validSeconds, PARAM_BOUNDS.validSeconds, 1800);
  next.validUntil = nowSec + Math.round(ttl);

  // 仅行为参数变化才递增版本；updatedAt / validUntil / reason 属于元信息
  const BEHAVIOR_KEYS = [
    "bias", "riskMultiplier", "entryBufferAtr", "stopAtr",
    "tp1R", "tp2R", "minRr", "minConfidence", "confidence",
  ] as const;
  if (BEHAVIOR_KEYS.some((k) => next[k] !== prev[k])) {
    next.version = prev.version + 1;
  }
  return next;
}

/** 策略是否仍在有效期内（flat 也算 active，但会阻止下单） */
export function isStrategyActive(params: StrategyParams, nowSec: number): boolean {
  return params.validUntil > nowSec;
}
