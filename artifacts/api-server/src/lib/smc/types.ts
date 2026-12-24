export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StructurePoint {
  index: number;
  price: number;
  type: "HH" | "HL" | "LH" | "LL";
  confirmed: boolean;
  time: number;
}

export interface StructureBreak {
  index: number;
  price: number;
  type: "BOS" | "CHoCH";
  direction: "bullish" | "bearish";
  time: number;
}

export interface StructureResult {
  trend: "bullish" | "bearish" | "ranging";
  bias: "bullish" | "bearish" | "neutral";
  confidence: number;
  pivots: StructurePoint[];
  breaks: StructureBreak[];
  /** 根据 BOS/CHoCH 形态推断的 ICT 市场阶段 */
  phase: "accumulation" | "manipulation" | "expansion" | "distribution" | "continuation" | "unknown";
  /** 人类可读的结构叙事 */
  narrative: string;
  /** 解释方向偏好与置信度的证据要点 */
  evidence: string[];
}

export interface LiquidityPool {
  price: number;
  type: "BSL" | "SSL" | "EQH" | "EQL";
  score: number;
  touches: number;
  wasSwept: boolean;
  sweptAt: number | null;
  time: number;
  index: number;
  session: string | null;
  /** 该池在近期被扫荡的概率（0–1） */
  probabilityOfSweep: number;
}

export interface LiquidityResult {
  pools: LiquidityPool[];
  nearestBSL: LiquidityPool | null;
  nearestSSL: LiquidityPool | null;
}

export interface OrderBlock {
  type: "bullish" | "bearish";
  proximal: number;
  distal: number;
  time: number;
  index: number;
  valid: boolean;
  isMitigated: boolean;
  isBreaker: boolean;
  strength: number;
  hasFvg: boolean;
  /** 该订单块的机构置信度（0–1） */
  confidence: number;
  /** 影响置信度升高或降低的因子 */
  confidenceFactors: string[];
}

export interface FairValueGap {
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  time: number;
  index: number;
  fillFraction: number;
  isInversion: boolean;
}

export interface DealingRange {
  high: number;
  low: number;
  timeframe: string;
}

export interface PdZone {
  label: string;
  top: number;
  bottom: number;
  timeframe: string;
  type: "premium" | "discount" | "equilibrium";
}

export interface PdArrayResult {
  currentBias: "premium" | "discount" | "equilibrium";
  zones: PdZone[];
  dealingRange: DealingRange;
  equilibrium: number;
}

export interface DailyBiasResult {
  bias: "bullish" | "bearish" | "neutral";
  strength: number;
  consecutiveDays: number;
  referencedSwing: string | null;
  /** 解释日线偏好的证据要点 */
  evidence: string[];
}

export interface SmtDivergence {
  detected: boolean;
  type: "bearish_smt" | "bullish_smt" | null;
  confidence: number;
  time: number | null;
  primarySymbol: string | null;
  correlatedSymbol: string | null;
}

export interface DrawTarget {
  price: number;
  type: string;
  score: number;
  direction: "long" | "short";
  label: string;
  /** 提升该目标排名的共振因子 */
  evidence: string[];
}

import type { VolumeSpikeLevel } from "./volume-liquidity.js";
import type { ChanStroke } from "./chanlun.js";

export interface Trendline {
  /** 斜向趋势线类型：support = 摆动低点连成的支撑线（上升），resistance = 摆动高点连成的阻力线（下降） */
  kind: "support" | "resistance";
  /** 方向：ascending = 斜率向上，descending = 斜率向下 */
  direction: "ascending" | "descending";
  /** 第一个锚点（摆动低点 / 高点） */
  startIndex: number;
  startTime: number;
  startPrice: number;
  /** 线段终点：未破线时延伸到最后一根 K 线，破线时到破线 K 线 */
  endIndex: number;
  endTime: number;
  endPrice: number;
  /** 每根 K 线的价格斜率（价格单位 / bar），线上任意 index 的价格 = startPrice + slope × (index - startIndex) */
  slope: number;
  /** 按常见图表纵横比（0.5 × 中位数 ATR/bar = 45°）归一化的倾斜角（度），用于排除过陡的快速下探连线 */
  angleDeg: number;
  /** 沿线触及次数（含两个锚点；影线进入容差带即算一次触碰） */
  touches: number;
  /** 是否已被收盘价有效跌破 / 突破 */
  broken: boolean;
  brokenIndex: number | null;
  /** 置信度 0–1（触碰次数、跨度、是否破线） */
  confidence: number;
}

export interface SmcReport {
  symbol: string;
  market: "crypto" | "forex";
  timeframe: string;
  currentPrice: number;
  generatedAt: number;
  candles: Candle[];
  structure: StructureResult;
  liquidity: LiquidityResult;
  orderBlocks: OrderBlock[];
  fvg: FairValueGap[];
  pdArray: PdArrayResult;
  dailyBias: DailyBiasResult;
  smt: SmtDivergence;
  draw: DrawTarget[];
  /** 斜向趋势线：上升趋势线（摆动低点连线）与下降趋势线（摆动高点连线），最多各一条 */
  trendlines: Trendline[];
  /** 突然放量的高 / 低点（潜在流动性聚集位置） */
  volumeLiquidity: VolumeSpikeLevel[];
  /** 缠论笔（包含处理 → 分型 → 笔），供可视化对照 */
  chanStrokes: ChanStroke[];
  /** 面向 AI 智能体与界面展示的完整市场叙事 */
  narrative: string;
  /** 当前时段状态，如 London Expansion Bullish */
  sessionState: string;
}

export type Market = "crypto" | "forex";
export type Timeframe = "1m" | "5m" | "15m" | "1h" | "4h" | "1d" | "1w";
