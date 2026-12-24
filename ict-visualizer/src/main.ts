/**
 * ICT / SMC 识别可视化（KLineChart）
 *
 * 浏览器端直接调用仓库中的 SMC 引擎（artifacts/api-server/src/lib/smc/report.ts）
 * 对币安 USDT-M 永续 K 线做分析，并把每个 ICT 概念标注到 K 线图上：
 *   - 摆动点 HH / HL / LH / LL
 *   - BOS / CHoCH（收盘确认，无未来函数）
 *   - 订单块 Order Blocks
 *   - 公允价值缺口 FVG
 *   - 流动性池 BSL / SSL / EQH / EQL
 *   - SMT 背离
 */
import { init, registerOverlay } from "klinecharts";
import { buildReport } from "../../artifacts/api-server/src/lib/smc/report.js";
import type { Candle, SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";

// ── 颜色（红涨绿跌） ──────────────────────────────────────────────────────────
const C = {
  bg: "#0b1118",
  up: "#f6465d",
  down: "#0ecb81",
  text: "#d7e0ea",
  muted: "#7d8b9d",
  grid: "#16202c",
  bos: "#f0b90b",
  choch: "#c084fc",
  obBull: "#f6465d",
  obBear: "#0ecb81",
  fvgBull: "#f0b90b",
  fvgBear: "#60a5fa",
  liquidityBsl: "#f6465d",
  liquiditySsl: "#0ecb81",
  eq: "#facc15",
  smt: "#22d3ee",
  swingHigh: "#fb923c",
  swingLow: "#38bdf8",
  trendSupport: "#2dd4bf",
  trendResist: "#fb7185",
};

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

// ── 自定义 Overlay：区域矩形（OB / FVG） ─────────────────────────────────────
registerOverlay({
  name: "smcZone",
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, bounding, overlay }: any) => {
    const data = (overlay.extendData ?? {}) as {
      label?: string;
      color?: string;
      borderColor?: string;
      textColor?: string;
      extendRight?: boolean;
      dashed?: boolean;
    };
    if (!coordinates || coordinates.length < 2) return [];
    const c0 = coordinates[0];
    const c1 = coordinates[1];
    const x1 = c0.x;
    const x2 = data.extendRight ? bounding.width : c1.x;
    const y1 = c0.y;
    const y2 = c1.y;
    const figures: any[] = [
      {
        type: "rect",
        attrs: {
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          width: Math.max(2, Math.abs(x2 - x1)),
          height: Math.max(1, Math.abs(y2 - y1)),
        },
        styles: {
          style: "stroke_fill",
          color: data.color ?? "rgba(240,185,11,0.10)",
          borderColor: data.borderColor ?? "#f0b90b",
          borderSize: 1,
          borderStyle: data.dashed ? "dashed" : "solid",
          borderDashedValue: [3, 3],
        },
        ignoreEvent: true,
      },
    ];
    if (data.label) {
      figures.push({
        type: "text",
        attrs: {
          x: Math.min(x1, x2) + 4,
          y: Math.min(y1, y2) + 3,
          text: data.label,
          align: "left",
          baseline: "top",
        },
        styles: {
          style: "fill",
          color: data.textColor ?? data.borderColor ?? "#f0b90b",
          size: 10,
          family: FONT,
          weight: "bold",
          backgroundColor: "transparent",
        },
        ignoreEvent: true,
      });
    }
    return figures;
  },
});

// ── 自定义 Overlay：水平价位线（BOS/CHoCH 水平、流动性池） ────────────────────
registerOverlay({
  name: "smcLevel",
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, bounding, overlay }: any) => {
    const data = (overlay.extendData ?? {}) as {
      label?: string;
      color?: string;
      dashed?: boolean;
      extendRight?: boolean;
      labelAt?: "start" | "end";
      above?: boolean;
    };
    if (!coordinates || coordinates.length < 1) return [];
    const y = coordinates[0].y;
    const x1 = coordinates[0].x;
    const x2 = data.extendRight ? bounding.width : (coordinates[1]?.x ?? bounding.width);
    const color = data.color ?? C.bos;
    const figures: any[] = [
      {
        type: "line",
        attrs: {
          coordinates: [
            { x: x1, y },
            { x: Math.max(x2, x1 + 4), y },
          ],
        },
        styles: {
          style: data.dashed === false ? "solid" : "dashed",
          color,
          size: 1,
          dashedValue: [4, 3],
        },
        ignoreEvent: true,
      },
    ];
    if (data.label) {
      const atEnd = data.labelAt === "end";
      figures.push({
        type: "text",
        attrs: {
          x: atEnd ? Math.max(x2, x1 + 4) + 4 : x1 + 4,
          y: data.above === false ? y + 3 : y - 3,
          text: data.label,
          align: "left",
          baseline: data.above === false ? "top" : "bottom",
        },
        styles: {
          style: "fill",
          color,
          size: 10,
          family: FONT,
          weight: "bold",
          backgroundColor: "rgba(11,17,24,0.78)",
          paddingLeft: 3,
          paddingRight: 3,
          paddingTop: 1,
          paddingBottom: 1,
        },
        ignoreEvent: true,
      });
    }
    return figures;
  },
});

// ── 自定义 Overlay：文字标签（摆动点、SMT、突破标记） ─────────────────────────
registerOverlay({
  name: "smcTag",
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, overlay }: any) => {
    const data = (overlay.extendData ?? {}) as {
      text?: string;
      color?: string;
      above?: boolean;
      dy?: number;
      bg?: string;
      size?: number;
    };
    if (!coordinates || coordinates.length < 1 || !data.text) return [];
    const c = coordinates[0];
    const above = data.above !== false;
    const dy = data.dy ?? 6;
    return [
      {
        type: "text",
        attrs: {
          x: c.x,
          y: above ? c.y - dy : c.y + dy,
          text: data.text,
          align: "center",
          baseline: above ? "bottom" : "top",
        },
        styles: {
          style: "fill",
          color: data.color ?? C.text,
          size: data.size ?? 10,
          family: FONT,
          weight: "bold",
          backgroundColor: data.bg ?? "rgba(11,17,24,0.86)",
          paddingLeft: 3,
          paddingRight: 3,
          paddingTop: 1,
          paddingBottom: 1,
          borderRadius: 2,
        },
        ignoreEvent: true,
      },
    ];
  },
});

// ── 自定义 Overlay：斜向趋势线（两点连线 + 末端标签） ─────────────────────────
registerOverlay({
  name: "smcTrend",
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, overlay }: any) => {
    const data = (overlay.extendData ?? {}) as {
      label?: string;
      color?: string;
      dashed?: boolean;
      above?: boolean;
    };
    if (!coordinates || coordinates.length < 2) return [];
    const [p0, p1] = coordinates;
    const color = data.color ?? C.trendSupport;
    const figures: any[] = [
      {
        type: "line",
        attrs: {
          coordinates: [
            { x: p0.x, y: p0.y },
            { x: p1.x, y: p1.y },
          ],
        },
        styles: {
          style: data.dashed ? "dashed" : "solid",
          color,
          size: 1.5,
          dashedValue: [6, 4],
        },
        ignoreEvent: true,
      },
    ];
    if (data.label) {
      figures.push({
        type: "text",
        attrs: {
          x: p1.x + 4,
          y: data.above ? p1.y - 3 : p1.y + 3,
          text: data.label,
          align: "left",
          baseline: data.above ? "bottom" : "top",
        },
        styles: {
          style: "fill",
          color,
          size: 10,
          family: FONT,
          weight: "bold",
          backgroundColor: "rgba(11,17,24,0.78)",
          paddingLeft: 3,
          paddingRight: 3,
          paddingTop: 1,
          paddingBottom: 1,
        },
        ignoreEvent: true,
      });
    }
    return figures;
  },
});

// ── 工具 ──────────────────────────────────────────────────────────────────────

function fmtPrice(p: number): string {
  if (!Number.isFinite(p)) return "-";
  if (p >= 10000) return p.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (p >= 100) return p.toFixed(2);
  return p.toFixed(3);
}

function fmtTime(sec: number, withTime = true): string {
  const d = new Date(sec * 1000);
  const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  if (!withTime) return date;
  return `${date} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function tfToPeriod(tf: string): { type: any; span: number } {
  const m = /^(\d+)([mhdw])$/.exec(tf);
  if (!m) return { type: "hour", span: 4 };
  const n = Number(m[1]);
  if (m[2] === "m") return { type: "minute", span: n };
  if (m[2] === "h") return { type: "hour", span: n };
  if (m[2] === "d") return { type: "day", span: n };
  return { type: "week", span: n };
}

interface DataSet {
  symbol: string;
  timeframe: string;
  source: string;
  candles: Candle[];
  dailyCandles: Candle[];
}

interface LayerState {
  /** 突然放量的高低点：缠论笔端点（默认） */
  volumeLiquidity: boolean;
  /** 缠论笔连线（可选对照） */
  chanStrokes: boolean;
  /** EQH / EQL 等高/等低流动性（默认） */
  eq: boolean;
  /** 多触点平缓趋势线（默认） */
  trendlines: boolean;
  /** 其余 BSL / SSL 流动性水平线 */
  liquidity: boolean;
  swings: boolean;
  breaks: boolean;
  ob: boolean;
  fvg: boolean;
  smt: boolean;
}

const state: {
  symbol: string;
  timeframe: string;
  layers: LayerState;
  report: SmcReport | null;
  dataset: DataSet | null;
} = {
  symbol: "BTCUSDT",
  timeframe: "4h",
  layers: {
    volumeLiquidity: true,
    chanStrokes: true,
    eq: true,
    trendlines: true,
    liquidity: false,
    swings: false,
    breaks: false,
    ob: false,
    fvg: false,
    smt: false,
  },
  report: null,
  dataset: null,
};

let chart: ReturnType<typeof init> = null;
const dataCache = new Map<string, DataSet>();

async function loadDataset(symbol: string, tf: string): Promise<DataSet> {
  const key = `${symbol}|${tf}`;
  const cached = dataCache.get(key);
  if (cached) return cached;
  const res = await fetch(`./data/${symbol}-${tf}.json`, { cache: "no-store" });
  if (!res.ok) throw new Error(`无法加载数据 ${symbol}-${tf}.json（HTTP ${res.status}）`);
  const json = (await res.json()) as DataSet;
  dataCache.set(key, json);
  return json;
}

// ── 图表初始化 ────────────────────────────────────────────────────────────────

function createChart(): void {
  if (chart) {
    try { chart.removeOverlay(); } catch { /* ignore */ }
  }
  const container = document.getElementById("chart")!;
  chart = init(container, {
    locale: "zh-CN",
    timezone: "UTC",
    styles: {
      grid: {
        horizontal: { color: C.grid, size: 1, style: "solid", dashedValue: [2, 2] },
        vertical: { color: "#101923", size: 1, style: "solid", dashedValue: [2, 2] },
      } as any,
      candle: {
        bar: {
          upColor: C.up,
          downColor: C.down,
          noChangeColor: "#8b98a9",
          upBorderColor: C.up,
          downBorderColor: C.down,
          noChangeBorderColor: "#8b98a9",
          upWickColor: C.up,
          downWickColor: C.down,
          noChangeWickColor: "#8b98a9",
        },
      } as any,
      separator: { size: 1, color: C.grid } as any,
      xAxis: {
        axisLine: { color: C.grid },
        tickText: { color: C.muted, size: 11, family: FONT },
        tickLine: { color: C.grid },
      } as any,
      yAxis: {
        axisLine: { color: C.grid },
        tickText: { color: C.muted, size: 11, family: FONT },
        tickLine: { color: C.grid },
      } as any,
      crosshair: {
        horizontal: {
          line: { color: "#4b5c70", style: "dashed", dashedValue: [3, 3], size: 1 },
          text: { color: "#0b1118", backgroundColor: "#9fb0c3", size: 11, family: FONT, paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 2 },
        },
        vertical: {
          line: { color: "#4b5c70", style: "dashed", dashedValue: [3, 3], size: 1 },
          text: { color: "#0b1118", backgroundColor: "#9fb0c3", size: 11, family: FONT, paddingLeft: 4, paddingRight: 4, paddingTop: 2, paddingBottom: 2 },
        },
      } as any,
    },
  });
}

// ── 成交量副图（KLineChart 内置 VOL，仅柱，不画 MA） ────────────────────────────

function addVolumePane(): void {
  if (!chart) return;
  try {
    chart.createIndicator({
      name: "VOL",
      calcParams: [], // 清空 MA5/10/20，regenerateFigures 只保留成交量柱
      paneId: "volume",
      styles: {
        bars: [{ upColor: C.up, downColor: C.down, noChangeColor: "#8b98a9" }],
        tooltip: {
          title: { color: C.muted, size: 11, family: FONT },
          legend: { color: C.muted, size: 11, family: FONT },
        },
      },
    } as any);
    chart.setPaneOptions({ id: "volume", height: 108 });
  } catch (err) {
    console.warn("成交量副图创建失败", err);
  }
}

// ── 标注绘制 ──────────────────────────────────────────────────────────────────

function applyOverlays(): void {
  if (!chart || !state.report || !state.dataset) return;
  const report = state.report;
  // 注意：report.candles 只是最近 100 根切片，而 pivot/break/OB/FVG/pool 的 index
  // 都是相对完整 K 线序列的；时间戳对齐必须用完整数据集。
  const candles = state.dataset.candles;
  if (candles.length === 0) return;
  const last = candles[candles.length - 1];
  const layers = state.layers;
  const overlays: any[] = [];
  const pivots = report.structure.pivots;
  const breaks = report.structure.breaks;
  const activeObs = report.orderBlocks.filter((o) => o.valid && !o.isMitigated);
  const activeFvgs = report.fvg.filter((g) => g.fillFraction < 0.5);
  const activePools = report.liquidity.pools.filter((p) => !p.wasSwept);
  const eqPools = activePools.filter((p) => p.type === "EQH" || p.type === "EQL");
  const otherPools = activePools.filter((p) => p.type !== "EQH" && p.type !== "EQL");

  // 0) 缠论笔连线（可选对照：展示「一小波」的起止端点）
  if (layers.chanStrokes) {
    for (const s of report.chanStrokes ?? []) {
      const up = s.direction === "up";
      overlays.push({
        name: "smcTrend",
        points: [
          { timestamp: s.start.time * 1000, value: s.start.price },
          { timestamp: s.end.time * 1000, value: s.end.price },
        ],
        extendData: { color: up ? "rgba(246,70,93,0.75)" : "rgba(14,203,129,0.75)", dashed: false },
        lock: true,
        zLevel: 1,
      });
    }
  }

  // 0.5) 突然放量的高 / 低点（缠论笔端点 = 一小波的顶/底，默认核心流动性位置）
  if (layers.volumeLiquidity) {
    for (const lv of report.volumeLiquidity ?? []) {
      const isHigh = lv.kind === "high";
      const color = isHigh ? C.liquidityBsl : C.liquiditySsl;
      overlays.push({
        name: "smcLevel",
        points: [
          { timestamp: lv.time * 1000, value: lv.price },
          { timestamp: last.time * 1000, value: lv.price },
        ],
        extendData: {
          label: `波${isHigh ? "高" : "低"} ${lv.volRatio.toFixed(1)}×${lv.swept ? " · 已扫" : ""}`,
          color,
          dashed: true,
          extendRight: true,
          labelAt: "end",
          above: isHigh,
        },
        lock: true,
        zLevel: 2,
      });
    }
  }

  // 0.5) EQH / EQL 等高 / 等低流动性（默认）
  if (layers.eq) {
    for (const p of eqPools) {
      const isHigh = p.type === "EQH";
      overlays.push({
        name: "smcLevel",
        points: [
          { timestamp: p.time * 1000, value: p.price },
          { timestamp: last.time * 1000, value: p.price },
        ],
        extendData: {
          label: `${p.type} ${fmtPrice(p.price)} · ${p.touches}触`,
          color: C.eq,
          dashed: false,
          extendRight: true,
          labelAt: "end",
          above: isHigh,
        },
        lock: true,
        zLevel: 2,
      });
    }
  }

  // 1) 摆动点 HH / HL / LH / LL
  if (layers.swings) {
    const recent = pivots;
    for (const p of recent) {
      const isHigh = p.type === "HH" || p.type === "LH";
      const color = isHigh ? C.swingHigh : C.swingLow;
      const c = candles.find((x) => x.time === p.time);
      overlays.push({
        name: "smcTag",
        points: [{ timestamp: p.time * 1000, value: isHigh ? (c?.high ?? p.price) : (c?.low ?? p.price) }],
        extendData: {
          text: `${p.type} ${fmtPrice(p.price)}`,
          color,
          above: isHigh,
          dy: 8,
          size: 10,
        },
        lock: true,
        zLevel: 2,
      });
    }
  }

  // 2) BOS / CHoCH：从被突破的摆动点画水平线到突破 K 线，并标注
  if (layers.breaks) {
    for (const b of breaks) {
      const bullish = b.direction === "bullish";
      const color = b.type === "BOS" ? C.bos : C.choch;
      // 找被突破的摆动点作为起点
      let startTime = b.time;
      for (let i = report.structure.pivots.length - 1; i >= 0; i--) {
        const p = report.structure.pivots[i];
        if (p.index < b.index && Math.abs(p.price - b.price) < 1e-6) {
          startTime = p.time;
          break;
        }
      }
      overlays.push({
        name: "smcLevel",
        points: [
          { timestamp: startTime * 1000, value: b.price },
          { timestamp: b.time * 1000, value: b.price },
        ],
        extendData: {
          label: `${b.type} ${bullish ? "↑" : "↓"} ${fmtPrice(b.price)}`,
          color,
          dashed: false,
          extendRight: false,
          labelAt: "end",
        },
        lock: true,
        zLevel: 3,
      });
    }
  }

  // 3) 订单块（仅绘制有效且未被缓解的）
  if (layers.ob) {
    for (const ob of activeObs) {
      const bullish = ob.type === "bullish";
      const color = bullish ? C.obBull : C.obBear;
      overlays.push({
        name: "smcZone",
        points: [
          { timestamp: ob.time * 1000, value: ob.proximal },
          { timestamp: last.time * 1000, value: ob.distal },
        ],
        extendData: {
          label: `${bullish ? "看涨OB" : "看跌OB"} ${fmtPrice(ob.proximal)}`,
          color: bullish ? "rgba(246,70,93,0.13)" : "rgba(14,203,129,0.13)",
          borderColor: color,
          textColor: color,
          extendRight: true,
        },
        lock: true,
        zLevel: 1,
      });
    }
  }

  // 4) FVG（未回补 ≥ 50% 的活跃缺口）
  if (layers.fvg) {
    for (const g of activeFvgs) {
      const bullish = g.type === "bullish";
      const color = bullish ? C.fvgBull : C.fvgBear;
      overlays.push({
        name: "smcZone",
        points: [
          { timestamp: g.time * 1000, value: g.top },
          { timestamp: last.time * 1000, value: g.bottom },
        ],
        extendData: {
          label: `${bullish ? "看涨FVG" : "看跌FVG"} ${Math.round(g.fillFraction * 100)}%`,
          color: bullish ? "rgba(240,185,11,0.10)" : "rgba(96,165,250,0.10)",
          borderColor: color,
          textColor: color,
          extendRight: true,
          dashed: true,
        },
        lock: true,
        zLevel: 1,
      });
    }
  }

  // 5) 其余 BSL / SSL 流动性池（默认关闭，可在图例栏手动开启）
  if (layers.liquidity) {
    for (const p of otherPools) {
      const isBsl = p.type === "BSL";
      const color = isBsl ? C.liquidityBsl : C.liquiditySsl;
      overlays.push({
        name: "smcLevel",
        points: [
          { timestamp: p.time * 1000, value: p.price },
          { timestamp: last.time * 1000, value: p.price },
        ],
        extendData: {
          label: `${p.type} ${fmtPrice(p.price)} · ${p.touches}触`,
          color,
          dashed: true,
          extendRight: true,
          labelAt: "end",
          above: isBsl,
        },
        lock: true,
        zLevel: 2,
      });
    }
  }

  // 5.5) 斜向趋势线（上升低点连线 = 支撑，下降高点连线 = 阻力）
  if (layers.trendlines) {
    for (const tl of report.trendlines ?? []) {
      const isSupport = tl.kind === "support";
      const color = isSupport ? C.trendSupport : C.trendResist;
      overlays.push({
        name: "smcTrend",
        points: [
          { timestamp: tl.startTime * 1000, value: tl.startPrice },
          { timestamp: tl.endTime * 1000, value: tl.endPrice },
        ],
        extendData: {
          label: `${isSupport ? "上升支撑" : "下降阻力"} ${tl.touches}触 ${tl.angleDeg.toFixed(0)}°${tl.broken ? " · 已破" : ""}`,
          color,
          dashed: tl.broken,
          above: !isSupport,
        },
        lock: true,
        zLevel: 2,
      });
    }
  }

  // 6) SMT
  if (layers.smt && report.smt.detected && report.smt.time) {
    const c = candles.find((x) => x.time === report.smt.time);
    if (c) {
      const bullish = report.smt.type === "bullish_smt";
      overlays.push({
        name: "smcTag",
        points: [{ timestamp: report.smt.time * 1000, value: bullish ? c.low : c.high }],
        extendData: {
          text: `SMT ${bullish ? "看涨背离" : "看跌背离"} ${(report.smt.confidence * 100).toFixed(0)}%`,
          color: C.smt,
          above: !bullish,
          dy: 8,
          size: 10,
        },
        lock: true,
        zLevel: 3,
      });
    }
  }

  if (overlays.length > 0) {
    try {
      chart.createOverlay(overlays);
    } catch (err) {
      console.error("createOverlay failed", err);
    }
  }
}

// ── 侧边栏渲染 ────────────────────────────────────────────────────────────────

function biasLabel(bias: string): string {
  if (bias === "bullish") return "看涨";
  if (bias === "bearish") return "看跌";
  return "中性";
}

function phaseLabel(phase: string): string {
  const map: Record<string, string> = {
    expansion: "扩张 Expansion",
    continuation: "延续 Continuation",
    manipulation: "操纵 Manipulation",
    distribution: "派发 Distribution",
    accumulation: "吸筹 Accumulation",
    unknown: "未知",
  };
  return map[phase] ?? phase;
}

function renderSidebar(): void {
  const el = document.getElementById("sidebar-body");
  const summary = document.getElementById("summary");
  if (!el || !summary || !state.report || !state.dataset) return;
  const r = state.report;
  const ds = state.dataset;
  const biasClass = r.structure.bias === "bullish" ? "bull" : r.structure.bias === "bearish" ? "bear" : "neutral";
  const activeObs = r.orderBlocks.filter((o) => o.valid && !o.isMitigated);
  const activeFvgs = r.fvg.filter((g) => g.fillFraction < 0.5);
  const activePools = r.liquidity.pools.filter((p) => !p.wasSwept);
  const eqPools = activePools.filter((p) => p.type === "EQH" || p.type === "EQL");
  const volLevels = r.volumeLiquidity ?? [];
  const pn = r.structure.pivots;
  const trendlines = r.trendlines ?? [];
  const counts = (t: string) => pn.filter((p) => p.type === t).length;

  summary.innerHTML = `
    <div class="sum-row">
      <div class="sum-price">${fmtPrice(r.currentPrice)}<span class="unit">USDT</span></div>
      <span class="badge ${biasClass}">${biasLabel(r.structure.bias)} · ${phaseLabel(r.structure.phase)}</span>
    </div>
    <div class="meta-line">
      <span>${ds.symbol} · ${ds.timeframe.toUpperCase()}</span>
      <span>置信度 ${(r.structure.confidence * 100).toFixed(1)}%</span>
    </div>
    <div class="meta-line">
      <span>${fmtTime(r.candles[0].time)} → ${fmtTime(r.candles[r.candles.length - 1].time)} UTC</span>
    </div>
    <div class="meta-line dim">
      <span>数据：币安 USDT-M 永续 · ${ds.source === "fapi" ? "fapi 实时" : "官方归档"}</span>
    </div>
    <div class="grid4">
      <div class="stat"><b>${volLevels.length}</b><span>放量波段顶底</span></div>
      <div class="stat"><b>${eqPools.length}</b><span>EQH / EQL</span></div>
      <div class="stat"><b>${trendlines.length}</b><span>平缓趋势线</span></div>
      <div class="stat"><b>${activePools.length}</b><span>全部流动性</span></div>
    </div>
  `;

  const volRows = volLevels.slice().reverse().map((lv) => `
    <div class="row" data-jump="${lv.time}" title="缠论笔端点（${fmtTime(lv.startTime)} → ${fmtTime(lv.endTime)} 一小波）· 端点附近放量 ${lv.volRatio.toFixed(2)}× 前20根均量 · 波段幅度 ${lv.waveAtr.toFixed(2)} ATR${lv.swept ? " · 后续已被影线扫过" : ""}">
      <span class="t">${fmtTime(lv.time)}</span>
      <span class="tag ${lv.kind === "high" ? "liq-bsl" : "liq-ssl"}">波${lv.kind === "high" ? "高" : "低"}</span>
      <span class="p">${fmtPrice(lv.price)}</span>
      <span class="dim">${lv.volRatio.toFixed(1)}×${lv.swept ? " · 已扫" : ""}</span>
    </div>`).join("") || `<div class="empty">暂无缠论笔端点伴随放量的波段顶底</div>`;

  const eqRows = eqPools.map((p) => `
    <div class="row" data-jump="${p.time}">
      <span class="tag liq-eq">${p.type}</span>
      <span class="p">${fmtPrice(p.price)}</span>
      <span class="dim">${p.touches} 触 · 扫荡概率 ${(p.probabilityOfSweep * 100).toFixed(0)}%</span>
    </div>`).join("") || `<div class="empty">暂无 EQH / EQL</div>`;

  const breaksRows = r.structure.breaks.slice().reverse().map((b) => `
    <div class="row" data-jump="${b.time}">
      <span class="t">${fmtTime(b.time)}</span>
      <span class="tag ${b.type === "BOS" ? "bos" : "choch"}">${b.type}</span>
      <span class="dir ${b.direction === "bullish" ? "bull" : "bear"}">${b.direction === "bullish" ? "看涨" : "看跌"}</span>
      <span class="p">${fmtPrice(b.price)}</span>
    </div>`).join("") || `<div class="empty">暂无结构突破</div>`;

  const obRows = activeObs.slice().sort((a, b) => b.time - a.time).map((o) => `
    <div class="row" data-jump="${o.time}">
      <span class="tag ${o.type === "bullish" ? "ob-bull" : "ob-bear"}">${o.type === "bullish" ? "看涨OB" : "看跌OB"}</span>
      <span class="p">${fmtPrice(o.proximal)}</span>
      <span class="dim">→ ${fmtPrice(o.distal)}</span>
      <span class="conf">${(o.confidence * 100).toFixed(0)}%</span>
    </div>`).join("") || `<div class="empty">暂无活跃订单块</div>`;

  const fvgRows = activeFvgs.slice().reverse().map((g) => `
    <div class="row" data-jump="${g.time}">
      <span class="tag ${g.type === "bullish" ? "fvg-bull" : "fvg-bear"}">${g.type === "bullish" ? "看涨FVG" : "看跌FVG"}</span>
      <span class="p">${fmtPrice(g.bottom)} – ${fmtPrice(g.top)}</span>
      <span class="dim">回补 ${Math.round(g.fillFraction * 100)}%</span>
    </div>`).join("") || `<div class="empty">暂无未回补 FVG</div>`;

  const poolRows = activePools.map((p) => `
    <div class="row" data-jump="${p.time}">
      <span class="tag ${p.type === "BSL" ? "liq-bsl" : p.type === "SSL" ? "liq-ssl" : "liq-eq"}">${p.type}</span>
      <span class="p">${fmtPrice(p.price)}</span>
      <span class="dim">${p.touches} 触 · 扫荡概率 ${(p.probabilityOfSweep * 100).toFixed(0)}%</span>
    </div>`).join("") || `<div class="empty">暂无活跃流动性池</div>`;

  const trendRows = trendlines.map((tl) => `
    <div class="row" data-jump="${tl.endTime}">
      <span class="tag ${tl.kind === "support" ? "liq-ssl" : "liq-bsl"}">${tl.kind === "support" ? "上升支撑" : "下降阻力"}</span>
      <span class="p">${fmtPrice(tl.startPrice)} → ${fmtPrice(tl.endPrice)}</span>
      <span class="dim">${tl.touches} 触 · ${tl.angleDeg.toFixed(0)}° · 置信 ${(tl.confidence * 100).toFixed(0)}%${tl.broken ? " · 已破" : ""}</span>
    </div>`).join("") || `<div class="empty">暂无多触点平缓趋势线（≥3 触、3°–45°）</div>`;

  const smtText = r.smt.detected
    ? `<span class="tag smt">${r.smt.type === "bullish_smt" ? "看涨 SMT" : "看跌 SMT"}</span> 置信度 ${(r.smt.confidence * 100).toFixed(0)}% · ${r.smt.time ? fmtTime(r.smt.time) : ""}`
    : `未检测到背离`;

  el.innerHTML = `
    <details open>
      <summary>放量波段顶底（缠论笔端点） <em>${volLevels.length}</em></summary>
      <div class="rows">${volRows}</div>
    </details>
    <details open>
      <summary>EQH / EQL 等高 / 等低 <em>${eqPools.length}</em></summary>
      <div class="rows">${eqRows}</div>
    </details>
    <details open>
      <summary>多触点平缓趋势线 <em>${trendlines.length}</em></summary>
      <div class="rows">${trendRows}</div>
    </details>
    <details>
      <summary>其余流动性池 BSL / SSL <em>${activePools.length - eqPools.length}</em></summary>
      <div class="rows">${poolRows}</div>
    </details>
    <details>
      <summary>结构突破 BOS / CHoCH <em>${r.structure.breaks.length}</em></summary>
      <div class="rows">${breaksRows}</div>
    </details>
    <details>
      <summary>活跃订单块 OB <em>${activeObs.length}</em></summary>
      <div class="rows">${obRows}</div>
    </details>
    <details>
      <summary>未回补 FVG <em>${activeFvgs.length}</em></summary>
      <div class="rows">${fvgRows}</div>
    </details>
    <details>
      <summary>摆动点统计 <em>${pn.length}</em></summary>
      <div class="swing-stats">
        <span>图上 ${pn.length}</span>
        <span>HH ${counts("HH")}</span><span>HL ${counts("HL")}</span><span>LH ${counts("LH")}</span><span>LL ${counts("LL")}</span>
      </div>
    </details>
    <details>
      <summary>SMT 背离</summary>
      <div class="smt-line">${smtText}</div>
    </details>
    <details>
      <summary>日线偏好 / PD 阵列</summary>
      <div class="smt-line">日线偏好：<b>${biasLabel(r.dailyBias.bias)}</b>（强度 ${r.dailyBias.strength}） · PD：<b>${r.pdArray.currentBias}</b></div>
    </details>
    <details>
      <summary>市场叙事</summary>
      <div class="narrative">${r.narrative}</div>
    </details>
  `;

  el.querySelectorAll<HTMLElement>("[data-jump]").forEach((node) => {
    node.addEventListener("click", () => {
      const t = Number(node.dataset.jump);
      if (t && chart) {
        try { chart.scrollToTimestamp(t * 1000, 300); } catch { /* ignore */ }
      }
    });
  });
}

function updateStatus(): void {
  const statusEl = document.getElementById("status");
  if (!statusEl || !state.report || !state.dataset) return;
  const r = state.report;
  const activePools = r.liquidity.pools.filter((p) => !p.wasSwept);
  statusEl.textContent = `显示：${(r.volumeLiquidity ?? []).length} 放量波段顶底（缠论笔） · ${activePools.filter((p) => p.type === "EQH" || p.type === "EQL").length} EQH/EQL · ${(r.trendlines ?? []).length} 平缓趋势线（其余图层默认关闭）`;
}

// ── 主加载流程 ────────────────────────────────────────────────────────────────

async function refresh(): Promise<void> {
  const statusEl = document.getElementById("status");
  try {
    if (statusEl) statusEl.textContent = "加载数据中…";
    const cur = await loadDataset(state.symbol, state.timeframe);
    const otherSymbol = state.symbol === "BTCUSDT" ? "ETHUSDT" : "BTCUSDT";
    const other = await loadDataset(otherSymbol, state.timeframe);

    const report = buildReport(cur.candles, state.symbol, "crypto", state.timeframe, {
      dailyCandles: cur.dailyCandles,
      correlatedCandles: other.candles,
      primarySymbol: state.symbol,
      correlatedSymbol: other.symbol,
      market: "crypto",
    });
    state.report = report;
    state.dataset = cur;

    createChart();
    const klines = cur.candles.map((c) => ({
      timestamp: c.time * 1000,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }));
    chart!.setDataLoader({
      getBars: ({ callback }: any) => {
        callback(klines, false);
      },
    });
    chart!.setSymbol({
      ticker: state.symbol,
      pricePrecision: state.symbol === "BTCUSDT" ? 1 : 2,
      volumePrecision: 2,
    });
    chart!.setPeriod(tfToPeriod(state.timeframe));
    addVolumePane();

    // 等一帧让图表完成首次布局，再叠加标注
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          applyOverlays();
          try { chart?.setBarSpace(3.6); } catch { /* ignore */ }
          chart?.scrollToRealTime(0);
        } catch (err) {
          console.error(err);
        }
      });
    });

    renderSidebar();
    updateStatus();
  } catch (err) {
    console.error(err);
    if (statusEl) statusEl.textContent = `加载失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

// ── 控件绑定 ──────────────────────────────────────────────────────────────────

function bindControls(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-symbol]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.symbol = btn.dataset.symbol!;
      document.querySelectorAll("[data-symbol]").forEach((b) => b.classList.toggle("active", b === btn));
      void refresh();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-tf]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.timeframe = btn.dataset.tf!;
      document.querySelectorAll("[data-tf]").forEach((b) => b.classList.toggle("active", b === btn));
      void refresh();
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-layer]").forEach((input) => {
    input.addEventListener("change", () => {
      const key = input.dataset.layer as keyof LayerState;
      state.layers[key] = input.checked;
      if (chart) {
        try { chart.removeOverlay(); } catch { /* ignore */ }
        applyOverlays();
      }
    });
  });
}

// 初始化
bindControls();
void refresh();

// 调试句柄（便于在控制台/自动化截图里检查图表与识别结果）
(window as any).__smc = {
  getChart: () => chart,
  state,
};
