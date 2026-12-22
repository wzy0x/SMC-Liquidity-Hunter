import { Router, type IRouter } from "express";
import { TradeLedgerService } from "../lib/services/TradeLedgerService.js";
import { PerformanceMatrixService } from "../lib/services/PerformanceMatrixService.js";
import {
  ExecutionManager,
  MockBrokerAdapter,
} from "../lib/execution/BrokerAbstraction.js";
import { AlpacaAdapter } from "../lib/execution/AlpacaAdapter.js";
import { SignalGenerator } from "../lib/services/SignalGenerator.js";
import { fetchBinanceCandles } from "../lib/fetchers/binance.js";
import { fetchYahooCandles } from "../lib/fetchers/yahoo.js";
import { buildReport } from "../lib/smc/report.js";

const router: IRouter = Router();
const ledgerService = new TradeLedgerService();
const matrixService = new PerformanceMatrixService();
// 选择券商：设置了凭证则用 Alpaca 模拟盘，否则用模拟券商。
// 这在模块加载时求值一次 —— 设置密钥后需要重启服务。
const brokerAdapter =
  process.env.ALPACA_API_KEY_ID && process.env.ALPACA_API_SECRET_KEY
    ? new AlpacaAdapter()
    : new MockBrokerAdapter();
const executionManager = new ExecutionManager(brokerAdapter, "REVIEW");
const signalGenerator = new SignalGenerator();

// 是否配置了 Postgres 数据库。为 false 时，只读的台账与绩效矩阵接口
// 返回空结构（前端显示"暂无数据"的空状态）而不是抛 500。
// 这让分析页在没有数据库时也能演示 —— SMC 引擎、AI 智能体、图表都不依赖 DB。
const dbConfigured = !!process.env.DATABASE_URL;

// ─── GET /api/ledger —— 查询信号 ──────────────────────────────────────────────

router.get("/ledger", async (req, res) => {
  if (!dbConfigured) {
    res.json({ signals: [], metrics: matrixService.calculateMetrics([]) });
    return;
  }
  try {
    const { asset, setup, symbol, mode, limit } = req.query;

    const signals = await ledgerService.querySignals({
      asset: asset as string | undefined,
      setup: setup as string | undefined,
      symbol: symbol as string | undefined,
      mode: mode as string | undefined,
      limit: limit ? parseInt(limit as string) : 50,
    });

    // 计算汇总指标
    const metrics = matrixService.calculateMetrics(signals);

    res.json({ signals, metrics });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/ledger/pending —— 等待结果的信号 ────────────────────────────────

router.get("/ledger/pending", async (_req, res) => {
  if (!dbConfigured) {
    res.json({ signals: [] });
    return;
  }
  try {
    const signals = await ledgerService.getPendingSignals();
    res.json({ signals });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/performance-matrix —— 矩阵数据 ──────────────────────────────────

router.get("/performance-matrix", async (req, res) => {
  if (!dbConfigured) {
    res.json([]);
    return;
  }
  try {
    const { asset, detailed } = req.query;

    const matrix = await matrixService.queryMatrix({
      asset: asset as string | undefined,
      detailed: detailed === "true",
    });

    res.json(matrix);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── POST /api/signals/generate —— 从实时 SMC 分析生成信号 ────────────────────

router.post("/signals/generate", async (req, res) => {
  try {
    const { symbol, market, timeframe, style } = req.body;

    if (!symbol || !market) {
      res.status(400).json({ error: "symbol and market are required" });
      return;
    }

    const tf = timeframe || "1h";
    const mkt = market as "crypto" | "forex";

    // 拉取实时 K 线
    const candles =
      mkt === "crypto"
        ? await fetchBinanceCandles(symbol as string, tf)
        : await fetchYahooCandles(symbol as string, tf);

    // 运行 SMC 分析
    const report = buildReport(candles, symbol as string, mkt, tf);

    // 生成信号
    const signal = signalGenerator.generateFromReport(report, mkt, {
      source: "API_GENERATED",
    });

    if (!signal) {
      res.json({ signals: [], message: "No valid trade setup detected" });
      return;
    }

    // 写入台账 —— 尽力而为。若未配置 DB（无 Postgres 的演示），
    // 仍返回生成的信号以便界面展示。
    if (dbConfigured) {
      try {
        await ledgerService.logSignal(signal, "REVIEW");
      } catch (logErr) {
        req.log.warn({ err: logErr }, "ledger logging failed — returning signal anyway");
      }
    }

    res.json({ signals: [signal] });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── POST /api/signals/execute —— 通过券商执行信号 ────────────────────────────
// 使用服务端当前的执行模式（由 POST /api/broker/mode 设置）。
// 不接受请求体里的 mode —— 防止任意调用方悄悄把服务端切到 LIVE 模式。

router.post("/signals/execute", async (req, res) => {
  try {
    const { signal } = req.body;

    if (!signal) {
      res.status(400).json({ error: "signal is required" });
      return;
    }

    const result = await executionManager.executeSignal(signal);

    // 写入台账
    await ledgerService.logSignal(
      signal,
      executionManager.getMode(),
      result.order_id
    );

    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── POST /api/broker/mode —— 设置执行模式 ──────────────────────────────────
// 切到 LIVE 需要 { confirm: "LIVE" } 作为刻意的摩擦力。
// 切回 REVIEW 始终立即生效（紧急刹车路径）。

router.post("/broker/mode", (req, res) => {
  try {
    const { mode, confirm } = req.body as {
      mode?: string;
      confirm?: string;
    };

    if (!mode || (mode !== "REVIEW" && mode !== "LIVE")) {
      res.status(400).json({ error: "mode must be REVIEW or LIVE" });
      return;
    }

    if (mode === "LIVE") {
      if (confirm !== "LIVE") {
        res.status(400).json({
          error: "Switching to LIVE requires { confirm: \"LIVE\" } in the request body",
        });
        return;
      }
    }

    executionManager.setMode(mode);
    res.json({ mode: executionManager.getMode() });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/broker/status —— 券商连接 + 模式状态 ──────────────────────────

router.get("/broker/status", (_req, res) => {
  try {
    const broker = executionManager.getBroker();
    res.json({
      broker_name: broker.name,
      is_ready: broker.isReady,
      mode: executionManager.getMode(),
      is_paper: true, // hardcoded — AlpacaAdapter is paper-only
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/account —— 券商账户状态 ────────────────────────────────────────

router.get("/account", async (_req, res) => {
  try {
    const status = await executionManager.getAccountStatus();
    res.json(status);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ─── POST /api/performance-matrix/rebuild —— 触发全量矩阵重建 ────────────────

router.post("/performance-matrix/rebuild", async (_req, res) => {
  try {
    const count = await matrixService.rebuildFullMatrix();
    res.json({ message: `Performance matrix rebuilt`, combinations: count });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
