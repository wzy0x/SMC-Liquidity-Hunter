/**
 * 自动复盘：把真实模拟成交与原始决策对齐，生成经验卡，
 * 并从近期实绩中提炼受范围限制的策略补丁，形成自进化闭环。
 */
import { experienceSummary } from "./cards.js";
import type { ClosedTrade, ExperienceCard, StrategyPatch } from "./types.js";

export function reviewTrade(trade: ClosedTrade): ExperienceCard {
  const outcome =
    trade.outcome === "tp2" ? "止盈 2" :
    trade.outcome === "tp1" ? "止盈 1" :
    trade.outcome === "sl" ? "止损" : "时间平仓";

  const quality = Math.min(1, Math.max(0.05, 0.5 + trade.creditR * 0.18));
  return {
    id: `card-${trade.id}`,
    episode: trade.orderId,
    cycle: trade.cycle,
    symbol: trade.symbol,
    timeframe: trade.timeframe,
    source: "binance_um",
    action: "place_limit", // 实际品类由 setup 表达，保留参考项目的动作字段语义
    setupType: trade.setup,
    side: trade.side,
    outcome,
    r: trade.r,
    creditR: trade.creditR,
    costR: trade.costR,
    quality,
    reason: trade.decisionReason,
    evidence: [trade.decisionReason, ...trade.evidence].filter(Boolean).slice(0, 6),
    zoneText: `${trade.setup} 入场 ${trade.entry.toFixed(2)}，方向 ${trade.side}`,
    after: `平仓 ${trade.exit.toFixed(2)}（${outcome}）`,
    decisionTime: trade.openedAt,
    paramsVersion: trade.paramsVersion,
    reviewSource: "auto_trade_review",
  };
}

/** 基于最近成交实绩给出保守参数修订（正式生效仍经过 strategy.ts 的 clamp） */
export function reviewToStrategyPatch(cards: ExperienceCard[], minSamples = 4): StrategyPatch | undefined {
  const recent = cards.slice(0, 12);
  if (recent.length < minSamples) return undefined;
  const stat = experienceSummary(recent);
  const patch: StrategyPatch = {};
  if (stat.avgNetR < -0.25 || stat.winRate < 0.35) {
    patch.riskMultiplier = 0.85;
    patch.minConfidence = 0.55;
  } else if (stat.avgNetR > 0.25 && stat.winRate >= 0.5) {
    patch.riskMultiplier = 1.05;
    patch.minConfidence = 0.45;
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}
