/**
 * 由 orval v8.9.1 🍺 生成
 * 请勿手工编辑。
 * API
 * Liquidity Hunter —— SMC 分析 API
 * OpenAPI 规范版本：0.1.0
 */
export interface HealthStatus {
  status: string;
}

export interface ApiError {
  error: string;
}

export interface SymbolInfo {
  symbol: string;
  label: string;
  market: string;
  /** @nullable */
  correlatedSymbol?: string | null;
}

export interface SymbolList {
  crypto: SymbolInfo[];
  forex: SymbolInfo[];
}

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
  type: string;
  confirmed: boolean;
  time: number;
}

export interface StructureBreak {
  index: number;
  price: number;
  type: string;
  direction: string;
  time: number;
}

export interface StructureResult {
  trend: string;
  bias: string;
  confidence: number;
  pivots: StructurePoint[];
  breaks: StructureBreak[];
  phase?: string;
  narrative?: string;
  evidence?: string[];
}

export interface LiquidityPool {
  price: number;
  type: string;
  score: number;
  touches: number;
  wasSwept: boolean;
  /** @nullable */
  sweptAt?: number | null;
  time: number;
  index: number;
  /** @nullable */
  session?: string | null;
  /** 该池在近期被扫荡的概率（0–1） */
  probabilityOfSweep?: number;
}

export interface LiquidityResult {
  pools: LiquidityPool[];
  nearestBSL?: LiquidityPool | null;
  nearestSSL?: LiquidityPool | null;
}

export interface OrderBlock {
  type: string;
  proximal: number;
  distal: number;
  time: number;
  index: number;
  valid: boolean;
  isMitigated?: boolean;
  isBreaker?: boolean;
  strength: number;
  hasFvg: boolean;
  /** 该订单块的机构置信度（0–1） */
  confidence?: number;
  /** 影响置信度升高或降低的因子 */
  confidenceFactors?: string[];
}

export interface FairValueGap {
  type: string;
  top: number;
  bottom: number;
  time: number;
  index: number;
  fillFraction: number;
  isInversion?: boolean;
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
  type: string;
}

export interface PdArrayResult {
  currentBias: string;
  zones: PdZone[];
  dealingRange: DealingRange;
  equilibrium: number;
}

export interface DailyBiasResult {
  bias: string;
  strength: number;
  consecutiveDays: number;
  /** @nullable */
  referencedSwing?: string | null;
  evidence?: string[];
}

export interface SmtDivergence {
  detected: boolean;
  /** @nullable */
  type?: string | null;
  confidence: number;
  /** @nullable */
  time?: number | null;
  /** @nullable */
  primarySymbol?: string | null;
  /** @nullable */
  correlatedSymbol?: string | null;
}

export interface DrawTarget {
  price: number;
  type: string;
  score: number;
  direction: string;
  label: string;
  /** 提升该目标排名的共振因子 */
  evidence?: string[];
}

export interface SmcReport {
  symbol: string;
  market: string;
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
  smt?: SmtDivergence;
  draw: DrawTarget[];
  /** 面向 AI 智能体与界面展示的完整市场叙事 */
  narrative?: string;
  /** 当前时段状态，如 "London Expansion Bullish" */
  sessionState?: string;
}

export type AnalyzeCryptoParams = {
/**
 * Binance 品种，如 BTCUSDT
 */
symbol: string;
timeframe?: string;
/**
 * 用于 SMT 背离的品种，如 ETHUSDT
 */
correlatedSymbol?: string;
};

export type AnalyzeForexParams = {
/**
 * Yahoo Finance 品种，如 EURUSD=X
 */
symbol: string;
timeframe?: string;
/**
 * 用于 SMT 背离的 Yahoo 品种，如 GBPUSD=X
 */
correlatedSymbol?: string;
};

