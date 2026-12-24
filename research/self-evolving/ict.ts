/**
 * 用户自定义 ICT 做单逻辑（与 pa.ts 的 PA 基线严格区分）。
 *
 * 两条规则共用同一个核心：先有「获取流动性（sweep）」，再把「获取流动性的那一段」
 * 定义为订单块 OB，等价格回踩进 OB 才入场，绝不追扫荡 K 线。
 *
 * 规则 1（ict_sweep_retrace）：
 *   价格扫荡流动性后快速反转离开 → 等回踩到扫荡段 OB 入场。
 *
 * 规则 2（ict_sweep_consolidate_reverse）：
 *   价格扫荡流动性后没有快速反转，而是回到流动性处继续震荡 →
 *   再次突破（二次扫荡）后立刻反转 → 取二次扫荡段为 OB，等回调到 OB 入场。
 *
 * 所有判定只使用已收盘 K 线，索引严格递增，不使用未来 K 线。
 */
import type { Candle, SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import { SMC_CONFIG } from "../../artifacts/api-server/src/lib/smc/config.js";
import type { Candidate, Side, StrategyParams } from "./types.js";

export type IctRule = "ict_sweep_retrace" | "ict_sweep_consolidate_reverse";

export interface IctOb {
  rule: IctRule;
  side: Side;
  /** OB 上沿 / 下沿：回踩进这个区间才算触发入场 */
  top: number;
  bottom: number;
  sweepIndex: number;
  /** 规则 2 为二次突破 K 线；规则 1 与 sweepIndex 相同 */
  breakIndex: number;
  reversalIndex: number;
  poolPrice: number;
  poolType: "BSL" | "SSL" | "EQH" | "EQL";
  evidence: string[];
}

export interface IctDetection {
  setup: IctOb | null;
  state: "none" | "waiting_retrace" | "retraced" | "invalidated";
  retraceIndex: number | null;
}

/**
 * 规则阈值只保留价格行为语义，不设「几根 K 线内」的机械窗口：
 * 快速反转 / 立马反转由位移实体判定，震荡由价格回到流动性附近判定，
 * 回踩有效直到 OB 远端被收盘击穿。
 */
export const ICT_RULES = {
  /** 强反转位移实体至少多少 ATR */
  displacementAtr: 0.8,
  /** 震荡阶段价格距池价位的容差（ATR 倍数） */
  consolidationAtr: 0.8,
  /** 扫荡后价格单方向远离池超过该 ATR 倍数，视为该段行情已走远、放弃此池 */
  abandonAtr: 4.0,
} as const;

interface Pool {
  index: number;
  price: number;
  side: Side; // SSL 被扫 → long；BSL 被扫 → short
  type: "BSL" | "SSL" | "EQH" | "EQL";
}

function findPools(candles: Candle[], lookback: number): Pool[] {
  const pools: Pool[] = [];
  const n = candles.length;
  for (let i = lookback; i < n - lookback; i++) {
    const hi = candles[i].high;
    const lo = candles[i].low;
    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= hi) isHigh = false;
      if (candles[j].low <= lo) isLow = false;
    }
    if (isHigh) pools.push({ index: i, price: hi, side: "short", type: "BSL" });
    if (isLow) pools.push({ index: i, price: lo, side: "long", type: "SSL" });
  }
  return pools;
}

function sweptBy(candle: Candle, pool: Pool): boolean {
  return pool.side === "long" ? candle.low < pool.price : candle.high > pool.price;
}

function isStrongReversal(
  candles: Candle[],
  k: number,
  side: Side,
  atr: number,
  sweepCandle: Candle,
): boolean {
  const c = candles[k];
  const body = Math.abs(c.close - c.open);
  if (body < atr * ICT_RULES.displacementAtr) return false;
  return side === "long"
    ? c.close > c.open && c.close > sweepCandle.open
    : c.close < c.open && c.close < sweepCandle.open;
}

function atPool(candle: Candle, pool: Pool, atr: number): boolean {
  return Math.abs(candle.close - pool.price) <= Math.max(atr * ICT_RULES.consolidationAtr, pool.price * 0.002);
}

/** 构造「获取流动性那一段」OB 区间 */
function buildObFromSweep(
  candles: Candle[],
  breakIndex: number,
  pool: Pool,
  atr: number,
): { top: number; bottom: number } | null {
  const c = candles[breakIndex];
  let top: number;
  let bottom: number;
  if (pool.side === "long") {
    bottom = Math.min(c.low, pool.price);
    top = c.open;
    // 插针扫荡（扫荡 K 线是阳线）时，向前找最后一根阴线作为 OB 上沿
    if (c.close > c.open) {
      for (let j = breakIndex - 1; j >= Math.max(0, breakIndex - 4); j--) {
        if (candles[j].close < candles[j].open) {
          top = candles[j].open;
          break;
        }
      }
    }
    if (top <= bottom) top = bottom + atr * 0.5;
  } else {
    top = Math.max(c.high, pool.price);
    bottom = c.open;
    if (c.close < c.open) {
      for (let j = breakIndex - 1; j >= Math.max(0, breakIndex - 4); j--) {
        if (candles[j].close > candles[j].open) {
          bottom = candles[j].open;
          break;
        }
      }
    }
    if (top <= bottom) bottom = top - atr * 0.5;
  }
  return bottom > 0 && top > bottom ? { top, bottom } : null;
}

/** 从单个流动性池识别它是否走出了规则 1 或规则 2（只看价格行为先后，不限 K 线根数） */
function matchPool(
  candles: Candle[],
  pool: Pool,
  lookback: number,
  atr: number,
): IctOb | null {
  const n = candles.length;
  // 摆动点确认后才可被扫荡，避免把形成摆动点的 K 线本身当作扫荡
  let sweepIndex = -1;
  for (let k = pool.index + lookback + 1; k < n; k++) {
    if (sweptBy(candles[k], pool)) {
      sweepIndex = k;
      break;
    }
  }
  if (sweepIndex < 0) return null;
  const sweepCandle = candles[sweepIndex];

  let sawConsolidation = false;
  for (let k = sweepIndex + 1; k < n; k++) {
    const c = candles[k];

    // 规则 1：扫荡后（回池震荡之前）出现强反转
    if (isStrongReversal(candles, k, pool.side, atr, sweepCandle)) {
      if (sawConsolidation) return null; // 震荡后无二次突破的反转，不属于两条规则
      const ob = buildObFromSweep(candles, sweepIndex, pool, atr);
      if (!ob) return null;
      return {
        rule: "ict_sweep_retrace",
        side: pool.side,
        ...ob,
        sweepIndex,
        breakIndex: sweepIndex,
        reversalIndex: k,
        poolPrice: pool.price,
        poolType: pool.type,
        evidence: [
          `扫 ${pool.type} @ ${pool.price.toFixed(2)}（K${sweepIndex}）后快速反转`,
          `OB = ${ob.bottom.toFixed(2)}..${ob.top.toFixed(2)}（获取流动性那一段）`,
        ],
      };
    }

    // 回到流动性价位附近震荡 → 转入规则 2 路径
    if (atPool(c, pool, atr)) {
      sawConsolidation = true;
      continue;
    }

    if (sawConsolidation && sweptBy(c, pool)) {
      // 规则 2：震荡后再次突破（二次扫荡）→ 立刻反转，取二次扫荡段为 OB
      for (let r = k + 1; r < n; r++) {
        if (isStrongReversal(candles, r, pool.side, atr, c)) {
          const ob = buildObFromSweep(candles, k, pool, atr);
          if (!ob) return null;
          return {
            rule: "ict_sweep_consolidate_reverse",
            side: pool.side,
            ...ob,
            sweepIndex,
            breakIndex: k,
            reversalIndex: r,
            poolPrice: pool.price,
            poolType: pool.type,
            evidence: [
              `首次扫 ${pool.type} @ ${pool.price.toFixed(2)} 后未快速反转，回到流动性处震荡`,
              `二次突破 @ K${k} 后立刻反转（K${r}）`,
              `OB = ${ob.bottom.toFixed(2)}..${ob.top.toFixed(2)}（二次扫荡那一段）`,
            ],
          };
        }
        // 价格已单方向远离二次扫荡极值，仍未反转 → 该段反转不成立
        const gone = pool.side === "long"
          ? c.low - candles[r].low > atr * ICT_RULES.abandonAtr
          : candles[r].high - c.high > atr * ICT_RULES.abandonAtr;
        if (gone) return null;
      }
      return null;
    }

    // 尚未回到流动性处震荡，价格已单方向走远 → 此池不再成立
    if (!sawConsolidation) {
      const gone = pool.side === "long"
        ? c.close - pool.price > atr * ICT_RULES.abandonAtr
        : pool.price - c.close > atr * ICT_RULES.abandonAtr;
      if (gone) return null;
    }
  }
  return null;
}

/** 检测最近一个有效的 ICT 结构及其回踩状态（不限回踩发生后的 K 线根数） */
export function detectIctSetup(
  candles: Candle[],
  timeframe: string,
  atr: number,
): IctDetection {
  const n = candles.length;
  const lookback = SMC_CONFIG.pivotLookbackPerTf[timeframe] ?? SMC_CONFIG.pivotLookback;
  if (n < lookback * 2 + 8 || atr <= 0) return { setup: null, state: "none", retraceIndex: null };

  // 从最近的摆动点往前找，兼顾开销与新鲜度
  const pools = findPools(candles, lookback).slice(-40).reverse();
  const setups: IctOb[] = [];
  for (const pool of pools) {
    const setup = matchPool(candles, pool, lookback, atr);
    if (setup) setups.push(setup);
  }
  if (setups.length === 0) return { setup: null, state: "none", retraceIndex: null };

  // 同一段二次扫荡+反转可能被近端池识别为规则 1、被首次扫荡池识别为规则 2；
  // 反转相同时优先起点更早的完整路径（规则 2），保留用户语义。
  setups.sort((a, b) => b.reversalIndex - a.reversalIndex || a.sweepIndex - b.sweepIndex);

  for (const setup of setups) {
    let retraceIndex: number | null = null;
    for (let k = setup.reversalIndex + 1; k < n; k++) {
      const c = candles[k];
      // 收盘击穿 OB 远端 → 结构失效
      if (setup.side === "long" ? c.close < setup.bottom : c.close > setup.top) {
        break;
      }
      const touched = setup.side === "long"
        ? c.low <= setup.top && c.high >= setup.bottom
        : c.high >= setup.bottom && c.low <= setup.top;
      if (touched) {
        retraceIndex = k;
        break;
      }
    }
    if (retraceIndex !== null) return { setup, state: "retraced", retraceIndex };
  }

  // 最新结构还没回踩 → 等待回踩
  return { setup: setups[0], state: "waiting_retrace", retraceIndex: null };
}

/** 把 ICT 结构转成候选交易；仅在价格回踩进 OB 时返回候选 */
export function buildIctCandidate(
  candles: Candle[],
  timeframe: string,
  params: StrategyParams,
  atr: number,
  report?: SmcReport,
  detection?: IctDetection,
): Candidate | null {
  if (params.bias === "flat") return null;
  const det = detection ?? detectIctSetup(candles, timeframe, atr);
  if (det.state !== "retraced" || !det.setup) return null;
  const ob = det.setup;
  if (params.bias === "long" && ob.side === "short") return null;
  if (params.bias === "short" && ob.side === "long") return null;

  const n = candles.length;
  const price = report?.currentPrice ?? candles[n - 1].close;
  const sign = ob.side === "long" ? 1 : -1;
  const buffer = atr * params.entryBufferAtr;
  let entry = ob.side === "long" ? ob.top - buffer : ob.bottom + buffer;
  // 若价格已深入 OB，挂在现价内侧一点，仍保持在 OB 区间内
  if (ob.side === "long" && entry > price) entry = price - atr * 0.05;
  if (ob.side === "short" && entry < price) entry = price + atr * 0.05;
  if (ob.side === "long" && !(entry > ob.bottom && entry <= price)) return null;
  if (ob.side === "short" && !(entry < ob.top && entry >= price)) return null;

  // 结构止损放 OB 远端外侧；太窄时放宽到 ATR 比例，避免手续费占风险过高
  let sl = ob.side === "long" ? ob.bottom - atr * 0.2 : ob.top + atr * 0.2;
  const minRisk = atr * Math.max(0.8, params.stopAtr * 0.5);
  if (Math.abs(entry - sl) < minRisk) sl = entry - sign * minRisk;
  const finalRisk = Math.abs(entry - sl);
  const tp2R = Math.max(params.tp2R, params.tp1R + 0.2, params.minRr);

  let score = ob.rule === "ict_sweep_consolidate_reverse" ? 0.65 : 0.60;
  const evidence = [...ob.evidence];
  if (report) {
    const daily = report.dailyBias?.bias;
    const pd = report.pdArray?.currentBias;
    if ((ob.side === "long" && daily === "bullish") ||
        (ob.side === "short" && daily === "bearish")) {
      score += 0.10;
      evidence.push("✓ 日线偏好共振");
    }
    if ((ob.side === "long" && pd === "discount") ||
        (ob.side === "short" && pd === "premium")) {
      score += 0.08;
      evidence.push("✓ PD 区间共振");
    }
    if (report.smt?.detected) {
      score += 0.06;
      evidence.push("✓ SMT 共振");
    }
  }
  score = Math.min(1, score);
  if (score < params.minConfidence) return null;

  return {
    kind: "limit",
    side: ob.side,
    setup: ob.rule,
    entry,
    sl,
    tp1: entry + sign * finalRisk * params.tp1R,
    tp2: entry + sign * finalRisk * tp2R,
    score,
    reason: ob.rule === "ict_sweep_retrace"
      ? "扫流动性后回踩扫荡段 OB 入场"
      : "扫流动性后回池震荡、二次突破反转，回踩扫荡段 OB 入场",
    evidence,
    paramsVersion: params.version,
    candleTime: candles[n - 1].time,
  };
}

export interface IctContext {
  /** 注入 AI Prompt 的 ICT 结构事实（代码只提供事实，不替 AI 下单） */
  text: string;
  setup: IctOb | null;
  state: IctDetection["state"];
  /** 脚本参考候选：仅用于离线分析桩或 AI 未给价格时的回退，默认不直接下单 */
  reference: Candidate | null;
}

/** 把 ICT 结构识别结果整理成 AI 可读证据，供 AI 自主分析入场 */
export function describeIctContext(
  candles: Candle[],
  timeframe: string,
  params: StrategyParams,
  atr: number,
  report?: SmcReport,
): IctContext {
  const det = detectIctSetup(candles, timeframe, atr);
  const reference = det.state === "retraced"
    ? buildIctCandidate(candles, timeframe, params, atr, report, det)
    : null;
  const lines: string[] = ["【ICT 结构扫描（代码仅提供事实，入场由 AI 决定）】"];
  if (!det.setup) {
    lines.push("- 当前窗口未识别到完整的「获取流动性 → 反转 → 回踩 OB」结构。");
  } else {
    for (const e of det.setup.evidence) lines.push(`- ${e}`);
    lines.push(`- OB 区间：${det.setup.bottom.toFixed(2)}..${det.setup.top.toFixed(2)}，方向 ${det.setup.side === "long" ? "做多" : "做空"}`);
    lines.push(`- 回踩状态：${det.state === "retraced" ? "价格已回踩进 OB，可评估入场" : "等待回踩到 OB，尚未触发入场"}`);
  }
  return { text: lines.join("\n"), setup: det.setup, state: det.state, reference };
}
