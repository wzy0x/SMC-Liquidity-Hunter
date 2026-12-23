/**
 * ICT 5m 读图对照页（AI 模型 vs 代码引擎）
 *
 * - 数据：与主页面相同的 BTCUSDT-5m.json（500 根币安 USDT-M 永续 K 线）
 * - 代码引擎：浏览器内直接调用 lib/smc/report.ts 的 buildReport 实时计算
 * - AI 模型：读取视觉模型逐段读图后写出的标注文件 ai-BTCUSDT-5m.json
 * - 三种视图：AI 模型 / 代码引擎 / 叠加对比（AI 全部 + 引擎 BOS·CHoCH）
 */
import { init, registerOverlay } from "klinecharts";
import { buildReport } from "../../artifacts/api-server/src/lib/smc/report.js";
import type { Candle, SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";

// ── 类型 ──────────────────────────────────────────────────────────────────────

interface AiSwing {
  at: string;
  price: number;
  label: string;
  kind: "high" | "low";
}
interface AiEvent {
  id: string;
  kind: "sweep" | "choch" | "bos";
  side: "bullish" | "bearish";
  at: string;
  level: number;
  levelFrom?: string;
  title: string;
  detail: string;
  hideLabel?: boolean;
  labelBelow?: boolean;
}
interface AiZone {
  id: string;
  kind: "ob" | "fvg" | "demand" | "supply";
  side: "bullish" | "bearish";
  from: string;
  to?: string;
  top: number;
  bottom: number;
  label: string;
  labelPos?: "top" | "bottom";
  hideLabel?: boolean;
  note: string;
}
interface AiLiquidity {
  kind: "BSL" | "SSL" | "EQH" | "EQL";
  price: number;
  at: string;
  state: "active" | "swept";
  sweptAt?: string;
  label: string;
  note: string;
}
interface AiSetup {
  id: string;
  side: "bullish" | "bearish";
  status: "win" | "loss" | "open";
  triggerAt: string;
  entry: [number, number];
  entryRef: number;
  stop: number;
  targets: number[];
  result: string;
  title: string;
  note: string;
}
interface AiDifference {
  at: string;
  topic: string;
  ai: string;
  engine: string;
  verdict: string;
  tone: "ai" | "tie" | "engine";
  note: string;
}
interface AiData {
  model: string;
  modelNote: string;
  symbol: string;
  timeframe: string;
  exchange: string;
  analyzedAt: string;
  bias: { label: string; tone: string; headline: string; text: string; engineStrengths: string };
  keyLevels: { label: string; price: number; tone: string; note: string }[];
  swings: AiSwing[];
  events: AiEvent[];
  zones: AiZone[];
  liquidity: AiLiquidity[];
  setups: AiSetup[];
  differences: AiDifference[];
}

type Mode = "ai" | "engine" | "overlay";
type AiLayerKey = "swings" | "events" | "zones" | "liquidity" | "setups";

interface Dataset {
  symbol: string;
  timeframe: string;
  source: string;
  candles: Candle[];
  dailyCandles: Candle[];
}

// ── 颜色（红涨绿跌） ──────────────────────────────────────────────────────────

const C = {
  bg: "#0b1118",
  text: "#d7e0ea",
  muted: "#7d8b9d",
  grid: "#16202c",
  up: "#f6465d",
  down: "#0ecb81",
  gold: "#f0b90b",
  purple: "#c084fc",
  blue: "#60a5fa",
  cyan: "#22d3ee",
  white: "#e2e8f0",
  fuchsia: "#e879f9",
  orange: "#fb923c",
  lightBlue: "#38bdf8",
  lime: "#a3e635",
  trendSupport: "#2dd4bf",
  trendResist: "#fb7185",
  aiFillBear: "rgba(192,132,252,0.09)",
  aiFillBull: "rgba(34,211,238,0.09)",
  aiZoneBear: "#c084fc",
  aiZoneBull: "#22d3ee",
};

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

// ── 自定义 Overlay：区域矩形（OB / FVG / 供需区） ─────────────────────────────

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
      labelSize?: number;
      labelPos?: "top" | "bottom";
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
      const labelBottom = data.labelPos === "bottom";
      figures.push({
        type: "text",
        attrs: {
          x: Math.min(x1, x2) + 4,
          y: labelBottom ? Math.max(y1, y2) - 2 : Math.min(y1, y2) + 2,
          text: data.label,
          align: "left",
          baseline: labelBottom ? "bottom" : "top",
        },
        styles: {
          style: "fill",
          color: data.textColor ?? data.borderColor ?? "#f0b90b",
          size: data.labelSize ?? 9,
          family: FONT,
          weight: "bold",
          backgroundColor: "rgba(11,17,24,0.55)",
          paddingLeft: 2,
          paddingRight: 2,
          paddingTop: 1,
          paddingBottom: 1,
          borderRadius: 2,
        },
        ignoreEvent: true,
      });
    }
    return figures;
  },
});

// ── 自定义 Overlay：水平价位线 ────────────────────────────────────────────────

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
      size?: number;
    };
    if (!coordinates || coordinates.length < 1) return [];
    const y = coordinates[0].y;
    const x1 = coordinates[0].x;
    const x2 = data.extendRight ? bounding.width : (coordinates[1]?.x ?? bounding.width);
    const color = data.color ?? C.gold;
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
      const above = data.above !== false;
      // 末端标签若会超出主图右边界，则改为贴右对齐，避免被侧边栏裁掉
      let labelX = atEnd ? Math.max(x2, x1 + 4) + 4 : x1 + 4;
      let align: "left" | "right" = "left";
      if (atEnd && bounding && labelX + Math.max(30, data.label.length * 6) > bounding.width - 4) {
        labelX = Math.min(bounding.width - 4, Math.max(x2, x1 + 4));
        align = "right";
      }
      figures.push({
        type: "text",
        attrs: {
          x: labelX,
          y: above ? y - 3 : y + 3,
          text: data.label,
          align,
          baseline: above ? "bottom" : "top",
        },
        styles: {
          style: "fill",
          color,
          size: data.size ?? 10,
          family: FONT,
          weight: "bold",
          backgroundColor: "rgba(11,17,24,0.82)",
          paddingLeft: 3,
          paddingRight: 3,
          paddingTop: 1,
          paddingBottom: 1,
          borderRadius: 2,
        },
        ignoreEvent: true,
      });
    }
    return figures;
  },
});

// ── 自定义 Overlay：文字标签 ──────────────────────────────────────────────────

registerOverlay({
  name: "smcTag",
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, bounding, overlay }: any) => {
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
    // 靠近左右边缘的标签自动收进主图，避免贴边裁切
    let labelX = c.x;
    let align: "left" | "right" | "center" = "center";
    if (bounding) {
      const half = Math.max(24, data.text.length * ((data.size ?? 10) * 0.62));
      if (c.x + half > bounding.width - 4) {
        labelX = bounding.width - 4;
        align = "right";
      } else if (c.x - half < 4) {
        labelX = 4;
        align = "left";
      }
    }
    return [
      {
        type: "text",
        attrs: {
          x: labelX,
          y: above ? c.y - dy : c.y + dy,
          text: data.text,
          align,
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

// ── 工具 ──────────────────────────────────────────────────────────────────────

function fmtPrice(p: number): string {
  if (!Number.isFinite(p)) return "-";
  if (p >= 10000) return p.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (p >= 100) return p.toFixed(2);
  return p.toFixed(3);
}

function fmtDate(ms: number): string {
  return new Date(ms).toISOString().slice(5, 16).replace("T", " ");
}

function fmtTime(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

function hhmm(iso: string): string {
  return fmtTime(Date.parse(iso));
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

// ── 状态 ──────────────────────────────────────────────────────────────────────

const state: {
  mode: Mode;
  ai: AiData | null;
  dataset: Dataset | null;
  report: SmcReport | null;
  layers: Record<AiLayerKey, boolean>;
} = {
  mode: "ai",
  ai: null,
  dataset: null,
  report: null,
  layers: { swings: true, events: true, zones: true, liquidity: true, setups: true },
};

let chart: ReturnType<typeof init> = null;

function candleAt(ms: number): Candle | undefined {
  const candles = state.dataset?.candles ?? [];
  const sec = Math.round(ms / 1000);
  return candles.find((c) => c.time === sec);
}

// ── 图表初始化 ────────────────────────────────────────────────────────────────

function createChart(): void {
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

// ── 成交量副图（KLineChart 内置 VOL） ────────────────────────────────────────

function addVolumePane(): void {
  if (!chart) return;
  try {
    chart.createIndicator({
      name: "VOL",
      paneId: "volume",
      styles: {
        bars: [{ upColor: C.up, downColor: C.down, noChangeColor: "#8b98a9" }],
        lines: [{ color: "#f0b90b" }, { color: "#60a5fa" }, { color: "#c084fc" }],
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
          size: 9,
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

// ── AI 标注 → Overlay ─────────────────────────────────────────────────────────

function buildAiOverlays(ai: AiData, candles: Candle[]): any[] {
  const out: any[] = [];
  const last = candles[candles.length - 1];
  const lastMs = last.time * 1000;
  const layers = state.layers;

  // 1) 模型挑出的关键摆动点（不是每个局部极值都标）
  if (layers.swings) {
    for (const sw of ai.swings) {
      const ms = Date.parse(sw.at);
      const c = candleAt(ms);
      const isHigh = sw.kind === "high";
      out.push({
        name: "smcTag",
        points: [{ timestamp: ms, value: isHigh ? (c?.high ?? sw.price) : (c?.low ?? sw.price) }],
        extendData: {
          text: sw.label,
          color: isHigh ? C.orange : C.lightBlue,
          above: isHigh,
          dy: 8,
          size: 10,
        },
        lock: true,
        zLevel: 6,
      });
    }
  }

  // 2) 结构 / 扫荡事件：水平线 + 标签
  if (layers.events) {
    for (const ev of ai.events) {
      const atMs = Date.parse(ev.at);
      const fromMs = ev.levelFrom ? Date.parse(ev.levelFrom) : atMs - 6 * 5 * 60 * 1000;
      const color = ev.kind === "sweep" ? C.cyan : ev.kind === "choch" ? C.fuchsia : C.white;
      const kindLabel = ev.kind === "sweep" ? "扫荡" : ev.kind === "choch" ? "CHoCH" : "BOS";
      const arrow = ev.side === "bearish" ? "↓" : "↑";
      const label = `AI ${kindLabel}${ev.kind === "sweep" ? "" : arrow} ${fmtTime(atMs)}${ev.kind === "sweep" ? ` ${arrow}` : ""}`;
      out.push({
        name: "smcLevel",
        points: [
          { timestamp: fromMs, value: ev.level },
          { timestamp: atMs, value: ev.level },
        ],
        extendData: {
          label: ev.hideLabel ? "" : label,
          color,
          dashed: ev.kind === "sweep",
          labelAt: "end",
          above: !ev.labelBelow,
          extendRight: false,
          size: 10,
        },
        lock: true,
        zLevel: 7,
      });
    }
  }

  // 3) 模型区域：OB / FVG / 供需区
  if (layers.zones) {
    for (const z of ai.zones) {
      const fromMs = Date.parse(z.from);
      const toMs = z.to ? Date.parse(z.to) : lastMs;
      const bullish = z.side === "bullish";
      const color = bullish ? C.aiZoneBull : C.aiZoneBear;
      out.push({
        name: "smcZone",
        points: [
          { timestamp: fromMs, value: z.top },
          { timestamp: toMs, value: z.bottom },
        ],
        extendData: {
          label: z.hideLabel ? "" : `AI · ${z.label}`,
          color: bullish ? C.aiFillBull : C.aiFillBear,
          borderColor: color,
          textColor: color,
          extendRight: !z.to,
          dashed: false,
          labelSize: 9,
          labelPos: z.labelPos ?? "top",
        },
        lock: true,
        zLevel: 2,
      });
    }
  }

  // 4) 活跃流动性池（已扫荡的在侧边栏列出，不在图上堆线）
  if (layers.liquidity) {
    for (const p of ai.liquidity) {
      if (p.state !== "active") continue;
      const ms = Date.parse(p.at);
      const isBsl = p.kind === "BSL" || p.kind === "EQH";
      out.push({
        name: "smcLevel",
        points: [
          { timestamp: ms, value: p.price },
          { timestamp: lastMs, value: p.price },
        ],
        extendData: {
          label: `AI ${p.kind} ${fmtPrice(p.price)}`,
          color: "#facc15",
          dashed: true,
          extendRight: true,
          labelAt: "end",
          above: isBsl,
          size: 9,
        },
        lock: true,
        zLevel: 3,
      });
    }
  }

  // 5) 模型交易案例标记
  if (layers.setups) {
    for (const s of ai.setups) {
      const ms = Date.parse(s.triggerAt);
      const c = candleAt(ms);
      if (!c) continue;
      const bullish = s.side === "bullish";
      const idx = s.id.split("-").pop() ?? "";
      const triggerText = bullish ? `AI 多#${idx} ✓` : `AI 空#${idx} ✓`;
      out.push({
        name: "smcTag",
        points: [{ timestamp: ms, value: bullish ? c.low : c.high }],
        extendData: {
          text: triggerText,
          color: "#bef264",
          above: true,
          dy: bullish ? 36 : 62,
          size: 10,
          bg: "rgba(17,36,28,0.92)",
        },
        lock: true,
        zLevel: 8,
      });
    }
  }

  return out;
}

// ── 代码引擎 → Overlay ────────────────────────────────────────────────────────

function buildEngineOverlays(r: SmcReport, breaksOnly: boolean): any[] {
  const out: any[] = [];
  // 注意：report.candles 只是最近 100 根切片，引擎的 pivot/break/OB/FVG index 相对完整序列；
  // 时间戳对齐必须使用完整 500 根 K 线。
  const candles = state.dataset?.candles ?? r.candles;
  const last = candles[candles.length - 1];
  const lastMs = last.time * 1000;
  // 与主页面一致：显示引擎原始全部标注，不做量能 / 波动筛选
  const pivots = r.structure.pivots;
  const breaks = r.structure.breaks;
  const activeObs = r.orderBlocks.filter((o) => o.valid && !o.isMitigated);
  const activeFvgs = r.fvg.filter((g) => g.fillFraction < 0.5);
  const activePools = r.liquidity.pools.filter((p) => !p.wasSwept);

  if (!breaksOnly) {
    // 摆动点
    for (const p of pivots) {
      const isHigh = p.type === "HH" || p.type === "LH";
      const c = candles.find((x) => x.time === p.time);
      out.push({
        name: "smcTag",
        points: [{ timestamp: p.time * 1000, value: isHigh ? (c?.high ?? p.price) : (c?.low ?? p.price) }],
        extendData: {
          text: `引擎 ${p.type} ${fmtPrice(p.price)}`,
          color: isHigh ? C.orange : C.lightBlue,
          above: isHigh,
          dy: 8,
          size: 10,
          bg: "rgba(30,22,10,0.88)",
        },
        lock: true,
        zLevel: 3,
      });
    }

    // 活跃订单块
    for (const ob of activeObs) {
      const bullish = ob.type === "bullish";
      out.push({
        name: "smcZone",
        points: [
          { timestamp: ob.time * 1000, value: ob.proximal },
          { timestamp: lastMs, value: ob.distal },
        ],
        extendData: {
          label: `引擎 ${bullish ? "看涨OB" : "看跌OB"} ${fmtPrice(ob.proximal)}`,
          color: bullish ? "rgba(246,70,93,0.08)" : "rgba(14,203,129,0.08)",
          borderColor: bullish ? C.up : C.down,
          textColor: bullish ? C.up : C.down,
          extendRight: true,
          dashed: true,
          labelSize: 9,
        },
        lock: true,
        zLevel: 2,
      });
    }

    // 活跃 FVG
    for (const g of activeFvgs) {
      const bullish = g.type === "bullish";
      out.push({
        name: "smcZone",
        points: [
          { timestamp: g.time * 1000, value: g.top },
          { timestamp: lastMs, value: g.bottom },
        ],
        extendData: {
          label: `引擎 ${bullish ? "看涨FVG" : "看跌FVG"} ${fmtPrice(g.bottom)}–${fmtPrice(g.top)} · 补${Math.round(g.fillFraction * 100)}%`,
          color: bullish ? "rgba(240,185,11,0.08)" : "rgba(96,165,250,0.08)",
          borderColor: bullish ? C.gold : C.blue,
          textColor: bullish ? C.gold : C.blue,
          extendRight: true,
          dashed: true,
          labelSize: 9,
        },
        lock: true,
        zLevel: 2,
      });
    }

    // 活跃流动性池
    for (const p of activePools) {
      const isBsl = p.type === "BSL" || p.type === "EQH";
      const isEq = p.type === "EQH" || p.type === "EQL";
      const color = isEq ? "#facc15" : isBsl ? C.up : C.down;
      out.push({
        name: "smcLevel",
        points: [
          { timestamp: p.time * 1000, value: p.price },
          { timestamp: lastMs, value: p.price },
        ],
        extendData: {
          label: `引擎 ${p.type} ${fmtPrice(p.price)} · ${p.touches}触`,
          color,
          dashed: true,
          extendRight: true,
          labelAt: "end",
          above: isBsl,
          size: 9,
        },
        lock: true,
        zLevel: 3,
      });
    }

    // 斜向趋势线（上升低点连线 / 下降高点连线）
    for (const tl of r.trendlines ?? []) {
      const isSupport = tl.kind === "support";
      out.push({
        name: "smcTrend",
        points: [
          { timestamp: tl.startTime * 1000, value: tl.startPrice },
          { timestamp: tl.endTime * 1000, value: tl.endPrice },
        ],
        extendData: {
          label: `引擎 ${isSupport ? "上升趋势线" : "下降趋势线"} ${tl.touches}触${tl.broken ? " · 已破" : ""}`,
          color: isSupport ? C.trendSupport : C.trendResist,
          dashed: tl.broken,
          above: !isSupport,
        },
        lock: true,
        zLevel: 3,
      });
    }

    // SMT
    if (r.smt.detected && r.smt.time) {
      const c = candles.find((x) => x.time === r.smt.time);
      if (c) {
        const bullish = r.smt.type === "bullish_smt";
        out.push({
          name: "smcTag",
          points: [{ timestamp: r.smt.time * 1000, value: bullish ? c.low : c.high }],
          extendData: {
            text: `引擎 SMT ${bullish ? "看涨" : "看跌"} ${(r.smt.confidence * 100).toFixed(0)}%`,
            color: C.cyan,
            above: !bullish,
            dy: 20,
            size: 9,
          },
          lock: true,
          zLevel: 4,
        });
      }
    }
  }

  // BOS / CHoCH（引擎全部模式与叠加模式都画）
  for (const b of breaks) {
    const bullish = b.direction === "bullish";
    const color = b.type === "BOS" ? C.gold : C.purple;
    let startTime = b.time;
    for (let i = r.structure.pivots.length - 1; i >= 0; i--) {
      const p = r.structure.pivots[i];
      if (p.index < b.index && Math.abs(p.price - b.price) < 1e-6) {
        startTime = p.time;
        break;
      }
    }
    out.push({
      name: "smcLevel",
      points: [
        { timestamp: startTime * 1000, value: b.price },
        { timestamp: b.time * 1000, value: b.price },
      ],
      extendData: {
        label: `引擎 ${b.type}${bullish ? "↑" : "↓"} ${fmtTime(b.time * 1000)}`,
        color,
        dashed: false,
        labelAt: "end",
        extendRight: false,
        // 叠加模式放在线下，避免与 AI 标签重叠
        above: !breaksOnly,
        size: 9,
      },
      lock: true,
      zLevel: breaksOnly ? 5 : 5,
    });
  }

  return out;
}

// ── 应用标注 ──────────────────────────────────────────────────────────────────

function applyOverlays(): void {
  if (!chart || !state.report || !state.ai || !state.dataset) return;
  try {
    chart.removeOverlay();
  } catch { /* ignore */ }
  const candles = state.dataset.candles;
  const overlays: any[] = [];
  if (state.mode === "ai" || state.mode === "overlay") {
    overlays.push(...buildAiOverlays(state.ai, candles));
  }
  if (state.mode === "engine") {
    overlays.push(...buildEngineOverlays(state.report, false));
  } else if (state.mode === "overlay") {
    overlays.push(...buildEngineOverlays(state.report, true));
  }
  if (overlays.length > 0) {
    try { chart.createOverlay(overlays); } catch (err) { console.error("createOverlay failed", err); }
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
    expansion: "扩张",
    continuation: "延续",
    manipulation: "操纵",
    distribution: "派发",
    accumulation: "吸筹",
    unknown: "未知",
  };
  return map[phase] ?? phase;
}

function renderSummary(): void {
  const el = document.getElementById("summary");
  if (!el || !state.report || !state.dataset || !state.ai) return;
  const r = state.report;
  const ai = state.ai;
  const ds = state.dataset;
  const activeObs = r.orderBlocks.filter((o) => o.valid && !o.isMitigated).length;
  const activeFvgs = r.fvg.filter((g) => g.fillFraction < 0.5).length;
  const modeLabel = state.mode === "ai" ? "AI 模型" : state.mode === "engine" ? "代码引擎" : "叠加对比";
  el.innerHTML = `
    <div class="sum-row">
      <div>
        <div class="sum-price">${fmtPrice(r.currentPrice)}<span class="unit">USDT</span></div>
        <div class="sum-meta">${ds.symbol} · 5m · 500 根 · ${fmtDate(ds.candles[0].time * 1000)} → ${fmtDate(ds.candles[ds.candles.length - 1].time * 1000)} UTC</div>
      </div>
      <span class="badge neutral">${modeLabel}</span>
    </div>
    <div class="dual">
      <div class="dual-cell">
        <div class="who"><i style="background:#67e8f9"></i>AI 模型 · 视觉读图</div>
        <div class="what">${ai.bias.label}</div>
      </div>
      <div class="dual-cell">
        <div class="who"><i style="background:#f0b90b"></i>代码引擎 · buildReport</div>
        <div class="what">${biasLabel(r.structure.bias)} · ${phaseLabel(r.structure.phase)} · ${(r.structure.confidence * 100).toFixed(0)}%</div>
      </div>
    </div>
    <div class="count-grid">
      <div class="stat"><b>${ai.events.length}</b><span>AI 事件</span></div>
      <div class="stat"><b>${ai.zones.length}</b><span>AI 区域</span></div>
      <div class="stat"><b>${ai.setups.length}</b><span>AI 案例</span></div>
      <div class="stat"><b>${r.structure.breaks.length}</b><span>引擎突破</span></div>
    </div>
  `;
}

function renderSidebar(): void {
  const el = document.getElementById("sidebar-body");
  if (!el || !state.report || !state.ai || !state.dataset) return;
  const r = state.report;
  const ai = state.ai;

  // AI 结论 + 关键位
  const keyLevels = ai.keyLevels.map((k) => `
    <div class="kl ${k.tone}" data-jump="${k.price === 45250 ? "2026-12-21T22:35:00Z" : k.price === 44833.8 ? "2026-12-21T23:30:00Z" : k.price === 44413.9 ? "2026-12-21T20:25:00Z" : k.price === 45084 ? "2026-12-20T14:55:00Z" : k.price === 44730 ? "2026-12-21T21:00:00Z" : "2026-12-21T14:00:00Z"}" title="${k.note}">
      <b>${fmtPrice(k.price)}</b><span>${k.label}</span>
    </div>`).join("");

  // 核心差异
  const diffs = ai.differences.map((d) => `
    <div class="diff-card" data-diff-jump="${d.at}">
      <div class="diff-head">
        <span class="time">${fmtDate(Date.parse(d.at))}</span>
        <span class="topic">${d.topic}</span>
        <span class="verdict ${d.tone === "tie" ? "tie" : "ai"}">${d.verdict}</span>
      </div>
      <div class="diff-line ai"><span class="who">AI</span><span class="txt">${d.ai}</span></div>
      <div class="diff-line"><span class="who">引擎</span><span class="txt">${d.engine}</span></div>
      <div class="diff-note">${d.note}</div>
    </div>`).join("");

  // 交易案例
  const setups = ai.setups.map((s) => {
    const bullish = s.side === "bullish";
    const status = s.status === "win" ? "✓ 命中" : s.status === "loss" ? "✗ 失败" : "观察中";
    return `
      <div class="setup" data-jump="${s.triggerAt}" title="${s.note}">
        <div class="setup-head">
          <span class="title">${s.title}</span>
          <span class="win">${status}</span>
        </div>
        <div class="setup-prices">
          ${bullish ? "多" : "空"} · 触发 <b>${fmtTime(Date.parse(s.triggerAt))}</b> ·
          入场 <b>${fmtPrice(s.entry[0])}–${fmtPrice(s.entry[1])}</b> ·
          止损 <b>${fmtPrice(s.stop)}</b><br/>
          目标 <b>${s.targets.map(fmtPrice).join(" / ")}</b>
        </div>
        <div class="setup-result">${s.result}</div>
        <div class="setup-note">${s.note}</div>
      </div>`;
  }).join("");

  // AI 事件清单
  const eventRows = ai.events.map((e) => {
    const tag = e.kind === "sweep" ? "扫荡" : e.kind === "choch" ? "CHoCH" : "BOS";
    const arrow = e.side === "bearish" ? "↓" : "↑";
    return `
      <div class="row" data-jump="${e.at}" title="${e.detail}">
        <span class="t">${fmtDate(Date.parse(e.at))}</span>
        <span class="tag ai-event">AI ${tag}${arrow}</span>
        <span class="p">${fmtPrice(e.level)}</span>
        <span class="dim">${e.title}</span>
      </div>`;
  }).join("");

  // AI 区域清单
  const zoneRows = ai.zones.map((z) => `
    <div class="row" data-jump="${z.from}" title="${z.note}">
      <span class="t">${fmtDate(Date.parse(z.from))}</span>
      <span class="tag ai-zone">AI ${z.kind.toUpperCase()}</span>
      <span class="p">${fmtPrice(z.bottom)}–${fmtPrice(z.top)}</span>
      <span class="dim">${z.label.replace(/^看跌|^看涨/, "")}</span>
    </div>`).join("");

  // AI 流动性清单
  const liqRows = ai.liquidity.map((p) => `
    <div class="row" data-jump="${p.state === "swept" && p.sweptAt ? p.sweptAt : p.at}" title="${p.note}">
      <span class="t">${fmtDate(Date.parse(p.at))}</span>
      <span class="tag ai-liq">AI ${p.kind}</span>
      <span class="p">${fmtPrice(p.price)}</span>
      <span class="dim">${p.state === "swept" ? "已扫荡" : "活跃"} · ${p.note}</span>
    </div>`).join("");

  // 引擎输出
  const engineBreaks = r.structure.breaks.slice().reverse().map((b) => `
    <div class="row" data-jump-sec="${b.time}">
      <span class="t">${fmtDate(b.time * 1000)}</span>
      <span class="tag ${b.type === "BOS" ? "bos" : "choch"}">引擎 ${b.type}</span>
      <span class="p">${fmtPrice(b.price)}</span>
      <span class="dim">${b.direction === "bullish" ? "看涨" : "看跌"}</span>
    </div>`).join("") || `<div class="empty">暂无结构突破</div>`;

  const activeObs = r.orderBlocks.filter((o) => o.valid && !o.isMitigated);
  const engineObs = activeObs.slice().sort((a, b) => b.time - a.time).map((o) => `
    <div class="row" data-jump-sec="${o.time}">
      <span class="t">${fmtDate(o.time * 1000)}</span>
      <span class="tag ${o.type === "bullish" ? "ob-bull" : "ob-bear"}">引擎 ${o.type === "bullish" ? "看涨OB" : "看跌OB"}</span>
      <span class="p">${fmtPrice(o.proximal)}→${fmtPrice(o.distal)}</span>
      <span class="dim">${(o.confidence * 100).toFixed(0)}%</span>
    </div>`).join("") || `<div class="empty">暂无活跃订单块</div>`;

  const activeFvgs = r.fvg.filter((g) => g.fillFraction < 0.5);
  const engineFvgs = activeFvgs.slice().reverse().map((g) => `
    <div class="row" data-jump-sec="${g.time}">
      <span class="t">${fmtDate(g.time * 1000)}</span>
      <span class="tag ${g.type === "bullish" ? "fvg-bull" : "fvg-bear"}">引擎 ${g.type === "bullish" ? "看涨FVG" : "看跌FVG"}</span>
      <span class="p">${fmtPrice(g.bottom)}–${fmtPrice(g.top)}</span>
      <span class="dim">补 ${Math.round(g.fillFraction * 100)}%</span>
    </div>`).join("") || `<div class="empty">暂无未回补 FVG</div>`;

  const activePools = r.liquidity.pools.filter((p) => !p.wasSwept).slice(0, 8);
  const enginePools = activePools.map((p) => `
    <div class="row" data-jump-sec="${p.time}">
      <span class="t">${fmtDate(p.time * 1000)}</span>
      <span class="tag ai-liq">引擎 ${p.type}</span>
      <span class="p">${fmtPrice(p.price)}</span>
      <span class="dim">${p.touches} 触 · 扫荡概率 ${(p.probabilityOfSweep * 100).toFixed(0)}%</span>
    </div>`).join("") || `<div class="empty">暂无活跃流动性池</div>`;

  el.innerHTML = `
    <div class="card">
      <h2>AI 读图结论 <span class="tag">${ai.model}</span></h2>
      <div class="headline">${ai.bias.headline}</div>
      <p class="thesis">${ai.bias.text}</p>
      <div class="keylevels">${keyLevels}</div>
    </div>

    <div class="card">
      <h2>核心分歧 / 一致 <span class="tag">点击卡片：叠加并跳到 K 线</span></h2>
      ${diffs}
    </div>

    <div class="card">
      <h2>模型交易案例 <span class="tag">事后验证</span><span class="right">${ai.setups.filter((s) => s.status === "win").length} 胜 / ${ai.setups.length} · 非实盘建议</span></h2>
      <div class="setup-grid">${setups}</div>
    </div>

    <div class="card">
      <h2>方法与边界</h2>
      <p class="note">${ai.modelNote}</p>
      <p class="note" style="margin-bottom:0">${ai.bias.engineStrengths}</p>
    </div>

    <details open>
      <summary>AI 标注明细 · 事件 / 区域 / 流动性 <em>${ai.events.length + ai.zones.length + ai.liquidity.length}</em></summary>
      <div class="note" style="padding:0 4px">结构 / 扫荡事件 ${ai.events.length} · 区域 ${ai.zones.length} · 流动性池 ${ai.liquidity.length}（悬停可看说明，点击跳转）</div>
      ${eventRows}
      ${zoneRows}
      ${liqRows}
    </details>

    <details>
      <summary>代码引擎原始输出 <em>${r.structure.breaks.length} 突破 · ${activeObs.length} OB · ${activeFvgs.length} FVG</em></summary>
      <div class="note" style="padding:0 4px">bias：<b>${biasLabel(r.structure.bias)}</b> · phase：${phaseLabel(r.structure.phase)} · 置信度 ${(r.structure.confidence * 100).toFixed(0)}% · 叙事：${r.narrative}</div>
      <div class="note" style="padding:0 4px;color:#94a3b8"><b>结构突破</b></div>
      ${engineBreaks}
      <div class="note" style="padding:0 4px;color:#94a3b8"><b>活跃订单块 OB</b></div>
      ${engineObs}
      <div class="note" style="padding:0 4px;color:#94a3b8"><b>未回补 FVG</b></div>
      ${engineFvgs}
      <div class="note" style="padding:0 4px;color:#94a3b8"><b>活跃流动性池</b></div>
      ${enginePools}
    </details>
  `;

  // 点击 AI 清单 / 关键位 / 案例 → 跳转
  el.querySelectorAll<HTMLElement>("[data-jump]").forEach((node) => {
    node.addEventListener("click", () => {
      const iso = node.dataset.jump;
      if (iso) jumpTo(Date.parse(iso), 0);
    });
  });
  // 点击引擎清单 → 跳到对应 K 线（必要时切到引擎或叠加模式）
  el.querySelectorAll<HTMLElement>("[data-jump-sec]").forEach((node) => {
    node.addEventListener("click", () => {
      const sec = Number(node.dataset.jumpSec);
      if (sec) jumpTo(sec * 1000, 0);
    });
  });
  // 点击分歧卡 → 切到叠加模式并跳转
  el.querySelectorAll<HTMLElement>("[data-diff-jump]").forEach((node) => {
    node.addEventListener("click", () => {
      const iso = node.dataset.diffJump;
      if (!iso) return;
      setMode("overlay");
      jumpTo(Date.parse(iso), 90);
    });
  });
}

// ── 跳转与模式切换 ────────────────────────────────────────────────────────────

function jumpTo(ms: number, delay = 0): void {
  window.setTimeout(() => {
    if (!chart || !state.dataset) return;
    try {
      // 不用 scrollToTimestamp：v10 会把目标顶到最右边缘，早期时间点会留下大片空白。
      // 这里改为把目标 K 线滚到主图 45% 位置，保留左右上下文。
      const candles = state.dataset.candles;
      let targetIdx = 0;
      for (let i = 1; i < candles.length; i++) {
        if (Math.abs(candles[i].time * 1000 - ms) < Math.abs(candles[targetIdx].time * 1000 - ms)) targetIdx = i;
      }
      // 默认视野已包含目标时保持全景，不打断对比
      const range = chart.getVisibleRange();
      if (targetIdx >= range.from && targetIdx < range.to) return;
      // 目标在最新一段：回到实时右对齐，避免右侧留白
      if (targetIdx >= candles.length - 12) {
        chart.scrollToRealTime(280);
        return;
      }
      const c = candles[targetIdx];
      const px = chart.convertToPixel({ timestamp: c.time * 1000, value: c.close }) as { x?: number };
      const container = document.getElementById("chart");
      if (typeof px?.x === "number" && container) {
        const targetX = Math.max(140, Math.min(container.clientWidth * 0.45, container.clientWidth - 180));
        chart.scrollByDistance(targetX - px.x, 280);
      }
    } catch { /* ignore */ }
  }, delay);
}

function setMode(mode: Mode): void {
  state.mode = mode;
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
  const aiLayers = document.getElementById("aiLayers");
  const engineNote = document.getElementById("engineNote");
  if (aiLayers) aiLayers.classList.toggle("hidden", mode === "engine");
  if (engineNote) engineNote.classList.toggle("hidden", mode !== "engine");
  applyOverlays();
  renderSummary();
}

// ── 初始化 ────────────────────────────────────────────────────────────────────

async function loadJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function boot(): Promise<void> {
  const statusEl = document.getElementById("status");
  try {
    if (statusEl) statusEl.textContent = "加载 5m 数据与模型标注…";
    const [dataset, ai] = await Promise.all([
      loadJson<Dataset>("../data/BTCUSDT-5m.json"),
      loadJson<AiData>("./ai-BTCUSDT-5m.json"),
    ]);
    if (!dataset.candles?.length) throw new Error("5m K 线为空");
    dataset.timeframe = "5m";
    dataset.source = dataset.source ?? "binance-um";

    const other = await loadJson<Dataset>("../data/ETHUSDT-5m.json");
    const report = buildReport(dataset.candles, "BTCUSDT", "crypto", "5m", {
      dailyCandles: dataset.dailyCandles,
      correlatedCandles: other.candles,
      primarySymbol: "BTCUSDT",
      correlatedSymbol: "ETHUSDT",
      market: "crypto",
    });

    state.dataset = dataset;
    state.ai = ai;
    state.report = report;

    createChart();
    const klines = dataset.candles.map((c) => ({
      timestamp: c.time * 1000,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }));
    chart!.setDataLoader({
      getBars: ({ callback }: any) => callback(klines, false),
    });
    chart!.setSymbol({ ticker: "BTCUSDT", pricePrecision: 1, volumePrecision: 2 });
    chart!.setPeriod({ type: "minute", span: 5 });
    addVolumePane();

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          // 让 500 根 5m 默认尽量完整铺满主图；窄屏自动收紧 K 线间距，不丢失最早的结构。
          const container = document.getElementById("chart");
          const avail = (container?.clientWidth ?? 1160) - 70;
          const barSpace = Math.max(1.25, Math.min(2.15, (avail - 18) / dataset.candles.length));
          chart?.setOffsetRightDistance(12);
          chart?.setBarSpace(barSpace);
          chart?.scrollToRealTime(0);
          applyOverlays();
        } catch (err) {
          console.error(err);
        }
      });
    });

    renderSummary();
    renderSidebar();
    setMode("ai");

    const activeObs = report.orderBlocks.filter((o) => o.valid && !o.isMitigated).length;
    const activeFvgs = report.fvg.filter((g) => g.fillFraction < 0.5).length;
    if (statusEl) {
      statusEl.textContent = `同一批 500 根 K 线 · AI ${ai.events.length} 事件 / ${ai.zones.length} 区域 / ${ai.setups.length} 案例 · 引擎 ${report.structure.breaks.length} 突破 / ${activeObs} OB / ${activeFvgs} FVG`;
    }
  } catch (err) {
    console.error(err);
    if (statusEl) statusEl.textContent = `加载失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

// 控件
document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setMode(btn.dataset.mode as Mode));
});
document.querySelectorAll<HTMLButtonElement>("button[data-jump]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const iso = btn.dataset.jump;
    if (iso) jumpTo(Date.parse(iso), 0);
  });
});
document.querySelectorAll<HTMLInputElement>("[data-ai-layer]").forEach((input) => {
  input.addEventListener("change", () => {
    const key = input.dataset.aiLayer as AiLayerKey;
    state.layers[key] = input.checked;
    if (state.mode !== "engine") applyOverlays();
  });
});

// 调试句柄（自动化截图用）
(window as any).__aiCompare = {
  state,
  getChart: () => chart,
  setMode,
  jumpTo,
};

void boot();
