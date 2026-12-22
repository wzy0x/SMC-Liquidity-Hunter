/**
 * 标注精简（显示层）：按「成交量 + 波动」显著性筛选
 *
 * 引擎 artifacts/api-server/src/lib/smc 的原始输出保持不变（审计/回测依赖它），
 * 这里只做“图上该画哪些”的筛选。原则不是“只留最近的”，而是保留价格反应大
 * （放量 / 大实体 / 大振幅）的结构与区域，忽略量能小、波动小的次要标注：
 *   - 逐根 K 线计算 BarMetrics：成交量相对前 20 根均量的倍数、实体 / 振幅相对
 *     当根 ATR 的倍数，以及综合“价格反应分”；
 *   - 结构突破：突破确认 K 线及紧邻前后 1/2 根内是否有显著量能 / 波动反应
 *     （慢速碎步突破的单根虽小，但突破前后脉冲仍显著）；
 *   - 摆动点：保留显著突破引用的结构锚点，以及极值 K 线 / 随后 2 根反应显著的
 *     高低点（按显著度取，不按时间远近截断）；
 *   - OB：形成后的脉冲 K 线（后 3 根内最强一根）必须显著，且区域高度按本地
 *     ATR 不为碎块；
 *   - FVG：产生缺口的位移 K 线必须显著，且缺口高度相对本地 ATR 不为碎缺口；
 *   - 流动性池：形成该局部极值的 K 线反应必须显著（含插针影线）。
 *
 * 阈值（SIGNIFICANCE_RULE）：综合反应分 ≥ 1.05，或实体 ≥ 1.4 ATR，或量 ≥ 1.8×
 * 且振幅 ≥ 1.2 ATR。过门槛后每类按显著度取最靠前的少量（突破 ≤6、摆动点 ≤8、
 * OB ≤3、FVG ≤3、流动性池 ≤4），不按时间远近截断。
 *
 * 密度：
 *   - focus（默认）：显著位模式，按上述显著性过滤
 *   - all：完全展示引擎原始输出
 */
import type {
  Candle,
  FairValueGap,
  LiquidityPool,
  OrderBlock,
  SmcReport,
  StructureBreak,
  StructurePoint,
} from "../../artifacts/api-server/src/lib/smc/types.js";
import { SMC_CONFIG } from "../../artifacts/api-server/src/lib/smc/config.js";

export type Density = "focus" | "all";

/** 单根 K 线的量能与波动指标（显著性口径） */
export interface BarMetrics {
  index: number;
  time: number;
  /** 当根成交量 / 前 20 根均量（不含当根） */
  volRatio: number;
  /** 当根实体 |close-open| / 当根 ATR */
  bodyAtr: number;
  /** 当根全振幅 (high-low) / 当根 ATR */
  rangeAtr: number;
  /** 当根 ATR（价格单位） */
  atr: number;
  /** 综合价格反应分 = max(实体, 0.65×振幅) × (0.55 + 0.45×量能系数) */
  score: number;
}

export interface KeySelection {
  density: Density;
  pivots: StructurePoint[];
  breaks: StructureBreak[];
  obs: OrderBlock[];
  fvgs: FairValueGap[];
  pools: LiquidityPool[];
  nearestBSL: LiquidityPool | null;
  nearestSSL: LiquidityPool | null;
  hidden: { pivots: number; breaks: number; obs: number; fvgs: number; pools: number };
  /** 末端 ATR（用于区域尺寸等参考） */
  atr: number;
  /** 每个保留标注对应的显著性指标，键见 metricKeys */
  metrics: Record<string, BarMetrics>;
}

/** 标注 → metrics 记录键（供界面显示“量 x倍 · 波 yATR”） */
export const metricKeys = {
  pivot: (p: StructurePoint) => `pivot:${p.index}`,
  break: (b: StructureBreak) => `break:${b.type}:${b.time}`,
  ob: (o: OrderBlock) => `ob:${o.index}`,
  fvg: (g: FairValueGap) => `fvg:${g.index}`,
  pool: (p: LiquidityPool) => `pool:${p.type}:${p.index}`,
};

/** 成交量均量回看根数 */
const VOL_LOOKBACK = 20;
/** 显著价格反应门槛（综合分） */
const SIGNIFICANT_SCORE = 1.05;
/** 强实体门槛：量能一般但实体巨大也算价格反应大 */
const STRONG_BODY_ATR = 1.4;
/** 放量门槛与配合的振幅门槛 */
const SPIKE_VOL = 1.8;
const SPIKE_RANGE_ATR = 1.2;
/** 各类型最大显示数量：先过显著性门槛，再按显著度取前 N（不按时间远近） */
const PIVOT_KEEP_MAX = 8;
const BREAK_KEEP_MAX = 6;
const OB_KEEP_MAX = 3;
const FVG_KEEP_MAX = 3;
const POOL_KEEP_MAX = 4;
/** 区域高度在本地 ATR 下的最小倍数（忽略碎块） */
const OB_MIN_HEIGHT_ATR = 0.3;
const FVG_MIN_HEIGHT_ATR = 0.4;

/** 显著性规则（侧栏文案 / 说明共用） */
export const SIGNIFICANCE_RULE = {
  scoreMin: SIGNIFICANT_SCORE,
  strongBodyAtr: STRONG_BODY_ATR,
  spikeVol: SPIKE_VOL,
  spikeRangeAtr: SPIKE_RANGE_ATR,
  volLookback: VOL_LOOKBACK,
} as const;

/** 末端 ATR（与引擎口径一致的 TR 均值） */
export function atrAt(candles: Candle[], period = SMC_CONFIG.atrPeriod): number {
  const n = candles.length;
  if (n < 2) return 0;
  const start = Math.max(1, n - period);
  let sum = 0;
  for (let i = start; i < n; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  return sum / (n - start);
}

/** 逐根 K 线计算量能 / 波动指标（ATR 用 Wilder 平滑，量能均值不含当根） */
export function calcBarMetrics(candles: Candle[]): BarMetrics[] {
  const n = candles.length;
  const period = SMC_CONFIG.atrPeriod;
  const out: BarMetrics[] = new Array(n);

  // Wilder ATR：先用前 period 根 TR 的均值初始化，之后递推
  const tr: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const atr: number[] = new Array(n).fill(0);
  let trSum = 0;
  for (let i = 1; i < n; i++) {
    if (i <= period) {
      trSum += tr[i];
      atr[i] = trSum / i;
    } else {
      atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
    }
  }
  // 第 0 根没有 TR，用第 1 根 ATR 兜底
  if (n > 1 && atr[0] === 0) atr[0] = atr[1];

  let volSum = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const count = Math.min(i, VOL_LOOKBACK);
    const avgVol = count > 0 ? volSum / count : 0;
    const volRatio = avgVol > 0 ? c.volume / avgVol : 1;
    const a = atr[i] || 1;
    const bodyAtr = Math.abs(c.close - c.open) / a;
    const rangeAtr = (c.high - c.low) / a;
    const volFactor = Math.min(2, Math.max(0.35, volRatio / 1.5));
    const priceReaction = Math.max(bodyAtr, rangeAtr * 0.65);
    const score = priceReaction * (0.55 + 0.45 * volFactor);
    out[i] = { index: i, time: c.time, volRatio, bodyAtr, rangeAtr, atr: atr[i], score };

    volSum += c.volume;
    if (i >= VOL_LOOKBACK) volSum -= candles[i - VOL_LOOKBACK].volume;
  }
  return out;
}

/** 一根 K 线的价格反应是否显著（放量 / 大实体 / 大振幅 / 综合分达标） */
export function isSignificantBar(m: BarMetrics | undefined): boolean {
  if (!m) return false;
  return (
    m.score >= SIGNIFICANT_SCORE ||
    m.bodyAtr >= STRONG_BODY_ATR ||
    (m.volRatio >= SPIKE_VOL && m.rangeAtr >= SPIKE_RANGE_ATR)
  );
}

function metricsAt(metrics: BarMetrics[], index: number): BarMetrics | undefined {
  if (index < 0 || index >= metrics.length) return undefined;
  return metrics[index];
}

/** [from, to] 区间内综合反应最强的一根（用于 OB 的后续脉冲） */
function peakIn(metrics: BarMetrics[], from: number, to: number): BarMetrics | undefined {
  let best: BarMetrics | undefined;
  const end = Math.min(metrics.length - 1, to);
  for (let i = Math.max(0, from); i <= end; i++) {
    const m = metrics[i];
    if (!best || m.score > best.score) best = m;
  }
  return best;
}

/** 显著突破引用的结构锚点摆动点（被突破价位的摆动点） */
function breakAnchorIndex(b: StructureBreak, pivots: StructurePoint[]): number {
  for (let i = pivots.length - 1; i >= 0; i--) {
    const p = pivots[i];
    if (p.index < b.index && Math.abs(p.price - b.price) <= 1e-6) return p.index;
  }
  return -1;
}

function fillMetrics(
  metrics: Record<string, BarMetrics>,
  key: string,
  m: BarMetrics | undefined,
): void {
  if (m) metrics[key] = m;
}

export function selectKeyAnnotations(report: SmcReport, candles: Candle[], density: Density): KeySelection {
  const last = candles[candles.length - 1];
  const price = last?.close ?? report.currentPrice;
  const atr = atrAt(candles);
  const barMetrics = calcBarMetrics(candles);
  const metrics: Record<string, BarMetrics> = {};

  const allActiveObs = report.orderBlocks.filter((o) => o.valid && !o.isMitigated);
  const allActiveFvgs = report.fvg.filter((g) => g.fillFraction < 0.5);
  const allActivePools = report.liquidity.pools.filter((p) => !p.wasSwept);

  if (density === "all" || !Number.isFinite(price) || atr <= 0) {
    const above = allActivePools.filter((p) => p.price > price).sort((a, b) => a.price - b.price);
    const below = allActivePools.filter((p) => p.price < price).sort((a, b) => b.price - a.price);
    for (const p of report.structure.pivots) fillMetrics(metrics, metricKeys.pivot(p), barMetrics[p.index]);
    for (const b of report.structure.breaks) fillMetrics(metrics, metricKeys.break(b), barMetrics[b.index]);
    for (const o of allActiveObs) {
      fillMetrics(metrics, metricKeys.ob(o), peakIn(barMetrics, o.index + 1, o.index + SMC_CONFIG.obLookForward));
    }
    for (const g of allActiveFvgs) fillMetrics(metrics, metricKeys.fvg(g), barMetrics[g.index]);
    for (const p of allActivePools) fillMetrics(metrics, metricKeys.pool(p), barMetrics[p.index]);
    return {
      density: "all",
      pivots: report.structure.pivots,
      breaks: report.structure.breaks,
      obs: allActiveObs,
      fvgs: allActiveFvgs,
      pools: allActivePools,
      nearestBSL: above[0] ?? report.liquidity.nearestBSL ?? null,
      nearestSSL: below[0] ?? report.liquidity.nearestSSL ?? null,
      hidden: { pivots: 0, breaks: 0, obs: 0, fvgs: 0, pools: 0 },
      atr,
      metrics,
    };
  }

  // ── 结构突破：看突破确认 K 线及紧邻的前后 1/2 根内是否有显著量能 / 波动反应 ──
  // （慢速阴跌/碎步突破的单根 K 线很小，但突破前后的位移脉冲仍然显著）
  const breakPeak = (b: StructureBreak) => peakIn(barMetrics, b.index - 1, b.index + 2);
  const breaks = report.structure.breaks
    .filter((b) => isSignificantBar(breakPeak(b)))
    .sort((a, b) => (breakPeak(b)?.score ?? 0) - (breakPeak(a)?.score ?? 0))
    .slice(0, BREAK_KEEP_MAX)
    .sort((a, b) => a.index - b.index);
  for (const b of breaks) fillMetrics(metrics, metricKeys.break(b), breakPeak(b));

  // ── 订单块：形成后的脉冲必须显著；区域高度按本地 ATR 排除碎块 ──
  const obScored = allActiveObs
    .map((o) => {
      const localAtr = metricsAt(barMetrics, o.index)?.atr ?? atr;
      const impulse = peakIn(barMetrics, o.index + 1, o.index + SMC_CONFIG.obLookForward);
      const lo = Math.min(o.proximal, o.distal);
      const hi = Math.max(o.proximal, o.distal);
      const heightOk = hi - lo >= OB_MIN_HEIGHT_ATR * localAtr;
      return { o, m: impulse, keep: heightOk && isSignificantBar(impulse) };
    })
    .filter((x) => x.keep)
    .sort((a, b) => (b.m?.score ?? 0) - (a.m?.score ?? 0))
    .slice(0, OB_KEEP_MAX);
  const obs = obScored.map((x) => x.o);
  for (const x of obScored) fillMetrics(metrics, metricKeys.ob(x.o), x.m);

  // ── FVG：产生缺口的位移 K 线必须显著；缺口高度按本地 ATR 排除碎缺口 ──
  const fvgScored = allActiveFvgs
    .map((g) => {
      const m = metricsAt(barMetrics, g.index);
      const localAtr = m?.atr ?? atr;
      return { g, m, keep: !!m && g.top - g.bottom >= FVG_MIN_HEIGHT_ATR * localAtr && isSignificantBar(m) };
    })
    .filter((x) => x.keep)
    .sort((a, b) => (b.m?.score ?? 0) - (a.m?.score ?? 0))
    .slice(0, FVG_KEEP_MAX);
  const fvgs = fvgScored.map((x) => x.g);
  for (const x of fvgScored) fillMetrics(metrics, metricKeys.fvg(x.g), x.m);

  // ── 流动性池：形成该局部极值的 K 线反应必须显著（保留远处的大级别池） ──
  const poolScored = allActivePools
    .map((p) => {
      const m = metricsAt(barMetrics, p.index);
      return { p, m, keep: isSignificantBar(m) };
    })
    .filter((x) => x.keep)
    .sort((a, b) => (b.m?.score ?? 0) - (a.m?.score ?? 0))
    .slice(0, POOL_KEEP_MAX);
  const pools = poolScored.map((x) => x.p);
  for (const x of poolScored) fillMetrics(metrics, metricKeys.pool(x.p), x.m);

  // ── 摆动点：显著突破锚点必留，其余只留自身反应显著的高低点（按显著度取，不按远近） ──
  const allPivots = report.structure.pivots;
  const anchorIdx = new Set<number>();
  for (const b of breaks) {
    const idx = breakAnchorIndex(b, allPivots);
    if (idx >= 0) anchorIdx.add(idx);
  }
  const picked = new Map<number, StructurePoint>();
  for (const p of allPivots) {
    if (anchorIdx.has(p.index)) {
      picked.set(p.index, p);
      fillMetrics(metrics, metricKeys.pivot(p), peakIn(barMetrics, p.index, p.index + 2));
    }
  }
  const pivotPeak = (p: StructurePoint) => peakIn(barMetrics, p.index, p.index + 2);
  const scoredPivots = allPivots
    .filter((p) => !anchorIdx.has(p.index) && isSignificantBar(pivotPeak(p)))
    .sort((a, b) => (pivotPeak(b)?.score ?? 0) - (pivotPeak(a)?.score ?? 0))
    .slice(0, Math.max(0, PIVOT_KEEP_MAX - picked.size));
  for (const p of scoredPivots) {
    picked.set(p.index, p);
    fillMetrics(metrics, metricKeys.pivot(p), pivotPeak(p));
  }
  // 价位已被保留的流动性池线覆盖（相差 ≤ 0.02%）的摆动点不再重复标注
  const coveredByPool = (p: StructurePoint) =>
    pools.some((pool) => Math.abs(pool.price - p.price) <= Math.max(1e-6, p.price * 0.0002));
  const pivots = [...picked.values()]
    .sort((a, b) => a.index - b.index)
    .filter((p) => !coveredByPool(p));

  const above = pools.filter((p) => p.price > price).sort((a, b) => a.price - b.price);
  const below = pools.filter((p) => p.price < price).sort((a, b) => b.price - a.price);

  return {
    density: "focus",
    pivots,
    breaks,
    obs,
    fvgs,
    pools,
    nearestBSL: above[0] ?? null,
    nearestSSL: below[0] ?? null,
    hidden: {
      pivots: Math.max(0, report.structure.pivots.length - pivots.length),
      breaks: Math.max(0, report.structure.breaks.length - breaks.length),
      obs: Math.max(0, allActiveObs.length - obs.length),
      fvgs: Math.max(0, allActiveFvgs.length - fvgs.length),
      pools: Math.max(0, allActivePools.length - pools.length),
    },
    atr,
    metrics,
  };
}
