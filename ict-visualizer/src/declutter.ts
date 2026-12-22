/**
 * 标注精简（显示层）
 *
 * 引擎 artifacts/api-server/src/lib/smc 的原始输出保持不变（审计/回测依赖它），
 * 这里只做“图上该画哪些”的筛选：
 *   - 离当前价太远的 PD Array（几周前的 OB/FVG、几十个 ATR 之外的流动性池）虽然
 *     技术上仍未缓解/未扫荡，但已经不影响当下交易，默认折叠；
 *   - 同一段趋势里连续的同向 BOS 只保留最后一根，摆动点只保留结构锚点 + 最近高低点。
 *
 * 密度：
 *   - focus（默认）：按“相关性 + 显著性”只留关键位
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

export type Density = "focus" | "all";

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
  /** 末端 ATR（用于跟进距离 / 区域尺寸） */
  atr: number;
  /** 相关性半径：离当前价超过该距离的 PD Array 视为远期 */
  radius: number;
}

const PIVOT_KEEP_MAX = 6;
const BREAK_KEEP_MAX = 5;
const OB_KEEP_MAX = 3;
const FVG_KEEP_MAX = 4;
const POOL_KEEP_PER_SIDE = 2;

/** 末端 ATR（与引擎口径一致的 TR 均值） */
export function atrAt(candles: Candle[], period = 14): number {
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

/** 价格到区间 [lo, hi] 的距离（在区间内为 0） */
function zoneGap(lo: number, hi: number, price: number): number {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  if (price < a) return a - price;
  if (price > b) return price - b;
  return 0;
}

/**
 * 同一段走势里连续的同向同类型突破只保留最后一次：
 * 例如下跌段里连出 6 个看跌 BOS，中间 5 个只是同一波段的重复确认。
 */
function selectBreaks(breaks: StructureBreak[]): StructureBreak[] {
  const runs: StructureBreak[] = [];
  for (const b of breaks) {
    const prev = runs[runs.length - 1];
    if (prev && prev.type === b.type && prev.direction === b.direction) {
      runs[runs.length - 1] = b;
    } else {
      runs.push(b);
    }
  }
  return runs.slice(-BREAK_KEEP_MAX);
}

/**
 * 摆动点：保留被关键突破引用的结构锚点 + 最近 2 个高点 / 2 个低点。
 * 若某个摆动点价位已被保留的流动性池线覆盖（相差 ≤ 0.02%），则不再重复标注。
 */
function selectPivots(pivots: StructurePoint[], breaks: StructureBreak[], pools: LiquidityPool[]): StructurePoint[] {
  const isHigh = (p: StructurePoint) => p.type === "HH" || p.type === "LH";
  const picked = new Map<number, StructurePoint>();
  for (const b of breaks) {
    for (const p of pivots) {
      if (p.index <= b.index && Math.abs(p.price - b.price) <= 1e-6) {
        picked.set(p.index, p);
        break;
      }
    }
  }
  for (const side of [true, false]) {
    const list = pivots.filter((p) => isHigh(p) === side);
    for (const p of list.slice(-2)) picked.set(p.index, p);
  }
  const coveredByPool = (p: StructurePoint) =>
    pools.some((pool) => Math.abs(pool.price - p.price) <= Math.max(1e-6, p.price * 0.0002));
  const kept = [...picked.values()]
    .sort((a, b) => a.index - b.index)
    .filter((p) => !coveredByPool(p));
  return kept.slice(-PIVOT_KEEP_MAX);
}

export function selectKeyAnnotations(report: SmcReport, candles: Candle[], density: Density): KeySelection {
  const last = candles[candles.length - 1];
  const price = last?.close ?? report.currentPrice;
  const atr = atrAt(candles, 14);

  const allActiveObs = report.orderBlocks.filter((o) => o.valid && !o.isMitigated);
  const allActiveFvgs = report.fvg.filter((g) => g.fillFraction < 0.5);
  const allActivePools = report.liquidity.pools.filter((p) => !p.wasSwept);

  if (density === "all" || !Number.isFinite(price) || atr <= 0) {
    const above = allActivePools.filter((p) => p.price > price).sort((a, b) => a.price - b.price);
    const below = allActivePools.filter((p) => p.price < price).sort((a, b) => b.price - a.price);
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
      radius: Infinity,
    };
  }

  // 相关性半径：取 6 ATR 与现价 2% 的较大者，短周期不会过窄、长周期不会过宽
  const radius = Math.max(6 * atr, price * 0.02);

  // ── 结构：突破先折叠连续同向段 ──
  const breaks = selectBreaks(report.structure.breaks);

  // ── 订单块：只在现价附近、有效未缓解、非碎块、有基本置信度 ──
  const obs = allActiveObs
    .filter((o) => {
      const lo = Math.min(o.proximal, o.distal);
      const hi = Math.max(o.proximal, o.distal);
      return zoneGap(lo, hi, price) <= radius && hi - lo >= 0.25 * atr && o.confidence >= 0.6;
    })
    .sort((a, b) => {
      const da = zoneGap(Math.min(a.proximal, a.distal), Math.max(a.proximal, a.distal), price);
      const db = zoneGap(Math.min(b.proximal, b.distal), Math.max(b.proximal, b.distal), price);
      return da - db || b.confidence - a.confidence;
    })
    .slice(0, OB_KEEP_MAX);

  // ── FVG：现价附近、未回补 ≥ 50%、高度 ≥ 0.4 ATR 才算有意义的失衡区 ──
  const fvgs = allActiveFvgs
    .filter((g) => g.top - g.bottom >= 0.4 * atr && zoneGap(g.bottom, g.top, price) <= radius)
    .sort((a, b) => {
      const da = zoneGap(a.bottom, a.top, price);
      const db = zoneGap(b.bottom, b.top, price);
      return da - db || a.fillFraction - b.fillFraction;
    })
    .slice(0, FVG_KEEP_MAX);

  // ── 流动性池：上下各取最近的 2 个，远期池折叠 ──
  const poolsWithin = allActivePools.filter((p) => Math.abs(p.price - price) <= radius);
  const above = poolsWithin.filter((p) => p.price > price).sort((a, b) => a.price - b.price).slice(0, POOL_KEEP_PER_SIDE);
  const below = poolsWithin.filter((p) => p.price < price).sort((a, b) => b.price - a.price).slice(0, POOL_KEEP_PER_SIDE);
  const pools = [...below.slice().reverse(), ...above];

  // ── 结构锚点摆动（剔除已被流动性池线覆盖的价位） ──
  const pivots = selectPivots(report.structure.pivots, breaks, pools);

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
    radius,
  };
}
