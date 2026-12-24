import type { Candle } from "./types.js";
import { SMC_CONFIG } from "./config.js";

/**
 * 缠论思路的结构标注：K 线包含处理 → 顶/底分型 → 笔。
 *
 * 与「单根 K 线 ±lookback 极值」不同，笔的端点是一整小波的极值，
 * 因此「放量波段高低点」标的是这一小波的顶/底，而不是某一根放量 K 线的影线。
 */

export interface MergedBar {
  /** 合并后 K 线覆盖的原始 K 线区间 [startIndex, endIndex] */
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
  /** 极值所在原始 K 线的时间戳（便于定位到真实高低点） */
  highTime: number;
  lowTime: number;
  highIndex: number;
  lowIndex: number;
  open: number;
  close: number;
  volume: number;
}

export interface Fractal {
  /** 对应合并 K 线索引 */
  index: number;
  kind: "top" | "bottom";
  price: number;
  time: number;
  originalIndex: number;
  /** 右侧确认 K 线的原始索引（分型在该 K 线收盘后才成立，无未来函数） */
  confirmedAt: number;
}

export interface ChanStroke {
  direction: "up" | "down";
  start: Fractal;
  end: Fractal;
  /** 波段在 ATR 下的幅度 */
  waveAtr: number;
  /** 波段长度（原始 K 线根数） */
  bars: number;
  /** 终点分型被确认的原始 K 线索引 */
  confirmedAt: number;
}

export interface ChanSwingLevel {
  index: number;
  time: number;
  /** 一小波的高 / 低点（笔端点，而非单根放量 K 线） */
  price: number;
  kind: "high" | "low";
  /** 波段起止时间（供图表定位整小波） */
  startTime: number;
  endTime: number;
  /** 波段端点附近的成交量突增倍数（相对前 20 根均量） */
  volRatio: number;
  /** 波段幅度 / ATR */
  waveAtr: number;
  swept: boolean;
  /** 笔端点是否已确认 */
  confirmed: boolean;
  score: number;
}

export interface ChanOptions {
  /** 笔两端分型之间至少间隔的合并 K 线数（含两端，默认 5） */
  minStrokeMergedBars?: number;
  /** 笔的最小幅度（ATR 倍数，默认 0.8） */
  minStrokeAtr?: number;
  /** 端点附近成交量突增的最低倍数，默认 1.8× 前 20 根均量 */
  minVolRatio?: number;
  /** 最多返回的波段高低点数量（按显著度，不按时间远近） */
  maxLevels?: number;
}

function calcATR(candles: Candle[], period: number): number[] {
  const atr = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    atr[i] = i < period ? tr : (atr[i - 1] * (period - 1) + tr) / period;
  }
  if (candles.length > 1 && atr[0] === 0) atr[0] = atr[1];
  return atr;
}

/** 1. K 线包含处理（向上取高高/高低，向下取低高/低低） */
export function mergeCandles(candles: Candle[]): MergedBar[] {
  const out: MergedBar[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const cur: MergedBar = {
      startIndex: i,
      endIndex: i,
      high: c.high,
      low: c.low,
      highTime: c.time,
      lowTime: c.time,
      highIndex: i,
      lowIndex: i,
      open: c.open,
      close: c.close,
      volume: c.volume,
    };
    const prev = out[out.length - 1];
    if (!prev) {
      out.push(cur);
      continue;
    }
    const contains = (c.high >= prev.high && c.low <= prev.low) || (c.high <= prev.high && c.low >= prev.low);
    if (!contains) {
      out.push(cur);
      continue;
    }
    const prevPrev = out[out.length - 2];
    const up = !prevPrev ? c.close >= prev.close : prev.high > prevPrev.high;
    if (up) {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.max(prev.low, c.low);
      prev.close = Math.max(prev.close, c.close);
      if (c.high >= prev.high) { prev.highTime = c.time; prev.highIndex = i; }
    } else {
      prev.high = Math.min(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = Math.min(prev.close, c.close);
      if (c.low <= prev.low) { prev.lowTime = c.time; prev.lowIndex = i; }
    }
    prev.endIndex = i;
    prev.volume += c.volume;
  }
  return out;
}

/** 2. 顶 / 底分型（右侧合并 K 线出现时确认） */
export function findFractals(merged: MergedBar[]): Fractal[] {
  const out: Fractal[] = [];
  for (let i = 1; i < merged.length - 1; i++) {
    const a = merged[i - 1];
    const b = merged[i];
    const c = merged[i + 1];
    const confirmedAt = c.endIndex;
    if (b.high > a.high && b.high > c.high && b.low > a.low && b.low > c.low) {
      out.push({
        index: i, kind: "top", price: b.high, time: b.highTime,
        originalIndex: b.highIndex, confirmedAt,
      });
    } else if (b.low < a.low && b.low < c.low && b.high < a.high && b.high < c.high) {
      out.push({
        index: i, kind: "bottom", price: b.low, time: b.lowTime,
        originalIndex: b.lowIndex, confirmedAt,
      });
    }
  }
  return out;
}

/** 3. 笔：分型方向交替 + 最小间隔 + 最小幅度 */
export function buildStrokes(
  candles: Candle[],
  merged: MergedBar[],
  fractals: Fractal[],
  options: ChanOptions = {},
): ChanStroke[] {
  const minGap = options.minStrokeMergedBars ?? 5;
  const atr = calcATR(candles, SMC_CONFIG.atrPeriodPerTf["1h"] ?? 14);
  const minAtr = options.minStrokeAtr ?? 0.8;
  const strokes: ChanStroke[] = [];
  let last: Fractal | null = null;

  for (const f of fractals) {
    if (!last) { last = f; continue; }
    if (f.kind === last.kind) {
      // 同向分型取更极端者
      if ((f.kind === "top" && f.price > last.price) || (f.kind === "bottom" && f.price < last.price)) {
        last = f;
      }
      continue;
    }
    const gap = f.index - last.index;
    if (gap < minGap) continue;
    const ia = Math.min(last.originalIndex, f.originalIndex);
    const ib = Math.max(last.originalIndex, f.originalIndex);
    const aRef = atr[Math.min(ib, atr.length - 1)] || 1;
    const waveAtr = Math.abs(f.price - last.price) / aRef;
    if (waveAtr < minAtr) continue;
    strokes.push({
      direction: last.kind === "bottom" ? "up" : "down",
      start: last,
      end: f,
      waveAtr,
      bars: ib - ia,
      confirmedAt: f.confirmedAt,
    });
    last = f;
  }
  return strokes;
}

/** 端点附近的成交量突增（窗口 = 笔端点分型 ±2 根 + 右侧确认 K 线） */
function endpointVolRatio(candles: Candle[], center: number, confirmedAt: number): number {
  const from = Math.max(20, center - 2);
  const to = Math.min(candles.length - 1, Math.max(confirmedAt, center + 1));
  let best = 1;
  for (let i = from; i <= to; i++) {
    let sum = 0;
    for (let k = i - 20; k < i; k++) sum += candles[k].volume;
    const avg = sum / 20;
    if (avg > 0) best = Math.max(best, candles[i].volume / avg);
  }
  return best;
}

/**
 * 4. 缠论笔端点 + 放量 → 潜在流动性位置（一小波的高 / 低点）。
 * 只保留分型已被右侧 K 线确认的笔端点，避免未来函数。
 */
export function analyzeChanLiquidity(
  candles: Candle[],
  timeframe = "4h",
  options: ChanOptions = {},
): { strokes: ChanStroke[]; levels: ChanSwingLevel[] } {
  const minVolRatio = options.minVolRatio ?? 1.8;
  const maxLevels = options.maxLevels ?? 8;
  if (candles.length < 40) return { strokes: [], levels: [] };

  const merged = mergeCandles(candles);
  const fractals = findFractals(merged);
  const strokes = buildStrokes(candles, merged, fractals, options);

  const candidates: ChanSwingLevel[] = [];
  for (const s of strokes) {
    const f = s.end;
    // 未来 1 根都还没出现时，分型尚未确认
    const confirmed = f.confirmedAt < candles.length;
    if (!confirmed) continue;
    const volRatio = endpointVolRatio(candles, f.originalIndex, f.confirmedAt);
    if (volRatio < minVolRatio) continue;

    const kind = f.kind === "top" ? "high" : "low";
    let swept = false;
    for (let k = f.confirmedAt + 1; k < candles.length; k++) {
      if (kind === "high" ? candles[k].high > f.price : candles[k].low < f.price) {
        swept = true;
        break;
      }
    }
    const score = volRatio * (0.6 + 0.4 * Math.min(3, s.waveAtr)) * (swept ? 0.6 : 1);
    candidates.push({
      index: f.originalIndex,
      time: f.time,
      price: f.price,
      kind,
      startTime: candles[Math.min(s.start.originalIndex, s.end.originalIndex)].time,
      endTime: candles[Math.max(s.start.originalIndex, s.end.originalIndex)].time,
      volRatio,
      waveAtr: s.waveAtr,
      swept,
      confirmed,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked: ChanSwingLevel[] = [];
  for (const lv of candidates) {
    const dup = picked.some((p) =>
      p.kind === lv.kind && (Math.abs(p.index - lv.index) <= 4 || Math.abs(p.price - lv.price) / lv.price <= 0.003),
    );
    if (!dup) picked.push(lv);
    if (picked.length >= maxLevels) break;
  }
  return { strokes, levels: picked.sort((a, b) => a.index - b.index) };
}
