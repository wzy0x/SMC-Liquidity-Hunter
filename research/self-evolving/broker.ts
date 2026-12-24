/**
 * 本地模拟盘（paper trading）：只使用本地账本，不连接实盘，不读取交易凭据。
 *
 * 参考思路：保留订单回执/失败原因、保护单状态机、重启后按信号键对账避免重复下单。
 * 成交模拟采用保守顺序：同一根 K 线内先判止损，再判 TP1，最后判 TP2。
 */
import fs from "node:fs";
import path from "node:path";
import type { Candle } from "../../artifacts/api-server/src/lib/smc/types.js";
import { DEFAULT_RISK_LIMITS, validateAndSize, type RiskCheckResult } from "./risk.js";
import type {
  Candidate,
  ClosedTrade,
  PaperAccount,
  PaperOrder,
  Position,
  RiskLimits,
  StrategyParams,
} from "./types.js";

const TF_MINUTES: Record<string, number> = {
  "1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440,
};
const MAX_HOLD_BARS = 48;
const TP1_CLOSE_FRACTION = 0.5;

export function defaultAccountFile(): string {
  return path.resolve(process.cwd(), ".trader_data", "paper_account.json");
}

export function createAccount(initialEquity: number, params: StrategyParams, nowSec: number): PaperAccount {
  return {
    cash: initialEquity,
    initialEquity,
    params,
    orders: [],
    positions: [],
    trades: [],
    processedSignals: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    updatedAt: nowSec,
  };
}

export function loadAccount(file = defaultAccountFile()): PaperAccount | null {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as PaperAccount;
}

export function saveAccount(account: PaperAccount, file = defaultAccountFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(account, null, 2), "utf8");
}

export function signalKey(
  symbol: string,
  timeframe: string,
  candleTime: number,
  candidate: Candidate,
): string {
  return `${symbol}|${timeframe}|${candleTime}|${candidate.side}|${candidate.setup}|${candidate.paramsVersion}`;
}

export interface StepInput {
  bar: Candle;
  symbol: string;
  timeframe: string;
  price: number;
  atr: number;
  params: StrategyParams;
  candidate: Candidate | null;
  decisionReason: string;
  cycle: string;
  limits?: RiskLimits;
  nowSec: number;
  /** 传入则校验失败原因会记录到订单回执 */
  allowNewOrder?: boolean;
}

export interface StepOutcome {
  newOrders: PaperOrder[];
  newTrades: ClosedTrade[];
  riskRejections: RiskCheckResult[];
  actions: string[];
}

function closePosition(
  account: PaperAccount,
  pos: Position,
  exit: number,
  qty: number,
  outcome: ClosedTrade["outcome"],
  closeTime: number,
  limits: RiskLimits,
  cycle: string,
  allocatedOpenFee: number,
): ClosedTrade {
  const sign = pos.side === "long" ? 1 : -1;
  // 平仓手续费 = 平仓名义价值（本金 × 杠杆）× 0.04%；开仓费已在开仓时从现金扣除，
  // 这里仅按平仓比例分摊进 costR 做 R 归因，避免现金流重复扣费。
  const closeFee = exit * qty * limits.feeRate;
  const grossR = (sign * (exit - pos.entry)) / pos.initialRisk;
  const costR = (closeFee + allocatedOpenFee) / (pos.initialRisk * pos.remainingQty);
  const r = Number((grossR - costR).toFixed(4));
  const trade: ClosedTrade = {
    id: `trade-${pos.id}-${outcome}`,
    orderId: pos.orderId,
    symbol: pos.symbol,
    timeframe: pos.timeframe,
    side: pos.side,
    setup: pos.setup,
    entry: pos.entry,
    exit,
    qty,
    outcome,
    r,
    creditR: r,
    costR: Number(costR.toFixed(4)),
    openedAt: pos.openedAt,
    closedAt: closeTime,
    paramsVersion: pos.paramsVersion,
    decisionReason: pos.decisionReason,
    evidence: pos.evidence,
    cycle,
  };
  account.cash += sign * (exit - pos.entry) * qty - closeFee;
  account.trades.push(trade);
  return trade;
}

/** 推进一根已收盘 K 线：先处理存量订单与持仓，再决定是否提交新单 */
export function stepAccount(account: PaperAccount, input: StepInput): StepOutcome {
  const { bar, symbol, timeframe, price, atr, params, candidate, decisionReason, cycle, nowSec } = input;
  const limits: RiskLimits = input.limits ?? {
    ...DEFAULT_RISK_LIMITS,
    equity: account.cash + account.positions.reduce(
      (s, p) => s + p.remainingQty * (price - p.entry) * (p.side === "long" ? 1 : -1), 0,
    ),
  };

  const out: StepOutcome = { newOrders: [], newTrades: [], riskRejections: [], actions: [] };

  // 1) 挂单成交 / 过期
  for (const order of account.orders) {
    if (order.status !== "pending") continue;
    if (bar.time > order.expiresAt) {
      order.status = "expired";
      order.cancelReason = "信号有效期届满";
      out.actions.push(`过期撤单 ${order.id}`);
      continue;
    }
    const hit = order.kind === "market"
      ? true
      : order.kind === "limit"
        ? (order.side === "long" ? bar.low <= order.entry : bar.high >= order.entry)
        : (order.side === "long" ? bar.high >= order.entry : bar.low <= order.entry);
    if (!hit) continue;

    order.status = "filled";
    order.filledAt = bar.time;
    const risk = Math.abs(order.entry - order.sl);
    // 开仓手续费 = 开仓名义价值（保证金/本金 × 杠杆）× 0.04%，只收一次并分摊到各次平仓
    const openFee = order.entry * order.qty * limits.feeRate;
    account.cash -= openFee;
    const pos: Position = {
      id: `pos-${order.id}`,
      orderId: order.id,
      symbol: order.symbol,
      timeframe: order.timeframe,
      side: order.side,
      setup: order.setup,
      entry: order.entry,
      initialQty: order.qty,
      remainingQty: order.qty,
      sl: order.sl,
      tp1: order.tp1,
      tp2: order.tp2,
      initialRisk: risk,
      openFee,
      tp1Hit: false,
      paramsVersion: order.paramsVersion,
      openedAt: bar.time,
      decisionReason: order.decisionReason,
      evidence: order.evidence,
    };
    account.positions.push(pos);
    out.newOrders.push(order);
    out.actions.push(`成交 ${order.id} ${order.side} @ ${order.entry.toFixed(2)}`);
  }

  // 2) 持仓保护单推进（保守顺序：SL → TP1 → TP2 → 时间平仓）
  const closePart = (pos: Position, exit: number, qty: number, outcome: ClosedTrade["outcome"]) => {
    const allocatedOpenFee = pos.openFee * (qty / pos.remainingQty);
    pos.openFee -= allocatedOpenFee;
    out.newTrades.push(closePosition(account, pos, exit, qty, outcome, bar.time, limits, cycle, allocatedOpenFee));
  };
  const tfMin = TF_MINUTES[timeframe] ?? 60;
  const maxHoldSec = MAX_HOLD_BARS * tfMin * 60;
  for (const pos of [...account.positions]) {
    if (pos.remainingQty <= 0) continue;
    const hitSl = pos.side === "long" ? bar.low <= pos.sl : bar.high >= pos.sl;
    const hitTp1 = pos.side === "long" ? bar.high >= pos.tp1 : bar.low <= pos.tp1;
    const hitTp2 = pos.side === "long" ? bar.high >= pos.tp2 : bar.low <= pos.tp2;

    if (hitSl) {
      closePart(pos, pos.sl, pos.remainingQty, "sl");
      pos.remainingQty = 0;
      out.actions.push(`止损 ${pos.id} @ ${pos.sl.toFixed(2)}`);
      continue;
    }
    if (!pos.tp1Hit && hitTp1) {
      const qty = pos.remainingQty * TP1_CLOSE_FRACTION;
      closePart(pos, pos.tp1, qty, "tp1");
      pos.remainingQty -= qty;
      pos.tp1Hit = true;
      pos.sl = pos.entry; // 移至保本
      out.actions.push(`TP1 减仓 ${pos.id} @ ${pos.tp1.toFixed(2)}`);
    }
    if (pos.tp1Hit && hitTp2 && pos.remainingQty > 0) {
      closePart(pos, pos.tp2, pos.remainingQty, "tp2");
      pos.remainingQty = 0;
      out.actions.push(`TP2 平仓 ${pos.id} @ ${pos.tp2.toFixed(2)}`);
      continue;
    }
    if (bar.time - pos.openedAt >= maxHoldSec && pos.remainingQty > 0) {
      closePart(pos, bar.close, pos.remainingQty, "time_stop");
      pos.remainingQty = 0;
      out.actions.push(`时间平仓 ${pos.id} @ ${bar.close.toFixed(2)}`);
    }
  }
  account.positions = account.positions.filter((p) => p.remainingQty > 1e-10);

  // 3) 新候选下单（幂等去重 + 风控终检）
  account.orders = account.orders.filter((o) => o.status === "pending");
  if (candidate && input.allowNewOrder !== false) {
    const key = signalKey(symbol, timeframe, candidate.candleTime, candidate);
    const busy = account.positions.some((p) => p.symbol === symbol) ||
      account.orders.some((o) => o.symbol === symbol && o.status === "pending");
    if (!busy && !account.processedSignals.includes(key)) {
      const check = validateAndSize(candidate, price, atr, params, account.positions, limits, nowSec);
      if (!check.ok || !check.size) {
        out.riskRejections.push(check);
        out.actions.push(`风控拒绝: ${check.reason}`);
      } else {
        const order: PaperOrder = {
          id: `ord-${key.replace(/\|/g, "_")}`,
          signalKey: key,
          symbol,
          timeframe,
          kind: candidate.kind,
          side: candidate.side,
          setup: candidate.setup,
          entry: candidate.entry,
          sl: candidate.sl,
          tp1: candidate.tp1,
          tp2: candidate.tp2,
          qty: check.size.qty,
          paramsVersion: candidate.paramsVersion,
          decisionReason,
          evidence: candidate.evidence,
          createdAt: bar.time,
          expiresAt: bar.time + Math.max(300, params.validUntil - nowSec),
          status: "pending",
        };
        account.orders.push(order);
        account.processedSignals.push(key);
        if (account.processedSignals.length > 500) account.processedSignals = account.processedSignals.slice(-500);
        out.newOrders.push(order);
        out.actions.push(`提交挂单 ${order.id} ${order.kind} @ ${order.entry.toFixed(2)} qty=${order.qty.toFixed(4)}`);
      }
    }
  }

  account.updatedAt = nowSec;
  return out;
}

export function accountEquity(account: PaperAccount, price: number): number {
  return account.cash + account.positions.reduce(
    (s, p) => s + (p.side === "long" ? 1 : -1) * (price - p.entry) * p.remainingQty,
    0,
  );
}
