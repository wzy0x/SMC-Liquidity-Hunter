/**
 * AI 分析自进化交易系统 —— 核心数据契约
 *
 * 设计参考 wtiaw/self-evolving-trader 的闭环思路，但分析层完全复用本仓库的
 * SMC/ICT 引擎（artifacts/api-server/src/lib/smc），不拷贝参考项目代码。
 */

export type Bias = "long" | "short" | "both" | "flat";
export type Side = "long" | "short";
export type OrderKind = "limit" | "stop" | "market";
export type AiAction = "hold" | "place_market" | "place_stop" | "place_limit";
/** 信号风格：pa = 参考项目自带 EMA20 基线；ict = 用户自定义 ICT 扫荡→OB 回踩规则 */
export type SignalStyle = "ict" | "pa";
export type SetupType =
  | "pa_ema_pullback" | "pa_breakout"
  | "ict_sweep_retrace" | "ict_sweep_consolidate_reverse"
  | "ob_retest" | "fvg_retest" | "sweep_reversal" | "bos_continuation";
export type MarketState = "trending_up" | "trending_down" | "ranging" | "reversal" | "unknown";
export type DecisionVerdict = "approve" | "veto" | "wait";
export type ParamsSource = "defaults" | "ai" | "review";

/** 可被 AI / 复盘调整的策略参数（全部有界，脚本风控不可绕过） */
export interface StrategyParams {
  version: number;
  bias: Bias;
  riskMultiplier: number;
  entryBufferAtr: number;
  stopAtr: number;
  tp1R: number;
  tp2R: number;
  minRr: number;
  minConfidence: number;
  /** AI 对当前市场判断的置信度 */
  confidence: number;
  /** 有效期（Unix 秒），过期信号不进入下单流程 */
  validUntil: number;
  updatedAt: number;
  source: ParamsSource;
  reason: string;
}

/** AI 或复盘允许提交的策略建议字段（未提供的字段沿用旧值） */
export interface StrategyPatch {
  bias?: Bias;
  riskMultiplier?: number;
  entryBufferAtr?: number;
  stopAtr?: number;
  tp1R?: number;
  tp2R?: number;
  minRr?: number;
  minConfidence?: number;
  confidence?: number;
  validSeconds?: number;
}

/** 脚本基于 SMC 报告生成的确定性候选交易 */
export interface Candidate {
  kind: OrderKind;
  side: Side;
  setup: SetupType;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  /** SMC 结构评分 0..1 */
  score: number;
  reason: string;
  evidence: string[];
  paramsVersion: number;
  candleTime: number;
}

/** AI 对当前市场与候选交易的判断（旧放行式接口，仅保留兼容） */
export interface AiDecision {
  marketState: MarketState;
  verdict: DecisionVerdict;
  reason: string;
  confidence: number;
  strategy?: StrategyPatch;
  usage?: TokenUsage;
  source: "llm" | "heuristic";
  generatedAt: number;
}

/** AI 自主分析后直接给出的订单计划（参考项目：AI 产出 entry / sl / tp1 / tp2） */
export interface AiOrderPlan {
  action: Exclude<AiAction, "hold">;
  setupType: string;
  side: Side;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  reason: string;
  cycle: string;
  upper?: number;
  lower?: number;
  /** 若 AI 采用 ICT 规则，附上对应扫荡/OB 证据 */
  ictEvidence?: string[];
  source: "llm" | "offline_stub";
}

/** AI 分析结果：AI 是决策主体，代码只校验与执行 */
export interface AiAnalysis {
  action: AiAction;
  /** action !== "hold" 且价格已解析时非空 */
  order: AiOrderPlan | null;
  reason: string;
  cycle: string;
  upper?: number;
  lower?: number;
  strategy?: StrategyPatch;
  usage?: TokenUsage;
  source: "llm" | "offline_stub";
  generatedAt: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface RiskLimits {
  equity: number;
  riskPerTradePct: number;
  maxBucketRiskPct: number;
  maxTotalRiskPct: number;
  maxLeverage: number;
  maxConcentrationPct: number;
  /** 币安 USDT-M 永续单边手续费率 0.0004（0.04%），按名义价值 = 保证金 × 杠杆 计算 */
  feeRate: number;
  maxCostR: number;
  minNetRr: number;
}

export interface PositionSize {
  qty: number;
  notional: number;
  riskAmount: number;
  costPrice: number;
  netRr: number;
}

export type OrderStatus = "pending" | "filled" | "cancelled" | "expired";

export interface PaperOrder {
  id: string;
  signalKey: string;
  symbol: string;
  timeframe: string;
  kind: OrderKind;
  side: Side;
  setup: SetupType;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  qty: number;
  paramsVersion: number;
  decisionReason: string;
  /** AI 决策附带的 ICT 结构证据，透传至经验卡 */
  evidence: string[];
  createdAt: number;
  expiresAt: number;
  status: OrderStatus;
  filledAt?: number;
  cancelReason?: string;
}

export interface Position {
  id: string;
  orderId: string;
  symbol: string;
  timeframe: string;
  side: Side;
  setup: SetupType;
  entry: number;
  initialQty: number;
  remainingQty: number;
  sl: number;
  tp1: number;
  tp2: number;
  /** 初始止损距离，用于统一计算 R 倍数 */
  initialRisk: number;
  /** 开仓手续费（名义价值 × 0.04%），按平仓比例分摊到各笔成交 */
  openFee: number;
  tp1Hit: boolean;
  paramsVersion: number;
  openedAt: number;
  decisionReason: string;
  evidence: string[];
}

export interface ClosedTrade {
  id: string;
  orderId: string;
  symbol: string;
  timeframe: string;
  side: Side;
  setup: SetupType;
  entry: number;
  exit: number;
  qty: number;
  outcome: "tp1" | "tp2" | "sl" | "time_stop";
  r: number;
  creditR: number;
  costR: number;
  openedAt: number;
  closedAt: number;
  paramsVersion: number;
  decisionReason: string;
  evidence: string[];
  cycle: string;
}

/** 自动复盘沉淀的经验卡（jsonl 持久化） */
export interface ExperienceCard {
  id: string;
  episode: string;
  cycle: string;
  symbol: string;
  timeframe: string;
  source: "binance_um";
  action: "place_limit" | "place_stop";
  setupType: SetupType;
  side: Side;
  outcome: string;
  r: number;
  creditR: number;
  costR: number;
  quality: number;
  reason: string;
  /** 决策证据（AI 理由 + ICT 扫荡/OB 结构），供下一轮 Prompt 精选加载 */
  evidence: string[];
  zoneText: string;
  after: string;
  decisionTime: number;
  paramsVersion: number;
  reviewSource: "auto_trade_review";
}

export interface PaperAccount {
  cash: number;
  initialEquity: number;
  params: StrategyParams;
  orders: PaperOrder[];
  positions: Position[];
  trades: ClosedTrade[];
  /** 已处理过的信号键，保证恢复/重放时不重复下单 */
  processedSignals: string[];
  tokenUsage: TokenUsage;
  updatedAt: number;
}

export interface StepReport {
  candleTime: number;
  price: number;
  marketState: MarketState;
  verdict: DecisionVerdict;
  paramsVersion: number;
  candidate: Candidate | null;
  filledOrderIds: string[];
  closedTradeIds: string[];
  newCards: number;
  reason: string;
}
