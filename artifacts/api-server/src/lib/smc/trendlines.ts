import type { Candle, StructurePoint, Trendline } from "./types.js";
import { SMC_CONFIG } from "./config.js";

function calcATR(candles: Candle[], period: number): number[] {
  const atr: number[] = new Array(candles.length).fill(0);
  let prevAtr = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    if (i < period) {
      prevAtr = i === 1 ? tr : (prevAtr * (i - 1) + tr) / i;
    } else {
      prevAtr = (prevAtr * (period - 1) + tr) / period;
    }
    atr[i] = prevAtr;
  }
  if (candles.length > 1 && atr[0] === 0) atr[0] = atr[1];
  return atr;
}

interface Candidate {
  line: Trendline;
  score: number;
}

/**
 * 斜向趋势线识别（只连接同侧摆动点，不做水平 EQH/EQL）：
 *   - 支撑线：连接两个依次抬高的摆动低点（上升趋势线，slope > 0）
 *   - 阻力线：连接两个依次降低的摆动高点（下降趋势线，slope < 0）
 *
 * 规则：
 *   1. 两个锚点之间，K 线影线不能有效穿越连线（容差 = max(0.12% × 价格, 0.2 × ATR)）；
 *   2. 锚点之后统计触碰次数：影线进入连线容差带即算一次触碰，至少 3 触（多触点）；
 *   3. 倾斜角按常见图表纵横比归一化（0.5 × 中位数 ATR/bar = 45°），要求 3° ≤ 角度 ≤ 45°：
 *      排除近似水平（交给 EQH/EQL）与过陡的快速下探 / 拉升（没有形成流动性积累）；
 *   4. 锚点之后若收盘价越过连线（超出容差）则视为破线，线段止于破线 K 线；
 *   5. 按触碰次数、时间跨度、是否靠近当前行情、是否破线综合打分，支撑 / 阻力各取最优一条。
 *
 * 只使用已确认的摆动点（structure.pivots），不存在未来函数。
 */
export function analyzeTrendlines(
  candles: Candle[],
  pivots: StructurePoint[],
  timeframe = "4h",
): Trendline[] {
  const n = candles.length;
  if (n < 12 || pivots.length < 4) return [];

  const atrPeriod = SMC_CONFIG.atrPeriodPerTf[timeframe] ?? SMC_CONFIG.atrPeriod;
  const atr = calcATR(candles, atrPeriod);
  const sortedAtr = [...atr.slice(Math.min(20, Math.floor(n / 4)))].sort((a, b) => a - b);
  // 中位数 ATR 比最后一根 ATR 稳定，不受末端缩量干扰
  const atrRef = (sortedAtr[Math.floor(sortedAtr.length / 2)] || atr[n - 1] || 1) * 0.5;

  const sorted = [...pivots].sort((a, b) => a.index - b.index);
  const lows = sorted.filter((p) => p.type === "HL" || p.type === "LL" || p.price <= candles[p.index].low);
  const highs = sorted.filter((p) => p.type === "HH" || p.type === "LH" || p.price >= candles[p.index].high);

  const tolAt = (k: number) => Math.max(candles[k].close * 0.0012, atr[k] * 0.2);
  const lineAt = (startIdx: number, startPrice: number, slope: number, k: number) =>
    startPrice + slope * (k - startIdx);

  function bestLine(
    anchors: StructurePoint[],
    kind: Trendline["kind"],
  ): Trendline | null {
    if (anchors.length < 2) return null;
    // 只取最近 12 个同侧摆动点参与配对，避免过于久远的连线干扰
    const pool = anchors.slice(-12);
    let best: Candidate | null = null;

    for (let a = 0; a < pool.length - 1; a++) {
      for (let b = a + 1; b < pool.length; b++) {
        const p0 = pool[a];
        const p1 = pool[b];
        const dx = p1.index - p0.index;
        if (dx < 4) continue;
        // 趋势线至少要有一定跨度，并延续到最近一段行情
        if (n - 1 - p0.index < 8) continue;

        const slope = (p1.price - p0.price) / dx;
        if (kind === "support" && slope <= 0) continue;
        if (kind === "resistance" && slope >= 0) continue;
        const absSlope = Math.abs(slope);
        // 以 1 ATR/bar = 45° 归一化角度：太陡（>45°）是快速下探，太平（<3°）交给 EQH/EQL
        const angleDeg = (Math.atan(absSlope / atrRef) * 180) / Math.PI;
        if (angleDeg < 3 || angleDeg > 45) continue;

        // 1) 两锚点之间影线不得有效穿越连线
        let valid = true;
        for (let k = p0.index + 1; k < p1.index; k++) {
          const lp = lineAt(p0.index, p0.price, slope, k);
          const tol = tolAt(k);
          if (kind === "support" && candles[k].low < lp - tol) { valid = false; break; }
          if (kind === "resistance" && candles[k].high > lp + tol) { valid = false; break; }
        }
        if (!valid) continue;

        // 2) 从第一锚点之后开始统计触碰；锚点本身算触碰，相邻 3 根内的连续触碰只计一次
        let touches = 2;
        let lastTouch = p1.index;
        let lastCounted = p1.index;
        let brokenIndex: number | null = null;

        for (let k = p0.index + 1; k < n; k++) {
          if (k === p0.index || k === p1.index) continue;
          const lp = lineAt(p0.index, p0.price, slope, k);
          const tol = tolAt(k);
          const c = candles[k];

          if (k > p1.index) {
            if (kind === "support" && c.close < lp - tol) { brokenIndex = k; break; }
            if (kind === "resistance" && c.close > lp + tol) { brokenIndex = k; break; }
          }

          const wick = kind === "support" ? c.low : c.high;
          if (Math.abs(wick - lp) <= tol) {
            const reacted = kind === "support" ? c.close > lp : c.close < lp;
            if (reacted && k - lastCounted >= 3) {
              touches++;
              lastCounted = k;
            }
            lastTouch = k;
          }
        }

        const endIndex = brokenIndex ?? n - 1;
        if (endIndex - p0.index < 8) continue;
        if (touches < 3) continue;

        const spanRatio = (endIndex - p0.index) / n;
        const broken = brokenIndex !== null;
        const recentBonus = endIndex >= n - 30 ? 1 : 0;
        const freshTouch = lastTouch >= n - 30 ? 0.8 : 0;
        const score = touches * 2.2 + spanRatio * 4 - (broken ? 2.5 : 0) + recentBonus + freshTouch;

        const confidence = Math.min(
          0.95,
          Math.max(0.05, 0.3 + touches * 0.12 + spanRatio * 0.25 - (broken ? 0.12 : 0)),
        );

        const line: Trendline = {
          kind,
          direction: slope > 0 ? "ascending" : "descending",
          startIndex: p0.index,
          startTime: p0.time,
          startPrice: p0.price,
          endIndex,
          endTime: candles[endIndex].time,
          endPrice: lineAt(p0.index, p0.price, slope, endIndex),
          slope,
          angleDeg,
          touches,
          broken,
          brokenIndex,
          confidence,
        };

        if (!best || score > best.score) best = { line, score };
      }
    }

    return best?.line ?? null;
  }

  const out: Trendline[] = [];
  const support = bestLine(lows, "support");
  if (support) out.push(support);
  const resistance = bestLine(highs, "resistance");
  if (resistance) out.push(resistance);

  return out.sort((a, b) => b.confidence - a.confidence);
}