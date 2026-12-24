/**
 * AI 分析自进化交易系统 —— 研究编排入口。
 *
 * 闭环：
 *   已收盘 K 线 → SMC 报告 → 脚本候选 → AI 判断 → 有界参数更新 → 重新计算候选
 *   → 确定性风控 → 模拟盘挂单/保护单 → 成交平仓 → 自动复盘 → 经验卡 → 下一版参数
 *
 * 用法：
 *   pnpm run research:backtest -- --stride 10
 *   pnpm run research:analyze
 *   pnpm run research:status
 */
import fs from "node:fs";
import path from "node:path";
import { buildReport } from "../../artifacts/api-server/src/lib/smc/report.js";
import type { Candle } from "../../artifacts/api-server/src/lib/smc/types.js";
import {
  appendCard,
  cycleFromReport,
  defaultCardsDir,
  experienceSummary,
  loadCards,
  type Cycle,
} from "./cards.js";
import {
  accountEquity,
  createAccount,
  defaultAccountFile,
  loadAccount,
  saveAccount,
  stepAccount,
} from "./broker.js";
import { decideWithAi, loadLlmConfig } from "./llm.js";
import { calcAtr, DEFAULT_RISK_LIMITS } from "./risk.js";
import { reviewToStrategyPatch, reviewTrade } from "./review.js";
import { buildCandidate, summarizeReport } from "./signals.js";
import { applyStrategyPatch, defaultParams } from "./strategy.js";
import type {
  AiDecision,
  Candidate,
  ExperienceCard,
  PaperAccount,
  SignalStyle,
  StrategyParams,
  TokenUsage,
} from "./types.js";

const DEFAULT_DATA = path.resolve(process.cwd(), "ict-visualizer", "data", "BTCUSDT-5m.json");

interface Dataset {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  dailyCandles?: Candle[];
}

function loadDataset(file: string): Dataset {
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Dataset;
  if (!Array.isArray(raw.candles) || raw.candles.length === 0) {
    throw new Error(`数据文件没有 K 线: ${file}`);
  }
  return raw;
}

function bjTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

function parseArgs(argv: string[]): Map<string, string | boolean> {
  const map = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      map.set(key, next);
      i++;
    } else {
      map.set(key, true);
    }
  }
  return map;
}

export interface BacktestOptions {
  dataFile?: string;
  stride?: number;
  start?: number;
  equity?: number;
  style?: SignalStyle;
  persist?: boolean;
  accountFile?: string;
  cardsDir?: string;
}

export interface BacktestResult {
  symbol: string;
  timeframe: string;
  style: SignalStyle;
  bars: number;
  analysisRounds: number;
  orders: number;
  trades: number;
  wins: number;
  winRate: number;
  totalR: number;
  avgR: number;
  maxDrawdownR: number;
  initialEquity: number;
  finalEquity: number;
  returnPct: number;
  paramsVersion: number;
  finalParams: StrategyParams;
  cards: number;
  experience: ReturnType<typeof experienceSummary>;
  tokenUsage: TokenUsage;
  llmMode: "llm" | "heuristic";
  riskRejections: Record<string, number>;
  paramEvolution: Array<{ version: number; source: string; reason: string; risk: number; minConf: number }>;
  lastDecision: AiDecision | null;
}

/** 顺序重放已收盘 K 线，跑完整自进化闭环 */
export async function runBacktest(options: BacktestOptions = {}): Promise<BacktestResult> {
  const data = loadDataset(options.dataFile ?? DEFAULT_DATA);
  const stride = Math.max(1, options.stride ?? 10);
  const start = Math.max(50, options.start ?? 120);
  const equity = options.equity ?? 100_000;
  const accountFile = options.accountFile ?? defaultAccountFile();
  const cardsDir = options.cardsDir ?? defaultCardsDir();

  const nowSec = Math.floor(Date.now() / 1000);
  const account: PaperAccount = options.persist
    ? (loadAccount(accountFile) ?? createAccount(equity, defaultParams(nowSec), nowSec))
    : createAccount(equity, defaultParams(nowSec), nowSec);
  let params = account.params;
  const cards: ExperienceCard[] = options.persist ? loadCards(cardsDir) : [];
  const llmCfg = loadLlmConfig();
  const style: SignalStyle = options.style ?? "ict";

  const limits = { ...DEFAULT_RISK_LIMITS, equity };
  const paramEvolution: BacktestResult["paramEvolution"] = [];
  let lastVersion = params.version;
  let analysisRounds = 0;
  let totalR = 0;
  let maxDrawdownR = 0;
  let lastDecision: AiDecision | null = null;
  const riskRejections: Record<string, number> = {};

  const trackParams = () => {
    if (params.version !== lastVersion) {
      lastVersion = params.version;
      paramEvolution.push({
        version: params.version,
        source: params.source,
        reason: params.reason.slice(0, 80),
        risk: params.riskMultiplier,
        minConf: params.minConfidence,
      });
    }
  };

  let lastCycle: Cycle = "震荡区间";
  for (let i = start; i + 1 < data.candles.length; i++) {
    const bar = data.candles[i];
    const barSec = Math.floor(bar.time);
    const window = data.candles.slice(Math.max(0, i - 499), i + 1);
    const isAnalysisBar = (i - start) % stride === 0;
    let candidate: Candidate | null = null;
    let decisionReason = "持仓保护单推进";

    if (isAnalysisBar) {
      const report = buildReport(window, data.symbol, "crypto", data.timeframe, {
        dailyCandles: data.dailyCandles,
        correlatedSymbol: data.symbol === "BTCUSDT" ? "ETHUSDT" : "BTCUSDT",
      });
      const atr = calcAtr(window);
      lastCycle = cycleFromReport(report);

      // 1) 脚本候选 → 2) AI 判断 → 3) 有界参数更新 → 4) 用新参数重算候选
      candidate = buildCandidate(report, params, atr, style, window);
      const decision = await decideWithAi(report, candidate, params, cards, lastCycle, llmCfg);
      lastDecision = decision;
      decisionReason = decision.reason;
      analysisRounds++;
      if (decision.usage) {
        account.tokenUsage.promptTokens += decision.usage.promptTokens;
        account.tokenUsage.completionTokens += decision.usage.completionTokens;
        account.tokenUsage.totalTokens += decision.usage.totalTokens;
      }
      params = applyStrategyPatch(params, decision.strategy, barSec, "ai", decision.reason);
      trackParams();
      candidate = decision.verdict === "approve" ? buildCandidate(report, params, atr, style, window) : null;
    }

    // 5) 确定性风控 + 模拟盘推进
    const atr = calcAtr(data.candles.slice(Math.max(0, i - 40), i + 1));
    const out = stepAccount(account, {
      bar,
      symbol: data.symbol,
      timeframe: data.timeframe,
      price: bar.close,
      atr,
      params,
      candidate,
      decisionReason,
      cycle: lastCycle,
      limits,
      nowSec: barSec,
      allowNewOrder: isAnalysisBar,
    });

    for (const rej of out.riskRejections) {
      riskRejections[rej.reason] = (riskRejections[rej.reason] ?? 0) + 1;
    }

    // 6) 自动复盘 → 经验卡 → 复盘驱动参数修订
    for (const trade of out.newTrades) {
      const card = reviewTrade(trade);
      cards.unshift(card);
      if (options.persist) appendCard(card, cardsDir);
      totalR += trade.creditR;
      maxDrawdownR = Math.min(maxDrawdownR, totalR);
      const patch = reviewToStrategyPatch(cards);
      if (patch) {
        const reviewParams = applyStrategyPatch(
          params, patch, barSec, "review", "复盘实绩驱动的参数修订",
        );
        if (reviewParams.version !== params.version) {
          params = reviewParams;
          trackParams();
        }
      }
    }
  }

  if (options.persist) {
    account.params = params;
    saveAccount(account, accountFile);
  }

  const wins = account.trades.filter((t) => t.creditR > 0).length;
  const finalEquity = accountEquity(account, data.candles[data.candles.length - 1].close);
  return {
    symbol: data.symbol,
    timeframe: data.timeframe,
    style,
    bars: data.candles.length,
    analysisRounds,
    orders: account.orders.length + account.trades.length,
    trades: account.trades.length,
    wins,
    winRate: account.trades.length > 0 ? wins / account.trades.length : 0,
    totalR: Number(totalR.toFixed(2)),
    avgR: account.trades.length > 0 ? Number((totalR / account.trades.length).toFixed(3)) : 0,
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    initialEquity: equity,
    finalEquity: Number(finalEquity.toFixed(2)),
    returnPct: Number(((finalEquity / equity - 1) * 100).toFixed(2)),
    paramsVersion: params.version,
    finalParams: params,
    cards: cards.length,
    experience: experienceSummary(cards),
    tokenUsage: account.tokenUsage,
    llmMode: llmCfg ? "llm" : "heuristic",
    riskRejections,
    paramEvolution,
    lastDecision,
  };
}

async function main(): Promise<void> {
  const [cmd = "backtest", ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const dataFile = typeof args.get("data") === "string" ? (args.get("data") as string) : DEFAULT_DATA;

  if (cmd === "backtest") {
    const strideArg = args.get("stride");
    const startArg = args.get("start");
    const equityArg = args.get("equity");
    const styleArg = args.get("style");
    const style: SignalStyle = styleArg === "pa" ? "pa" : "ict";
    const res = await runBacktest({
      dataFile,
      stride: typeof strideArg === "string" ? Number(strideArg) : 10,
      start: typeof startArg === "string" ? Number(startArg) : 120,
      equity: typeof equityArg === "string" ? Number(equityArg) : 100_000,
      style,
      persist: args.get("persist") === true,
    });
    console.log(`=== 自进化研究回测（${res.symbol} ${res.timeframe}，风格: ${res.style}，AI 模式: ${res.llmMode}）===`);
    console.log(`K线 ${res.bars} 根 / 分析 ${res.analysisRounds} 轮 / 挂单 ${res.orders} / 平仓 ${res.trades}`);
    console.log(`胜率 ${(res.winRate * 100).toFixed(1)}% / 累计 ${res.totalR.toFixed(2)}R / 均 ${res.avgR.toFixed(2)}R / 最大回撤 ${res.maxDrawdownR.toFixed(2)}R`);
    console.log(`权益 ${res.initialEquity} → ${res.finalEquity}（${res.returnPct >= 0 ? "+" : ""}${res.returnPct}%）`);
    console.log(`参数 v${res.paramsVersion}: bias=${res.finalParams.bias} risk=${res.finalParams.riskMultiplier} stopAtr=${res.finalParams.stopAtr} minConf=${res.finalParams.minConfidence} source=${res.finalParams.source}`);
    console.log(`经验卡 ${res.cards} 张 / 参数演化 ${res.paramEvolution.length} 次 / token ${res.tokenUsage.totalTokens}`);
    if (Object.keys(res.riskRejections).length > 0) {
      console.log("风控拒绝分布:", JSON.stringify(res.riskRejections));
    }
    if (res.paramEvolution.length > 0) {
      console.log("参数演化轨迹（北京时间）:");
      for (const e of res.paramEvolution.slice(-10)) {
        console.log(`  v${e.version} [${e.source}] risk=${e.risk} minConf=${e.minConf} — ${e.reason}`);
      }
    }
    if (res.lastDecision) {
      console.log(`末轮 AI: ${res.lastDecision.verdict} / ${res.lastDecision.marketState} — ${res.lastDecision.reason}`);
    }
    return;
  }

  if (cmd === "analyze") {
    const data = loadDataset(dataFile);
    const window = data.candles.slice(-500);
    const report = buildReport(window, data.symbol, "crypto", data.timeframe, {
      dailyCandles: data.dailyCandles,
      correlatedSymbol: data.symbol === "BTCUSDT" ? "ETHUSDT" : "BTCUSDT",
    });
    const atr = calcAtr(window);
    const params = defaultParams(Math.floor(window[window.length - 1].time));
    const styleArg = args.get("style");
    const style: SignalStyle = styleArg === "pa" ? "pa" : "ict";
    const candidate = buildCandidate(report, params, atr, style, window);
    const cards = loadCards();
    const cycle = cycleFromReport(report);
    const decision = await decideWithAi(report, candidate, params, cards, cycle);
    const ctx = summarizeReport(report, atr);
    console.log(`=== ${data.symbol} ${data.timeframe} 分析（风格: ${style}，最后 K 线 ${bjTime(ctx.recentBars[ctx.recentBars.length - 1].time)} 北京时间）===`);
    console.log(`现价 ${ctx.price} / ATR ${atr.toFixed(2)} / 结构 ${ctx.structureBias}(${ctx.structurePhase}, ${ctx.structureConfidence.toFixed(2)})`);
    console.log(`日线 ${ctx.dailyBias} / PD ${ctx.pdBias} / SMT ${ctx.smt} / 时段 ${ctx.sessionState}`);
    console.log(`叙事: ${ctx.narrative}`);
    console.log(`候选: ${candidate ? `${candidate.kind} ${candidate.side} ${candidate.setup} entry=${candidate.entry.toFixed(2)} sl=${candidate.sl.toFixed(2)} tp1=${candidate.tp1.toFixed(2)} tp2=${candidate.tp2.toFixed(2)} score=${candidate.score.toFixed(2)} | ${candidate.reason}` : "无（等待扫荡后回踩 OB）"}`);
    if (candidate) console.log(`证据: ${candidate.evidence.join(" | ")}`);
    console.log(`AI[${decision.source}]: ${decision.verdict} / ${decision.marketState} — ${decision.reason}`);
    return;
  }

  if (cmd === "status") {
    const account = loadAccount();
    const cards = loadCards();
    if (!account) {
      console.log("暂无本地模拟账户（运行 research:backtest -- --persist 生成）");
      return;
    }
    const stat = experienceSummary(cards);
    console.log(`=== 模拟盘账本（更新于 ${bjTime(account.updatedAt)} 北京时间）===`);
    console.log(`参数 v${account.params.version} [${account.params.source}]: bias=${account.params.bias} risk=${account.params.riskMultiplier} minConf=${account.params.minConfidence}`);
    console.log(`成交 ${account.trades.length} 笔 / 挂单 ${account.orders.length} / 持仓 ${account.positions.length} / 经验卡 ${cards.length} 张`);
    console.log(`经验统计: 胜率 ${(stat.winRate * 100).toFixed(1)}% / 均净 R ${stat.avgNetR.toFixed(2)} / 均费耗 R ${stat.avgCostR.toFixed(3)}`);
    console.log(`token 累计: ${account.tokenUsage.totalTokens}`);
    return;
  }

  throw new Error(`未知命令: ${cmd}（可用: backtest / analyze / status）`);
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith("runner.ts")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
