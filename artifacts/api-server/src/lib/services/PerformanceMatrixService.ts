import { db } from "@workspace/db";
import { trades, performanceMatrix } from "@workspace/db/schema";
import { eq, and, desc, sql } from "drizzle-orm";

export interface PerformanceMetrics {
  win_rate: number;
  sharpe_ratio: number;
  profit_factor: number;
  avg_win: number;
  avg_loss: number;
  max_drawdown: number;
}

export class PerformanceMatrixService {
  /**
   * 根据交易记录列表计算绩效指标。
   */
  calculateMetrics(tradeList: any[]): PerformanceMetrics {
    if (!tradeList || tradeList.length === 0) {
      return {
        win_rate: 0,
        sharpe_ratio: 0,
        profit_factor: 0,
        avg_win: 0,
        avg_loss: 0,
        max_drawdown: 0,
      };
    }

    const closedTrades = tradeList.filter((t) => t.outcome != null);

    if (closedTrades.length === 0) {
      return {
        win_rate: 0,
        sharpe_ratio: 0,
        profit_factor: 0,
        avg_win: 0,
        avg_loss: 0,
        max_drawdown: 0,
      };
    }

    // 胜率
    const wins = closedTrades.filter((t) => {
      const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
      return outcome?.win === true;
    }).length;
    const losses = closedTrades.filter((t) => {
      const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
      return outcome?.win === false;
    }).length;
    const win_rate = closedTrades.length > 0 ? wins / closedTrades.length : 0;

    // 盈亏提取
    const pnls: number[] = closedTrades.map((t) => {
      const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
      return parseFloat(outcome?.pnl ?? "0");
    });

    const winPnls = closedTrades
      .filter((t) => {
        const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
        return outcome?.win === true;
      })
      .map((t) => {
        const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
        return parseFloat(outcome?.pnl ?? "0");
      });

    const lossPnls = closedTrades
      .filter((t) => {
        const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
        return outcome?.win === false;
      })
      .map((t) => {
        const outcome = typeof t.outcome === "string" ? JSON.parse(t.outcome) : t.outcome;
        return Math.abs(parseFloat(outcome?.pnl ?? "0"));
      });

    // 平均盈利 / 平均亏损
    const avg_win = winPnls.length > 0 ? winPnls.reduce((a, b) => a + b, 0) / winPnls.length : 0;
    const avg_loss =
      lossPnls.length > 0 ? lossPnls.reduce((a, b) => a + b, 0) / lossPnls.length : 0;
    const profit_factor = avg_loss > 0 ? avg_win / avg_loss : avg_win > 0 ? 999 : 0;

    // 夏普比率（简化版）
    const mean = pnls.reduce((a, b) => a + b, 0) / pnls.length;
    const variance =
      pnls.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / pnls.length;
    const stdDev = Math.sqrt(variance);
    const sharpe_ratio = stdDev > 0 ? mean / stdDev : 0;

    // 最大回撤
    let peak = 0;
    let max_drawdown = 0;
    let cumulativePnl = 0;
    for (const pnl of pnls) {
      cumulativePnl += pnl;
      if (cumulativePnl > peak) peak = cumulativePnl;
      if (peak > 0) {
        const drawdown = (peak - cumulativePnl) / peak;
        if (drawdown > max_drawdown) max_drawdown = drawdown;
      }
    }

    return {
      win_rate: Math.round(win_rate * 10000) / 10000,
      sharpe_ratio: Math.round(sharpe_ratio * 10000) / 10000,
      profit_factor: Math.round(profit_factor * 100) / 100,
      avg_win: Math.round(avg_win * 100) / 100,
      avg_loss: Math.round(avg_loss * 100) / 100,
      max_drawdown: Math.round(max_drawdown * 10000) / 10000,
    };
  }

  /**
   * 为特定维度组合更新（或插入）绩效矩阵行。
   */
  async updateMatrixForCombination(
    assetClass: string,
    symbol: string,
    setupType: string,
    setupSubtype: string,
    timeframeCascade: string,
    marketRegime: string,
    sessionContext: string
  ): Promise<void> {
    // 拉取匹配该组合的全部交易
    const matchingTrades = await db
      .select()
      .from(trades)
      .where(
        and(
          eq(trades.asset_class, assetClass),
          eq(trades.symbol, symbol),
          eq(trades.setup_type, setupType),
          eq(trades.setup_subtype, setupSubtype)
        )
      );

    // 进一步按 JSONB 字段过滤
    const filtered = matchingTrades.filter((t) => {
      const ctx = t.analysis_context as any;
      const tfCascade = `${ctx?.timeframe_cascade?.macro ?? ""}_${ctx?.timeframe_cascade?.intermediate ?? ""}_${ctx?.timeframe_cascade?.execution ?? ""}`;
      const regime = ctx?.market_regime ?? "";
      const session = ctx?.session_context ?? "";

      const tfMatch = !timeframeCascade || tfCascade === timeframeCascade;
      const regimeMatch = !marketRegime || regime === marketRegime;
      const sessionMatch = !sessionContext || session === sessionContext;

      return tfMatch && regimeMatch && sessionMatch;
    });

    if (filtered.length < 5) {
      // 至少需要 5 笔交易才有意义的矩阵条目
      return;
    }

    const metrics = this.calculateMetrics(filtered);

    // 检查该组合是否已存在行
    const existing = await db
      .select()
      .from(performanceMatrix)
      .where(
        and(
          eq(performanceMatrix.asset_class, assetClass),
          eq(performanceMatrix.symbol, symbol),
          eq(performanceMatrix.setup_type, setupType),
          eq(performanceMatrix.setup_subtype, setupSubtype),
          eq(performanceMatrix.timeframe_cascade, timeframeCascade),
          eq(performanceMatrix.market_regime, marketRegime),
          eq(performanceMatrix.session_context, sessionContext)
        )
      )
      .limit(1);

    const matrixData = {
      asset_class: assetClass,
      symbol,
      setup_type: setupType,
      setup_subtype: setupSubtype,
      timeframe_cascade: timeframeCascade,
      market_regime: marketRegime,
      session_context: sessionContext,
      win_rate: metrics.win_rate.toString(),
      sharpe_ratio: metrics.sharpe_ratio.toString(),
      profit_factor: metrics.profit_factor.toString(),
      avg_win: metrics.avg_win.toString(),
      avg_loss: metrics.avg_loss.toString(),
      max_drawdown: metrics.max_drawdown.toString(),
      trials: filtered.length,
      is_significant: filtered.length >= 20,
      last_calculated: new Date(),
    };

    if (existing.length > 0) {
      await db
        .update(performanceMatrix)
        .set(matrixData)
        .where(eq(performanceMatrix.id, existing[0].id));
    } else {
      await db.insert(performanceMatrix).values(matrixData);
    }
  }

  /**
   * 根据全部交易重新计算整个绩效矩阵。
   */
  async rebuildFullMatrix(): Promise<number> {
    const allTrades = await db.select().from(trades);
    const combos = new Map<string, any[]>();

    // 按维度组合对交易分组
    for (const t of allTrades) {
      const ctx = t.analysis_context as any;
      const tfCascade = `${ctx?.timeframe_cascade?.macro ?? ""}_${ctx?.timeframe_cascade?.intermediate ?? ""}_${ctx?.timeframe_cascade?.execution ?? ""}`;
      const regime = ctx?.market_regime ?? "UNKNOWN";
      const session = ctx?.session_context ?? "UNKNOWN";

      const key = `${t.asset_class}|${t.symbol}|${t.setup_type}|${t.setup_subtype}|${tfCascade}|${regime}|${session}`;

      if (!combos.has(key)) combos.set(key, []);
      combos.get(key)!.push(t);
    }

    let count = 0;
    for (const [key, tradeList] of combos) {
      const [assetClass, symbol, setupType, setupSubtype, tfCascade, regime, session] =
        key.split("|");

      if (tradeList.length < 5) continue;

      const metrics = this.calculateMetrics(tradeList);

      const existing = await db
        .select()
        .from(performanceMatrix)
        .where(
          and(
            eq(performanceMatrix.asset_class, assetClass),
            eq(performanceMatrix.symbol, symbol),
            eq(performanceMatrix.setup_type, setupType),
            eq(performanceMatrix.setup_subtype, setupSubtype),
            eq(performanceMatrix.timeframe_cascade, tfCascade),
            eq(performanceMatrix.market_regime, regime),
            eq(performanceMatrix.session_context, session)
          )
        )
        .limit(1);

      const matrixData = {
        asset_class: assetClass,
        symbol,
        setup_type: setupType,
        setup_subtype: setupSubtype,
        timeframe_cascade: tfCascade,
        market_regime: regime,
        session_context: session,
        win_rate: metrics.win_rate.toString(),
        sharpe_ratio: metrics.sharpe_ratio.toString(),
        profit_factor: metrics.profit_factor.toString(),
        avg_win: metrics.avg_win.toString(),
        avg_loss: metrics.avg_loss.toString(),
        max_drawdown: metrics.max_drawdown.toString(),
        trials: tradeList.length,
        is_significant: tradeList.length >= 20,
        last_calculated: new Date(),
      };

      if (existing.length > 0) {
        await db
          .update(performanceMatrix)
          .set(matrixData)
          .where(eq(performanceMatrix.id, existing[0].id));
      } else {
        await db.insert(performanceMatrix).values(matrixData);
      }

      count++;
    }

    return count;
  }

  /**
   * 获取某资产类别中表现最好的形态，按夏普比率排序。
   */
  async getTopSetupsByAsset(assetClass: string, limit = 10) {
    return db
      .select()
      .from(performanceMatrix)
      .where(eq(performanceMatrix.asset_class, assetClass))
      .orderBy(desc(performanceMatrix.sharpe_ratio))
      .limit(limit);
  }

  /**
   * 获取矩阵全部行，支持可选筛选条件。
   */
  async queryMatrix(filters: { asset?: string; detailed?: boolean; limit?: number }) {
    const conditions = [];

    if (filters.asset && filters.asset !== "ALL") {
      conditions.push(eq(performanceMatrix.asset_class, filters.asset));
    }

    const query = db.select().from(performanceMatrix).$dynamic();

    if (conditions.length > 0) {
      query.where(and(...conditions));
    }

    return query
      .orderBy(desc(performanceMatrix.sharpe_ratio))
      .limit(filters.limit ?? (filters.detailed ? 100 : 10));
  }

  /**
   * 获取低于最低夏普阈值的表现不佳形态。
   */
  async getUnderperformingSetups(minSharpe = 1.0) {
    return db
      .select()
      .from(performanceMatrix)
      .where(
        sql`${performanceMatrix.sharpe_ratio}::numeric < ${minSharpe}`
      );
  }
}
