import type { Candle, SmcReport } from "../smc/types.js";
import { analyzeFVG } from "../smc/fvg.js";
import { analyzeOrderBlocks } from "../smc/order-blocks.js";
import { analyzeStructure } from "../smc/structure.js";
import { analyzeLiquidity } from "../smc/liquidity.js";
import { analyzePdArray } from "../smc/pd-array.js";
import { analyzeDailyBias } from "../smc/daily-bias.js";
import { buildReport } from "../smc/report.js";
import { fetchYahooCandles } from "../fetchers/yahoo.js";
import {
  SignalGenerator,
  type UnifiedTradeSignal,
  AssetClass,
  SetupType,
  SetupSubtype,
} from "../services/SignalGenerator.js";
import { TradeLedgerService } from "../services/TradeLedgerService.js";
import { PerformanceMatrixService } from "../services/PerformanceMatrixService.js";

// ─── 类型 ───

export interface BacktestConfig {
  assetClass: AssetClass;
  symbol: string;         // Yahoo symbol (e.g. "AAPL", "EURUSD=X", "BTC-USD")
  displaySymbol: string;  // Display symbol (e.g. "AAPL", "EURUSD", "BTCUSDT")
  timeframe: string;      // "1h", "4h", "1d" etc.
}

export interface BacktestResult {
  signals: UnifiedTradeSignal[];
  metrics: {
    win_rate: number;
    sharpe_ratio: number;
    profit_factor: number;
    avg_win: number;
    avg_loss: number;
    max_drawdown: number;
    total_signals: number;
    winning_signals: number;
    losing_signals: number;
  };
  candleCount: number;
}

// ─── Yahoo 品种辅助函数 ───

function toYahooSymbol(symbol: string, assetClass: AssetClass): string {
  switch (assetClass) {
    case AssetClass.CRYPTO:
      return symbol.endsWith("-USD") ? symbol : `${symbol.replace(/USDT$/i, "")}-USD`;
    case AssetClass.FOREX:
      return symbol.endsWith("=X") ? symbol : `${symbol}=X`;
    case AssetClass.STOCK:
      return symbol; // AAPL, MSFT, etc.
    default:
      return symbol;
  }
}

// ─── 市场类型辅助函数 ───

function toMarket(assetClass: AssetClass): "crypto" | "forex" {
  return assetClass === AssetClass.CRYPTO ? "crypto" : "forex";
}

// ─── 回测运行器 ───

export class BacktestRunner {
  private signalGenerator: SignalGenerator;
  private ledgerService: TradeLedgerService;
  private matrixService: PerformanceMatrixService;

  constructor() {
    this.signalGenerator = new SignalGenerator();
    this.ledgerService = new TradeLedgerService();
    this.matrixService = new PerformanceMatrixService();
  }

  /**
   * 从 Yahoo Finance 拉取真实历史 K 线。
   */
  async fetchHistoricalData(
    symbol: string,
    assetClass: AssetClass,
    timeframe: string
  ): Promise<Candle[]> {
    const yahooSymbol = toYahooSymbol(symbol, assetClass);
    console.log(`   Fetching ${yahooSymbol} ${timeframe} from Yahoo Finance...`);
    const candles = await fetchYahooCandles(yahooSymbol, timeframe);
    console.log(`   Got ${candles.length} candles`);
    return candles;
  }

  /**
   * 在真实历史数据上运行回测。
   *
   * 策略：
   *  1. 从 Yahoo Finance 拉取全部历史 K 线
   *  2. 对数据的每个滑动窗口，假装我们正处于那个时间点，运行 SMC 引擎
   *  3. 根据每个窗口检测到的形态生成信号
   *  4. 用窗口之后出现的 K 线模拟结果
   *  5. 把所有内容记入交易台账
   */
  async runBacktest(config: BacktestConfig): Promise<BacktestResult> {
    const candles = await this.fetchHistoricalData(
      config.symbol,
      config.assetClass,
      config.timeframe
    );

    if (candles.length < 60) {
      console.log(`   ⚠️  Only ${candles.length} candles — need at least 60 for backtest`);
      return {
        signals: [],
        metrics: { win_rate: 0, sharpe_ratio: 0, profit_factor: 0, avg_win: 0, avg_loss: 0, max_drawdown: 0, total_signals: 0, winning_signals: 0, losing_signals: 0 },
        candleCount: candles.length,
      };
    }

    const signals: UnifiedTradeSignal[] = [];
    const windowSize = 200; // candles per SMC analysis window
    const futureBarsNeeded = 20; // bars needed after setup for outcome
    const stepSize = 20; // advance window by this many candles each step

    const market = toMarket(config.assetClass);
    const totalWindows = Math.floor((candles.length - windowSize - futureBarsNeeded) / stepSize);

    console.log(`   Running ${totalWindows} analysis windows...`);

    let windowCount = 0;
    for (let i = 0; i <= candles.length - windowSize - futureBarsNeeded; i += stepSize) {
      windowCount++;
      const window = candles.slice(i, i + windowSize);
      const futureBars = candles.slice(i + windowSize, i + windowSize + futureBarsNeeded);

      // ── 在这个窗口上运行 SMC 引擎 ──
      const report = buildReport(
        window,
        config.displaySymbol,
        market,
        config.timeframe,
        { dailyCandles: window.slice(-60) }
      );

      // ── 根据报告生成信号 ──
      const signal = this.signalGenerator.generateFromReport(report, market, {
        source: "BACKTEST",
      });

      if (!signal) continue;

      // ── 用后续柱模拟结果 ──
      const entryPrice = signal.entry_price;
      const stopLoss = signal.stop_loss;
      const takeProfit = signal.take_profit;
      let outcome: typeof signal.outcome = undefined;

      // 判断方向：take_profit > entry_price 即为做多
      const isLong = takeProfit > entryPrice;

      for (let j = 0; j < futureBars.length; j++) {
        const bar = futureBars[j];

        if (isLong) {
          if (bar.low <= stopLoss) {
            outcome = {
              actual_entry_price: entryPrice,
              actual_exit_price: stopLoss,
              pnl: stopLoss - entryPrice,
              pnl_percent: ((stopLoss - entryPrice) / entryPrice) * 100,
              win: false,
              exit_reason: "SL_HIT",
              bars_to_exit: j + 1,
              closed_at: new Date(bar.time * 1000).toISOString(),
            };
            break;
          }
          if (bar.high >= takeProfit) {
            outcome = {
              actual_entry_price: entryPrice,
              actual_exit_price: takeProfit,
              pnl: takeProfit - entryPrice,
              pnl_percent: ((takeProfit - entryPrice) / entryPrice) * 100,
              win: true,
              exit_reason: "TP_HIT",
              bars_to_exit: j + 1,
              closed_at: new Date(bar.time * 1000).toISOString(),
            };
            break;
          }
        } else {
          // 做空：stop_loss 在入场价上方，take_profit 在下方
          if (bar.high >= stopLoss) {
            outcome = {
              actual_entry_price: entryPrice,
              actual_exit_price: stopLoss,
              pnl: entryPrice - stopLoss,
              pnl_percent: ((entryPrice - stopLoss) / entryPrice) * 100,
              win: false,
              exit_reason: "SL_HIT",
              bars_to_exit: j + 1,
              closed_at: new Date(bar.time * 1000).toISOString(),
            };
            break;
          }
          if (bar.low <= takeProfit) {
            outcome = {
              actual_entry_price: entryPrice,
              actual_exit_price: takeProfit,
              pnl: entryPrice - takeProfit,
              pnl_percent: ((entryPrice - takeProfit) / entryPrice) * 100,
              win: true,
              exit_reason: "TP_HIT",
              bars_to_exit: j + 1,
              closed_at: new Date(bar.time * 1000).toISOString(),
            };
            break;
          }
        }
      }

      // 若既未触及止损也未触及止盈，使用最后一根柱的收盘价
      if (!outcome) {
        const lastBar = futureBars[futureBars.length - 1];
        const pnl = isLong ? lastBar.close - entryPrice : entryPrice - lastBar.close;
        outcome = {
          actual_entry_price: entryPrice,
          actual_exit_price: lastBar.close,
          pnl,
          pnl_percent: (pnl / entryPrice) * 100,
          win: pnl > 0,
          exit_reason: "TIMEOUT",
          bars_to_exit: futureBars.length,
          closed_at: new Date(lastBar.time * 1000).toISOString(),
        };
      }

      signal.outcome = outcome;
      signals.push(signal);
    }

    // ── 记录全部信号 ──
    console.log(`   Logging ${signals.length} signals to ledger...`);
    for (const signal of signals) {
      await this.ledgerService.logSignal(signal, "REVIEW");
    }

    // ── 计算指标 ──
    const winningSignals = signals.filter((s) => s.outcome?.win).length;
    const losingSignals = signals.filter((s) => s.outcome && !s.outcome.win).length;
    const metrics = this.matrixService.calculateMetrics(
      signals.map((s) => ({ outcome: s.outcome }))
    );

    return {
      signals,
      metrics: {
        ...metrics,
        total_signals: signals.length,
        winning_signals: winningSignals,
        losing_signals: losingSignals,
      },
      candleCount: candles.length,
    };
  }

  /**
   * 跨多资产/多周期运行回测并重建矩阵。
   */
  async runMultiAssetBacktest(
    testCases: BacktestConfig[]
  ): Promise<Map<string, BacktestResult>> {
    const results = new Map<string, BacktestResult>();

    for (const config of testCases) {
      console.log(`\n📊 ${config.displaySymbol} (${config.assetClass}) @ ${config.timeframe}`);
      try {
        const result = await this.runBacktest(config);
        results.set(`${config.displaySymbol}_${config.timeframe}`, result);

        console.log(`   ✅ ${result.signals.length} signals | ` +
          `Win: ${(result.metrics.win_rate * 100).toFixed(1)}% | ` +
          `Sharpe: ${result.metrics.sharpe_ratio.toFixed(2)} | ` +
          `PF: ${result.metrics.profit_factor.toFixed(2)} | ` +
          `${result.candleCount} candles`);
      } catch (err: any) {
        console.log(`   ❌ Failed: ${err.message}`);
      }
    }

    return results;
  }
}
