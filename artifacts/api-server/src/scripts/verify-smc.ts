/**
 * SMC 识别准确性审计脚本（基于币安 USDT-M 永续真实 K 线）。
 *
 * 运行：
 *   npx tsx artifacts/api-server/src/scripts/verify-smc.ts [symbol ...] [--tf 4h,1h]
 *
 * 对每个 (品种, 周期)：
 *   1. 拉取真实永续 K 线并构建 SmcReport
 *   2. 用独立实现的 ICT 判定规则逐项核对引擎输出
 *      - FVG：几何定义（三 K 线不重叠）、回补比例、重复/范围
 *      - 结构：BOS/CHoCH 的确认时点（是否未来函数）、是否有收盘突破、标注是否与前置趋势一致
 *      - 订单块：方向、区间合法性、是否已缓解/破坏（独立重放）、重复项、"valid" 语义
 *      - 流动性：wasSwept 是否真的是"扫荡"（插针收回）而不是"收盘突破"
 *      - SMT：按时间戳对齐的真实背离核验
 *   3. 输出 JSON 结果与可读汇总
 */
import fs from "node:fs";
import path from "node:path";
import { fetchBinanceFuturesCandlesWithSource } from "../lib/fetchers/binance.js";
import { buildReport } from "../lib/smc/report.js";
import { analyzeFVG } from "../lib/smc/fvg.js";
import { analyzeStructure } from "../lib/smc/structure.js";
import { analyzeOrderBlocks } from "../lib/smc/order-blocks.js";
import { analyzeLiquidity } from "../lib/smc/liquidity.js";
import { SMC_CONFIG } from "../lib/smc/config.js";
import type { Candle, SmcReport } from "../lib/smc/types.js";

// ── CLI 参数 ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
let symbols = ["BTCUSDT", "ETHUSDT"];
let timeframes = ["4h", "1h", "15m"];
const rest: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--tf" && args[i + 1]) {
    timeframes = args[i + 1].split(",");
    i++;
  } else if (!args[i].startsWith("--")) {
    rest.push(args[i]);
  }
}
if (rest.length > 0) symbols = rest.map((s) => s.toUpperCase());

const outDir = path.resolve(process.cwd(), "docs", "smc-audit");

// ── 工具 ──────────────────────────────────────────────────────────────────────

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

function pct(n: number, d: number): number {
  if (d === 0) return 0;
  return Math.round((n / d) * 1000) / 10;
}

function iso(t: number): string {
  return new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16);
}

function round(n: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

// ── FVG 独立审计 ──────────────────────────────────────────────────────────────

interface FvgAudit {
  candles: number;
  windowBars: number;
  geometricGapsInWindow: number;
  displacementGapsInWindow: number;
  engineDetectedInWindow: number;
  matchedGeometric: number;
  precisionPct: number;
  recallVsGeometricPct: number;
  recallVsDisplacementPct: number;
  boundMismatches: number;
  fillTrackingMismatches: number;
  fullFillStillListed: number;
  oldFilledListed: number;
}

function avgVol(candles: Candle[], i: number, period = 20): number {
  const slice = candles.slice(Math.max(0, i - period), i);
  if (slice.length === 0) return 1;
  return slice.reduce((s, c) => s + c.volume, 0) / slice.length;
}

function trueFillFraction(candles: Candle[], i: number, top: number, bottom: number): number {
  const h = top - bottom;
  if (h <= 0) return 0;
  let filled = 0;
  for (let k = i + 2; k < candles.length; k++) {
    const overlap = Math.min(candles[k].high, top) - Math.max(candles[k].low, bottom);
    if (overlap > 0) filled += overlap / h;
    if (filled >= 1) return 1;
  }
  return Math.min(1, filled);
}

function auditFvg(candles: Candle[], fvg: SmcReport["fvg"]): FvgAudit {
  const n = candles.length;
  const windowBars = 200;
  const start = Math.max(1, n - windowBars);

  const geom = new Map<number, { type: "bullish" | "bearish"; bottom: number; top: number; displacement: boolean }>();
  let geomCount = 0;
  let dispCount = 0;

  for (let i = 1; i < n - 1; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    const next = candles[i + 1];
    const range = curr.high - curr.low;
    const bodyRatio = range > 0 ? Math.abs(curr.close - curr.open) / range : 0;
    const volOk = curr.volume / avgVol(candles, i) >= (SMC_CONFIG.volumeSpikeMin.crypto ?? 0);
    const disp = bodyRatio >= SMC_CONFIG.fvgMinBodyRatio && volOk;

    let found: { type: "bullish" | "bearish"; bottom: number; top: number } | null = null;
    if (curr.close > curr.open && prev.high < next.low) {
      found = { type: "bullish", bottom: prev.high, top: next.low };
    } else if (curr.close < curr.open && prev.low > next.high) {
      found = { type: "bearish", bottom: next.high, top: prev.low };
    }
    if (!found) continue;
    geom.set(i, { ...found, displacement: disp });
    if (i >= start) {
      geomCount++;
      if (disp) dispCount++;
    }
  }

  const detected = fvg.filter((g) => g.index >= start);
  let matched = 0;
  let boundMismatches = 0;
  let fillMismatches = 0;
  let fullFillListed = 0;
  let oldFilled = 0;
  for (const g of fvg) {
    if (g.fillFraction >= 1) fullFillListed++;
    if (g.fillFraction >= 1 || (n - 1 - g.index) > SMC_CONFIG.liquidityHalfLifeBars["4h"] && g.fillFraction > 0.5) oldFilled++;
  }
  for (const g of detected) {
    const t = geom.get(g.index);
    if (t && t.type === g.type) {
      matched++;
      if (Math.abs(t.bottom - g.bottom) > 1e-6 || Math.abs(t.top - g.top) > 1e-6) boundMismatches++;
      const fill = trueFillFraction(candles, g.index, g.top, g.bottom);
      if (Math.abs(fill - g.fillFraction) > 0.05) fillMismatches++;
    }
  }
  return {
    candles: n,
    windowBars,
    geometricGapsInWindow: geomCount,
    displacementGapsInWindow: dispCount,
    engineDetectedInWindow: detected.length,
    matchedGeometric: matched,
    precisionPct: pct(matched, detected.length),
    recallVsGeometricPct: pct(matched, geomCount),
    recallVsDisplacementPct: pct(matched, dispCount),
    boundMismatches,
    fillTrackingMismatches: fillMismatches,
    fullFillStillListed: fullFillListed,
    oldFilledListed: oldFilled,
  };
}

// ── 结构独立审计 ──────────────────────────────────────────────────────────────

interface StructureAudit {
  pivots: number;
  breaks: number;
  bos: number;
  choch: number;
  lookaheadTimestamps: number;       // 突破时间戳落在枢轴确认之前（实时不可知）
  closeBeyondPriorSwing: number;     // 突破时有收盘价越过前一个摆动高/低点
  closeBeyondRatePct: number;
  labelConsistentWithTrend: number;  // 基于前置摆动序列判定的 BOS/CHoCH 是否与引擎分类一致
  labelConsistencyPct: number;
  samePriceAsPivot: number;
  breaksDetail: Array<{
    time: string; type: string; direction: string; price: number;
    prevTrend: string; closeConfirmed: boolean; lookaheadBars: number;
  }>;
}

function auditStructure(candles: Candle[], tf: string, structure: SmcReport["structure"]): StructureAudit {
  const lookback = SMC_CONFIG.pivotLookbackPerTf[tf] ?? SMC_CONFIG.pivotLookback;
  const atrPeriod = SMC_CONFIG.atrPeriodPerTf[tf] ?? SMC_CONFIG.atrPeriod;
  const atr = calcATR(candles, atrPeriod);

  // 独立计算摆动点（与引擎同一定义），并建立 index -> pivot 映射
  const highSet = new Set<number>();
  const lowSet = new Set<number>();
  for (let i = lookback; i < candles.length - lookback; i++) {
    const noise = atr[i] * 0.5;
    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high - noise) isHigh = false;
      if (candles[j].low <= candles[i].low + noise) isLow = false;
    }
    if (isHigh) highSet.add(i);
    if (isLow) lowSet.add(i);
  }

  // 引擎标签序列，用于重建"突破前"的摆动结构
  const allPivots = [...structure.pivots].sort((a, b) => a.index - b.index);

  const detail: StructureAudit["breaksDetail"] = [];
  let lookahead = 0;
  let closeBeyond = 0;
  let labelConsistent = 0;
  let samePrice = 0;

  for (const b of structure.breaks) {
    const isBull = b.direction === "bullish";
    const idx = b.index;
    const isSwingCandle = isBull ? highSet.has(idx) : lowSet.has(idx);
    if (isBull ? Math.abs(candles[idx].high - b.price) < 1e-6 : Math.abs(candles[idx].low - b.price) < 1e-6) {
      samePrice++;
    }

    // 前置趋势：用突破前的摆动高/低点序列判定
    //   最近高点更高 且 最近低点更高 → bullish；两者都更低 → bearish；混合 → neutral
    const beforeAll = allPivots.filter((p) => p.index < idx);
    const highsBefore = beforeAll.filter((p) => p.type === "HH" || p.type === "LH");
    const lowsBefore = beforeAll.filter((p) => p.type === "HL" || p.type === "LL");
    let prevTrend = "neutral";
    if (highsBefore.length >= 2 && lowsBefore.length >= 2) {
      const highHigher = highsBefore[highsBefore.length - 1].price > highsBefore[highsBefore.length - 2].price;
      const lowHigher = lowsBefore[lowsBefore.length - 1].price > lowsBefore[lowsBefore.length - 2].price;
      if (highHigher && lowHigher) prevTrend = "bullish";
      else if (!highHigher && !lowHigher) prevTrend = "bearish";
    }

    // 标准分类：无明确前置趋势时首次突破记 BOS；顺势突破 = BOS；逆势突破 = CHoCH
    const expectedType = prevTrend === "neutral"
      ? "BOS"
      : (prevTrend === b.direction ? "BOS" : "CHoCH");
    if (expectedType === b.type) labelConsistent++;

    // 是否存在收盘价真正越过前一个摆动高/低点（收盘突破确认）
    const priorOpposite = allPivots.filter((p) => p.index < idx && (isBull ? p.type === "LH" || p.type === "HH" : p.type === "HL" || p.type === "LL"));
    const refPivot = priorOpposite[priorOpposite.length - 1];
    let confirmed = false;
    if (refPivot) {
      const from = Math.max(0, idx - lookback);
      for (let k = from; k <= Math.min(candles.length - 1, idx + lookback); k++) {
        if (isBull && candles[k].close > refPivot.price) { confirmed = true; break; }
        if (!isBull && candles[k].close < refPivot.price) { confirmed = true; break; }
      }
    }
    if (confirmed) closeBeyond++;

    // 未来函数检查：突破引用的价位来自某个摆动点，只有在该摆动点
    // 右移 lookback 根 K 线确认之后才可知。若突破时间早于该确认时间，则属于重绘/未来函数。
    const refPivots = allPivots.filter(
      (p) => p.index < idx && Math.abs(p.price - b.price) < 1e-6,
    );
    const pivotConfirmIdx = refPivots.length > 0
      ? Math.max(...refPivots.map((p) => p.index + lookback))
      : -Infinity;
    const lookaheadBars = Number.isFinite(pivotConfirmIdx) && idx < pivotConfirmIdx
      ? pivotConfirmIdx - idx
      : 0;
    if (lookaheadBars > 0) lookahead++;

    detail.push({
      time: iso(b.time),
      type: b.type,
      direction: b.direction,
      price: b.price,
      prevTrend,
      closeConfirmed: confirmed,
      lookaheadBars,
    });
  }

  return {
    pivots: structure.pivots.length,
    breaks: structure.breaks.length,
    bos: structure.breaks.filter((b) => b.type === "BOS").length,
    choch: structure.breaks.filter((b) => b.type === "CHoCH").length,
    lookaheadTimestamps: lookahead,
    closeBeyondPriorSwing: closeBeyond,
    closeBeyondRatePct: pct(closeBeyond, structure.breaks.length),
    labelConsistentWithTrend: labelConsistent,
    labelConsistencyPct: pct(labelConsistent, structure.breaks.length),
    samePriceAsPivot: samePrice,
    breaksDetail: detail,
  };
}

// ── 订单块独立审计 ────────────────────────────────────────────────────────────

interface ObAudit {
  total: number;
  oppositeColorValid: number;
  rangeSane: number;
  mitigatedMatch: number;
  breakerMatch: number;
  duplicates: number;
  breakerMarkedValid: number;       // valid=true 但 isMitigated=true（语义矛盾）
  hasFvgGeometricMatch: number;
  staleMitigatedListed: number;
  replayMismatches: Array<{ time: string; type: string; engineMitigated: boolean; replayMitigated: boolean; engineBreaker: boolean; replayBreaker: boolean }>;
}

function auditOrderBlocks(candles: Candle[], obs: SmcReport["orderBlocks"], fvg: SmcReport["fvg"]): ObAudit {
  const n = candles.length;
  const lf = SMC_CONFIG.obLookForward;
  let oppOk = 0;
  let rangeSane = 0;
  let mitMatch = 0;
  let brkMatch = 0;
  let breakerValid = 0;
  let fvgMatch = 0;
  let stale = 0;
  const seen = new Set<string>();
  let dups = 0;
  const mismatches: ObAudit["replayMismatches"] = [];

  for (const ob of obs) {
    const key = `${ob.type}|${ob.time}|${ob.proximal}`;
    if (seen.has(key)) dups++;
    seen.add(key);

    const c = candles[ob.index];
    if (c) {
      if (ob.type === "bullish" ? c.close < c.open : c.close > c.open) oppOk++;
    }
    if (ob.type === "bullish" ? ob.proximal > ob.distal : ob.distal > ob.proximal) rangeSane++;

    // 独立重放缓解/破坏
    let replayMitigated = false;
    let replayBreaker = false;
    for (let k = ob.index + 1; k < n; k++) {
      if (ob.type === "bullish") {
        if (candles[k].low <= ob.proximal) {
          replayMitigated = true;
          if (candles[k].close < ob.distal) replayBreaker = true;
          break;
        }
      } else {
        if (candles[k].high >= ob.proximal) {
          replayMitigated = true;
          if (candles[k].close > ob.distal) replayBreaker = true;
          break;
        }
      }
    }
    if (replayMitigated === ob.isMitigated) mitMatch++;
    if (replayBreaker === ob.isBreaker) brkMatch++;
    if (ob.isMitigated && ob.valid) breakerValid++;
    if (ob.isMitigated && !ob.isBreaker && ob.valid) stale++;

    if ((replayMitigated !== ob.isMitigated) || (replayBreaker !== ob.isBreaker)) {
      mismatches.push({
        time: iso(ob.time), type: ob.type,
        engineMitigated: ob.isMitigated, replayMitigated,
        engineBreaker: ob.isBreaker, replayBreaker,
      });
    }

    // 引擎 hasFvg 依赖 fvg 数组；独立检查该 OB 附近（index+1 .. index+1+lf）是否有几何 FVG
    const geo = fvg.some((g) => g.index > ob.index && g.index <= ob.index + lf + 2);
    if (geo === ob.hasFvg) fvgMatch++;
  }

  return {
    total: obs.length,
    oppositeColorValid: oppOk,
    rangeSane,
    mitigatedMatch: mitMatch,
    breakerMatch: brkMatch,
    duplicates: dups,
    breakerMarkedValid: breakerValid,
    hasFvgGeometricMatch: fvgMatch,
    staleMitigatedListed: stale,
    replayMismatches: mismatches,
  };
}

// ── 流动性独立审计 ────────────────────────────────────────────────────────────

interface LiquidityAudit {
  pools: number;
  engineSwept: number;
  sweptByCloseOnly: number;       // 引擎判为 swept，但实际只是收盘突破（非插针扫荡）
  trueWickSweepsEngineMissed: number; // 实际插针收回，但引擎未标 swept
  nearestBslCorrect: boolean;
  nearestSslCorrect: boolean;
  eqhOrEqlEmitted: number;
  engineNearestBSL: number | null;
  engineNearestSSL: number | null;
}

function auditLiquidity(candles: Candle[], report: SmcReport, tf: string): LiquidityAudit {
  const n = candles.length;
  const pools = report.liquidity.pools;
  const current = candles[n - 1].close;
  let swept = 0;
  let closeOnly = 0;
  let missedWick = 0;

  for (const p of pools) {
    const isBsl = p.type === "BSL" || p.type === "EQH";
    // 引擎定义：收盘价越过价位
    let engineSweepIdx: number | null = null;
    for (let k = p.index + 1; k < n; k++) {
      if (isBsl ? candles[k].close > p.price : candles[k].close < p.price) { engineSweepIdx = k; break; }
    }
    // ICT 真实扫荡：影线刺穿后当根收盘收回价位内侧
    let wickSweepIdx: number | null = null;
    for (let k = p.index + 1; k < n; k++) {
      if (isBsl) {
        if (candles[k].high > p.price && candles[k].close < p.price) { wickSweepIdx = k; break; }
      } else {
        if (candles[k].low < p.price && candles[k].close > p.price) { wickSweepIdx = k; break; }
      }
    }
    if (p.wasSwept) {
      swept++;
      // 引擎标 swept 但并未发生"插针收回"，而是直接收盘突破 → 属于收盘突破而非扫荡
      if (wickSweepIdx === null) closeOnly++;
    } else if (wickSweepIdx !== null) {
      missedWick++;
    }
  }

  const active = pools.filter((p) => !p.wasSwept);
  const bslActive = active.filter((p) => (p.type === "BSL" || p.type === "EQH") && p.price > current).sort((a, b) => a.price - b.price);
  const sslActive = active.filter((p) => (p.type === "SSL" || p.type === "EQL") && p.price < current).sort((a, b) => b.price - a.price);

  return {
    pools: pools.length,
    engineSwept: swept,
    sweptByCloseOnly: closeOnly,
    trueWickSweepsEngineMissed: missedWick,
    nearestBslCorrect: (bslActive[0]?.price ?? null) === (report.liquidity.nearestBSL?.price ?? null),
    nearestSslCorrect: (sslActive[0]?.price ?? null) === (report.liquidity.nearestSSL?.price ?? null),
    eqhOrEqlEmitted: pools.filter((p) => p.type === "EQH" || p.type === "EQL").length,
    engineNearestBSL: report.liquidity.nearestBSL?.price ?? null,
    engineNearestSSL: report.liquidity.nearestSSL?.price ?? null,
  };
}

// ── SMT 独立审计 ──────────────────────────────────────────────────────────────

interface SmtAudit {
  detected: boolean;
  type: string | null;
  reportedTime: string | null;
  timeAligned: boolean;
  primarySeriesLength: number;
  correlatedSeriesLength: number;
  verifiedByTimestampAlignment: boolean | null;
  note: string;
}

function findSwingHighAt(candles: Candle[], idx: number, lookback = 5): boolean {
  const c = candles[idx];
  if (!c) return false;
  for (let j = idx - lookback; j <= idx + lookback; j++) {
    if (j === idx || j < 0 || j >= candles.length) continue;
    if (candles[j].high >= c.high) return false;
  }
  return true;
}

function findSwingLowAt(candles: Candle[], idx: number, lookback = 5): boolean {
  const c = candles[idx];
  if (!c) return false;
  for (let j = idx - lookback; j <= idx + lookback; j++) {
    if (j === idx || j < 0 || j >= candles.length) continue;
    if (candles[j].low <= c.low) return false;
  }
  return true;
}

function prevSwingHigh(candles: Candle[], beforeIdx: number, lookback = 5): number | null {
  for (let i = beforeIdx - 1; i >= lookback; i--) {
    if (findSwingHighAt(candles, i, lookback)) return i;
  }
  return null;
}

function prevSwingLow(candles: Candle[], beforeIdx: number, lookback = 5): number | null {
  for (let i = beforeIdx - 1; i >= lookback; i--) {
    if (findSwingLowAt(candles, i, lookback)) return i;
  }
  return null;
}

function auditSmt(primary: Candle[], correlated: Candle[], report: SmcReport): SmtAudit {
  const lenEq = primary.length === correlated.length;
  const aligned = lenEq && primary.every((c, i) => c.time === correlated[i].time);
  const base: SmtAudit = {
    detected: report.smt.detected,
    type: report.smt.type,
    reportedTime: report.smt.time ? iso(report.smt.time) : null,
    timeAligned: aligned,
    primarySeriesLength: primary.length,
    correlatedSeriesLength: correlated.length,
    verifiedByTimestampAlignment: null,
    note: "",
  };
  if (!report.smt.detected || !report.smt.time) {
    base.note = "未检测到 SMT";
    return base;
  }

  // 按时间戳定位（真正确认时，两个品种同周期时间戳一一对应）
  const pIdx = primary.findIndex((c) => c.time === report.smt.time);
  if (pIdx < 0) {
    base.verifiedByTimestampAlignment = false;
    base.note = "报告时间戳不在主品种 K 线序列中";
    return base;
  }

  const lookback = 5;
  const isBear = report.smt.type === "bearish_smt";
  if (isBear) {
    const isHigh = findSwingHighAt(primary, pIdx, lookback);
    const prev = prevSwingHigh(primary, pIdx, lookback);
    const primHH = prev !== null && primary[pIdx].high > primary[prev].high;
    // 对齐时段内关联品种是否同步创新高
    const corr = correlated[pIdx];
    const corrPrevIdx = prevSwingHigh(correlated, pIdx, lookback);
    const corrHH = corr && corrPrevIdx !== null && corr.high > correlated[corrPrevIdx].high;
    base.verifiedByTimestampAlignment = Boolean(isHigh && primHH && corr && !corrHH);
    base.note = `主品种创新高=${isHigh && primHH}，关联品种同步创新高=${Boolean(corrHH)}`;
  } else {
    const isLow = findSwingLowAt(primary, pIdx, lookback);
    const prev = prevSwingLow(primary, pIdx, lookback);
    const primLL = prev !== null && primary[pIdx].low < primary[prev].low;
    const corr = correlated[pIdx];
    const corrPrevIdx = prevSwingLow(correlated, pIdx, lookback);
    const corrLL = corr && corrPrevIdx !== null && corr.low < correlated[corrPrevIdx].low;
    base.verifiedByTimestampAlignment = Boolean(isLow && primLL && corr && !corrLL);
    base.note = `主品种创新低=${isLow && primLL}，关联品种同步创新低=${Boolean(corrLL)}`;
  }
  return base;
}

// ── 主流程 ────────────────────────────────────────────────────────────────────

interface PairAudit {
  symbol: string;
  timeframe: string;
  source: string;
  dataFrom: string;
  dataTo: string;
  candleCount: number;
  currentPrice: number;
  bias: string;
  trend: string;
  phase: string;
  fvg: FvgAudit;
  structure: StructureAudit;
  orderBlocks: ObAudit;
  liquidity: LiquidityAudit;
  smt: SmtAudit;
  dailyBias: { bias: string; strength: number; consecutiveDays: number };
}

async function main(): Promise<void> {
  const results: PairAudit[] = [];
  const dataCache = new Map<string, Candle[]>();

  for (const tf of timeframes) {
    for (const sym of symbols) {
      const key = `${sym}|${tf}`;
      if (!dataCache.has(key)) {
        const fetched = await fetchBinanceFuturesCandlesWithSource(sym, tf);
        dataCache.set(key, fetched.candles);
        console.log(`[data] ${sym} ${tf}: ${fetched.candles.length} 根，来源 ${fetched.source}`);
      }
    }
  }

  for (const tf of timeframes) {
    for (const sym of symbols) {
      const candles = dataCache.get(`${sym}|${tf}`)!;
      const corrSym = symbols.find((s) => s !== sym) ?? sym;
      const correlated = dataCache.get(`${corrSym}|${tf}`);

      const dailyFetched = await fetchBinanceFuturesCandlesWithSource(sym, "1d");
      const report = buildReport(candles, sym, "crypto", tf, {
        dailyCandles: dailyFetched.candles.slice(-SMC_CONFIG.maxDailyCandles),
        correlatedCandles: correlated,
        primarySymbol: sym,
        correlatedSymbol: corrSym,
      });

      const fvg = analyzeFVG(candles, "crypto");
      const structure = analyzeStructure(candles, tf);
      const obs = analyzeOrderBlocks(candles, fvg);

      const audit: PairAudit = {
        symbol: sym,
        timeframe: tf,
        source: dailyFetched.source, // 数据源标记（fapi / archive）
        dataFrom: iso(candles[0].time),
        dataTo: iso(candles[candles.length - 1].time),
        candleCount: candles.length,
        currentPrice: report.currentPrice,
        bias: report.structure.bias,
        trend: report.structure.trend,
        phase: report.structure.phase,
        fvg: auditFvg(candles, report.fvg),
        structure: auditStructure(candles, tf, report.structure),
        orderBlocks: auditOrderBlocks(candles, obs, fvg),
        liquidity: auditLiquidity(candles, report, tf),
        smt: auditSmt(candles, correlated ?? candles, report),
        dailyBias: {
          bias: report.dailyBias.bias,
          strength: report.dailyBias.strength,
          consecutiveDays: report.dailyBias.consecutiveDays,
        },
      };
      results.push(audit);

      console.log(`\n===== ${sym} ${tf} =====`);
      console.log(`数据: ${audit.candleCount} 根 ${audit.dataFrom} → ${audit.dataTo} | 现价 ${audit.currentPrice} | ${audit.bias}/${audit.trend}/${audit.phase}`);
      console.log(`FVG: 窗口内几何缺口 ${audit.fvg.geometricGapsInWindow}，引擎检出 ${audit.fvg.engineDetectedInWindow}，命中 ${audit.fvg.matchedGeometric}（精确率 ${audit.fvg.precisionPct}%，几何召回 ${audit.fvg.recallVsGeometricPct}%，位移过滤后召回 ${audit.fvg.recallVsDisplacementPct}%）`);
      console.log(`结构: 突破 ${audit.structure.breaks}（BOS ${audit.structure.bos}/CHoCH ${audit.structure.choch}），未来函数 ${audit.structure.lookaheadTimestamps}，收盘越界 ${audit.structure.closeBeyondPriorSwing}（${audit.structure.closeBeyondRatePct}%），标签一致 ${audit.structure.labelConsistentWithTrend}/${audit.structure.breaks}（${audit.structure.labelConsistencyPct}%）`);
      console.log(`OB: ${audit.orderBlocks.total} 个，方向正确 ${audit.orderBlocks.oppositeColorValid}，区间合理 ${audit.orderBlocks.rangeSane}，缓解判定一致 ${audit.orderBlocks.mitigatedMatch}，破坏判定一致 ${audit.orderBlocks.breakerMatch}，重复 ${audit.orderBlocks.duplicates}，破坏块仍标 valid ${audit.orderBlocks.breakerMarkedValid}`);
      console.log(`流动性: ${audit.liquidity.pools} 池，引擎 swept ${audit.liquidity.engineSwept}（其中纯收盘突破 ${audit.liquidity.sweptByCloseOnly}），遗漏插针扫荡 ${audit.liquidity.trueWickSweepsEngineMissed}，EQH/EQL ${audit.liquidity.eqhOrEqlEmitted}，nearestBSL ${audit.liquidity.nearestBslCorrect ? "✓" : "✗"}，nearestSSL ${audit.liquidity.nearestSslCorrect ? "✓" : "✗"}`);
      console.log(`SMT: ${audit.smt.detected ? audit.smt.type + " @ " + audit.smt.reportedTime : "无"} | 时间戳对齐 ${audit.smt.timeAligned} | 校验 ${audit.smt.verifiedByTimestampAlignment} | ${audit.smt.note}`);
      console.log(`日线偏好: ${audit.dailyBias.bias} (strength ${audit.dailyBias.strength}, ${audit.dailyBias.consecutiveDays} 天)`);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, "audit-latest.json");
  fs.writeFileSync(outFile, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), "utf8");
  console.log(`\n审计结果已写入 ${outFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
