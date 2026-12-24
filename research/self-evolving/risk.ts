/**
 * 确定性风控：AI 只能调整参数，无法绕过这里的几何、成本与仓位约束。
 */
import type { Candle } from "../../artifacts/api-server/src/lib/smc/types.js";
import type { Candidate, Position, PositionSize, RiskLimits, StrategyParams } from "./types.js";

export function calcAtr(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const p = Math.min(period, candles.length - 1);
  let atr = 0;
  for (let i = 1; i < candles.length; i++) {
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    );
    atr = i < p ? atr + tr / p : (atr * (p - 1) + tr) / p;
  }
  return atr;
}

export const DEFAULT_RISK_LIMITS: RiskLimits = {
  equity: 10_000,
  riskPerTradePct: 0.01,
  maxBucketRiskPct: 0.03,
  maxTotalRiskPct: 0.06,
  maxLeverage: 5,
  maxConcentrationPct: 4,
  feeRate: 0.0004,
  maxCostR: 0.35,
  minNetRr: 1.0,
};

export interface RiskCheckResult {
  ok: boolean;
  reason: string;
  size?: PositionSize;
}

/** 当前持仓占用的风险与名义价值 */
export function openExposure(positions: Position[]): { risk: number; notional: number } {
  let risk = 0;
  let notional = 0;
  for (const pos of positions) {
    risk += Math.abs(pos.entry - pos.sl) * pos.remainingQty;
    notional += pos.entry * pos.remainingQty;
  }
  return { risk, notional };
}

/**
 * 下单前最终校验 + 动态定仓。
 * 顺序：策略有效性 → 方向 → 几何 → 成本/净盈亏比 → 风险预算 → 杠杆/集中度。
 */
export function validateAndSize(
  candidate: Candidate,
  price: number,
  atr: number,
  params: StrategyParams,
  positions: Position[],
  limits: RiskLimits = DEFAULT_RISK_LIMITS,
  nowSec = Math.floor(Date.now() / 1000),
): RiskCheckResult {
  const fail = (reason: string): RiskCheckResult => ({ ok: false, reason });
  if (!(price > 0) || !(atr > 0)) return fail("无效价格或 ATR");
  if (params.validUntil <= nowSec) return fail("策略已过期");
  if (params.bias === "flat") return fail("策略为 flat，禁止下单");
  if (params.bias === "long" && candidate.side === "short") return fail("策略仅允许做多");
  if (params.bias === "short" && candidate.side === "long") return fail("策略仅允许做空");

  const { entry, sl, tp1, tp2, side, kind } = candidate;
  const risk = Math.abs(entry - sl);
  if (risk < atr * 0.3 || risk > atr * 6.0) return fail("止损距离超出 0.3–6.0 ATR");

  // 入场方向几何
  if (side === "long" && !(sl < entry && entry < tp1 && tp1 < tp2)) return fail("多头几何非法");
  if (side === "short" && !(sl > entry && entry > tp1 && tp1 > tp2)) return fail("空头几何非法");

  // 入场价相对现价的偏移约束
  const dist = Math.abs(entry - price);
  if (kind === "limit" && dist > atr * 4.0) return fail("限价单离现价超过 4 ATR");
  if (kind === "stop" && dist > atr * 2.5) return fail("止损单离现价超过 2.5 ATR");
  if (kind === "limit" && ((side === "long" && entry > price) || (side === "short" && entry < price))) {
    return fail("限价单方向错误");
  }
  if (kind === "stop" && ((side === "long" && entry < price) || (side === "short" && entry > price))) {
    return fail("突破单方向错误");
  }

  // 风险预算 → 定仓 → 名义价值（= 保证金/本金 × 杠杆）
  const exposure = openExposure(positions);
  const budget = limits.equity * limits.riskPerTradePct * params.riskMultiplier;
  const maxTotalRisk = limits.equity * limits.maxTotalRiskPct;
  const remainingTotal = Math.max(0, maxTotalRisk - exposure.risk);
  const remainingBucket = Math.max(0, limits.equity * limits.maxBucketRiskPct - exposure.risk);
  const riskAmount = Math.min(budget, remainingTotal, remainingBucket);
  if (riskAmount <= 0) return fail("组合风险预算已用尽");

  const qty = riskAmount / risk;
  const notional = qty * entry; // 名义价值 = 保证金（本金）× 杠杆

  // 币安 0.04% 单边手续费：按名义价值（本金 × 杠杆）计，往返 = 开仓 + 平仓各一次
  const singleLegFee = notional * limits.feeRate;
  const roundTripFee = singleLegFee * 2;
  const costPrice = roundTripFee / qty; // 每单位价格的往返手续费 ≈ entry × 2 × feeRate
  const costR = roundTripFee / riskAmount;
  if (costR > limits.maxCostR) return fail(`手续费占风险 ${(costR * 100).toFixed(1)}% 超过上限`);
  const tp1Net = Math.abs(tp1 - entry) - costPrice;
  const tp2Net = Math.abs(tp2 - entry) - costPrice;
  if (tp1Net <= 0 || tp2Net <= 0) return fail("止盈收益不足以覆盖手续费");
  if (tp1Net / risk < 0.3) return fail("TP1 净收益低于 0.3R");
  const netRr = tp2Net / (risk + costPrice);
  if (netRr < limits.minNetRr) return fail(`扣费后净盈亏比 ${netRr.toFixed(2)} 低于 ${limits.minNetRr}`);
  if (Math.abs(tp2 - entry) / risk < params.minRr) return fail("TP2 未达到最低盈亏比要求");

  if (notional > limits.equity * limits.maxLeverage) return fail("超出最大杠杆");
  if (notional > limits.equity * limits.maxConcentrationPct) return fail("超出单标的集中度");

  return {
    ok: true,
    reason: "通过",
    size: { qty, notional, riskAmount, costPrice, netRr },
  };
}
