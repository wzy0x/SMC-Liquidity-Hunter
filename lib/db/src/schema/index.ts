import {
  pgTable,
  uuid,
  varchar,
  decimal,
  integer,
  boolean,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

// ═══════════════════════════════════════════════════════════
// 交易台账表
// ═══════════════════════════════════════════════════════════

export const trades = pgTable(
  "trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),

    // 资产标识
    asset_class: varchar("asset_class", { length: 20 }).notNull(), // STOCK | FOREX | CRYPTO
    symbol: varchar("symbol", { length: 20 }).notNull(),

    // 形态标识（多维）
    setup_type: varchar("setup_type", { length: 50 }).notNull(),
    setup_subtype: varchar("setup_subtype", { length: 50 }).notNull(),

    // 入场/离场
    entry_price: decimal("entry_price", { precision: 20, scale: 8 }).notNull(),
    stop_loss: decimal("stop_loss", { precision: 20, scale: 8 }).notNull(),
    take_profit: decimal("take_profit", { precision: 20, scale: 8 }).notNull(),
    confidence_score: integer("confidence_score").notNull(),

    // 上下文（jsonb，便于灵活查询）
    analysis_context: jsonb("analysis_context").notNull().$type<{
      timeframe_cascade: { macro: string; intermediate: string; execution: string };
      market_regime: string;
      session_context: string;
      htf_bias: string;
      confluence_factors: Record<string, boolean>;
    }>(),

    // 信号时的参数
    parameter_snapshot: jsonb("parameter_snapshot").notNull().$type<Record<string, any>>(),

    // 执行
    execution_mode: varchar("execution_mode", { length: 10 }).notNull().default("REVIEW"), // REVIEW | LIVE
    order_id: varchar("order_id", { length: 100 }),

    // 结果（交易平仓后填入）
    outcome: jsonb("outcome").$type<{
      actual_entry_price: number;
      actual_exit_price: number;
      pnl: number;
      pnl_percent: number;
      win: boolean;
      exit_reason: string;
      bars_to_exit: number;
      closed_at?: string;
    }>(),

    // 推理依据
    rationale: jsonb("rationale").$type<{
      structure_confluence: string;
      liquidity_quality: string;
      session_context_reason?: string;
    }>(),

    // 形态质量
    structure_confluence: integer("structure_confluence").default(0),
    liquidity_quality: integer("liquidity_quality").default(0),
    confluence_count: integer("confluence_count").default(0),

    // 风险
    risk_reward_ratio: decimal("risk_reward_ratio", { precision: 8, scale: 4 }),

    // 时间戳
    signal_timestamp: timestamp("signal_timestamp").notNull().defaultNow(),
    created_at: timestamp("created_at").notNull().defaultNow(),
    closed_at: timestamp("closed_at"),
  },
  (table) => ({
    idxAssetSetup: index("idx_trades_asset_setup").on(
      table.asset_class,
      table.setup_type
    ),
    idxSymbolSetup: index("idx_trades_symbol_setup").on(
      table.symbol,
      table.setup_type
    ),
    idxExecutionMode: index("idx_trades_execution_mode").on(
      table.execution_mode
    ),
    idxCreatedAt: index("idx_trades_created_at").on(table.created_at),
    idxAssetClass: index("idx_trades_asset_class").on(table.asset_class),
  })
);

export const insertTradeSchema = createInsertSchema(trades).omit({
  id: true,
  created_at: true,
});
export type InsertTrade = typeof trades.$inferInsert;
export type Trade = typeof trades.$inferSelect;

// ═══════════════════════════════════════════════════════════
// 绩效矩阵表（按维度组合预计算的指标）
// ═══════════════════════════════════════════════════════════

export const performanceMatrix = pgTable(
  "performance_matrix",
  {
    id: uuid("id").primaryKey().defaultRandom(),

    // 维度（组合键）
    asset_class: varchar("asset_class", { length: 20 }).notNull(),
    symbol: varchar("symbol", { length: 20 }).notNull(),
    setup_type: varchar("setup_type", { length: 50 }).notNull(),
    setup_subtype: varchar("setup_subtype", { length: 50 }).notNull(),
    timeframe_cascade: varchar("timeframe_cascade", { length: 50 }).notNull(),
    market_regime: varchar("market_regime", { length: 50 }).notNull(),
    session_context: varchar("session_context", { length: 50 }).notNull(),

    // 指标
    win_rate: decimal("win_rate", { precision: 5, scale: 4 }).notNull(),
    sharpe_ratio: decimal("sharpe_ratio", { precision: 8, scale: 4 }).notNull(),
    profit_factor: decimal("profit_factor", { precision: 8, scale: 4 }).notNull(),
    avg_win: decimal("avg_win", { precision: 16, scale: 4 }).notNull().default("0"),
    avg_loss: decimal("avg_loss", { precision: 16, scale: 4 }).notNull().default("0"),
    max_drawdown: decimal("max_drawdown", { precision: 5, scale: 4 }).notNull().default("0"),
    trials: integer("trials").notNull().default(0),
    is_significant: boolean("is_significant").notNull().default(false),

    // 该组合的最佳参数
    parameters: jsonb("parameters").$type<Record<string, any>>(),

    // 元信息
    last_calculated: timestamp("last_calculated").notNull().defaultNow(),
    last_optimized: timestamp("last_optimized"),
  },
  (table) => ({
    // 维度组合唯一约束
    idxDimensionUnique: uniqueIndex("idx_perf_matrix_dimensions").on(
      table.asset_class,
      table.symbol,
      table.setup_type,
      table.setup_subtype,
      table.timeframe_cascade,
      table.market_regime,
      table.session_context
    ),
    idxSignificant: index("idx_perf_matrix_significant").on(
      table.is_significant,
      table.sharpe_ratio
    ),
    idxAssetClass: index("idx_perf_matrix_asset").on(table.asset_class),
    idxSetupType: index("idx_perf_matrix_setup").on(table.setup_type),
    idxSharpe: index("idx_perf_matrix_sharpe").on(table.sharpe_ratio),
  })
);

export const insertPerformanceMatrixSchema = createInsertSchema(
  performanceMatrix
).omit({ id: true, last_calculated: true });
export type InsertPerformanceMatrix = typeof performanceMatrix.$inferInsert;
export type PerformanceMatrixRow = typeof performanceMatrix.$inferSelect;
