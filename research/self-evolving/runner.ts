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
import { fetchBinanceFuturesCandlesWithLimit } from "../../artifacts/api-server/src/lib/fetchers/binance.js";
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
import { analyzeWithAi, loadLlmConfig, validateAiOrder } from "./llm.js";
import { describeIctContext } from "./ict.js";
import { describePaContext } from "./pa.js";
import { calcAtr, DEFAULT_RISK_LIMITS } from "./risk.js";
import { reviewToStrategyPatch, reviewTrade } from "./review.js";
import { summarizeReport } from "./signals.js";
import { applyStrategyPatch, defaultParams } from "./strategy.js";
import type {
  AiAnalysis,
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

/** 从币安官方归档拉取指定年份的 5m 已收盘 K 线（fapi 优先、归档回退） */
export async function loadYearDataset(symbol = "BTCUSDT", year = new Date().getUTCFullYear()): Promise<Dataset> {
  const sym = symbol.toUpperCase();
  const yearStart = Date.UTC(year, 0, 1) / 1000;
  const nowSec = Math.floor(Date.now() / 1000);
  const days = Math.ceil((nowSec - yearStart) / 86_400) + 2;
  const limit = days * 288 + 100; // 5m 每天 288 根
  const fetched = await fetchBinanceFuturesCandlesWithLimit(sym, "5m", limit);
  const candles = fetched.candles.filter((c) => c.time >= yearStart && c.time <= nowSec);
  if (candles.length === 0) throw new Error(`${year} 年没有可用的 ${sym} 5m K 线`);
  const daily = await fetchBinanceFuturesCandlesWithLimit(sym, "1d", 400);
  const dailyCandles = daily.candles.filter((c) => c.time >= yearStart - 60 * 86_400);
  console.log(`[数据] ${sym} 5m ${year} 年: ${candles.length} 根（${fetched.source}）` +
    ` ${new Date(candles[0].time * 1000).toISOString().slice(0, 16)} → ${new Date(candles[candles.length - 1].time * 1000).toISOString().slice(0, 16)} UTC` +
    `；日线 ${dailyCandles.length} 根`);
  return { symbol: sym, timeframe: "5m", candles, dailyCandles };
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
  skillPath?: string;
  persist?: boolean;
  accountFile?: string;
  cardsDir?: string;
  dataset?: Dataset;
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
  llmMode: "llm" | "offline_stub";
  riskRejections: Record<string, number>;
  aiOrderRejections: Record<string, number>;
  paramEvolution: Array<{ version: number; source: string; reason: string; risk: number; minConf: number }>;
  lastAnalysis: AiAnalysis | null;
}

/** 顺序重放已收盘 K 线，跑完整自进化闭环 */
export async function runBacktest(options: BacktestOptions = {}): Promise<BacktestResult> {
  const data = options.dataset ?? loadDataset(options.dataFile ?? DEFAULT_DATA);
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

  const paramEvolution: BacktestResult["paramEvolution"] = [];
  let lastVersion = params.version;
  let analysisRounds = 0;
  let totalR = 0;
  let maxDrawdownR = 0;
  let lastAnalysis: AiAnalysis | null = null;
  const riskRejections: Record<string, number> = {};
  const aiOrderRejections: Record<string, number> = {};

  let lastBehavior = "";
  const trackParams = () => {
    if (params.version !== lastVersion) {
      lastVersion = params.version;
      // 仅 confidence 变化会造成版本频繁自增，演化轨迹只记录交易行为参数实质变化
      const behavior = `${params.bias}|${params.riskMultiplier}|${params.minConfidence}|${params.stopAtr}|${params.source}`;
      if (behavior !== lastBehavior) {
        lastBehavior = behavior;
        paramEvolution.push({
          version: params.version,
          source: params.source,
          reason: params.reason.slice(0, 80),
          risk: params.riskMultiplier,
          minConf: params.minConfidence,
        });
      }
    }
  };

  let lastCycle: Cycle = "震荡区间";
  let atr = 0;
  for (let i = start; i + 1 < data.candles.length; i++) {
    const bar = data.candles[i];
    const barSec = Math.floor(bar.time);
    const liveEquity = accountEquity(account, bar.close);
    const limits = { ...DEFAULT_RISK_LIMITS, equity: liveEquity };
    const isAnalysisBar = (i - start) % stride === 0;
    let candidate: Candidate | null = null;
    let decisionReason = "持仓保护单推进";

    if (isAnalysisBar) {
      const window = data.candles.slice(Math.max(0, i - 499), i + 1);
      const report = buildReport(window, data.symbol, "crypto", data.timeframe, {
        dailyCandles: data.dailyCandles,
        correlatedSymbol: data.symbol === "BTCUSDT" ? "ETHUSDT" : "BTCUSDT",
      });
      atr = calcAtr(window);
      lastCycle = cycleFromReport(report);

      // 1) 代码提供 ICT / PA 结构事实 → 2) AI 主导分析并直接给出订单参数 → 3) 有界参数更新
      const ictCtx = style === "ict" ? describeIctContext(window, data.timeframe, params, atr, report) : null;
      const paCtx = style === "pa" ? describePaContext(report, params, atr) : null;
      const structureEvidence = style === "ict" ? (ictCtx?.text ?? "") : (paCtx?.text ?? "");
      const ref = style === "ict" ? (ictCtx?.reference ?? null) : (paCtx?.reference ?? null);
      const analysis = await analyzeWithAi({
        report, atr, style, structureEvidence,
        fallbackCandidate: ref, // 仅用于离线分析桩，不替 AI 下单
        cards, cycle: lastCycle, params, cfg: llmCfg, skillPath: options.skillPath,
      });
      lastAnalysis = analysis;
      decisionReason = analysis.reason;
      analysisRounds++;
      if (analysis.usage) {
        account.tokenUsage.promptTokens += analysis.usage.promptTokens;
        account.tokenUsage.completionTokens += analysis.usage.completionTokens;
        account.tokenUsage.totalTokens += analysis.usage.totalTokens;
      }
      params = applyStrategyPatch(params, analysis.strategy, barSec, "ai", analysis.reason);
      trackParams();

      // 4) AI 直接给出订单参数 → 校验；AI 给价被拒则不下单，不回退脚本候选
      if (liveEquity > 0 && analysis.order) {
        const checked = validateAiOrder(analysis.order, bar.close, atr, params, account.positions, limits, barSec, barSec);
        if (!checked.ok || !checked.candidate) {
          aiOrderRejections[checked.reason] = (aiOrderRejections[checked.reason] ?? 0) + 1;
        } else {
          candidate = checked.candidate;
        }
      }
    }

    // 5) 确定性风控 + 模拟盘推进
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
      allowNewOrder: isAnalysisBar && liveEquity > 0,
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
    llmMode: llmCfg ? "llm" : "offline_stub",
    riskRejections,
    aiOrderRejections,
    paramEvolution,
    lastAnalysis,
  };
}

async function main(): Promise<void> {
  const [cmd = "backtest", ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const dataFile = typeof args.get("data") === "string" ? (args.get("data") as string) : DEFAULT_DATA;
  const yearArg = args.get("year");
  const year = typeof yearArg === "string" ? Number(yearArg) : undefined;
  const symbolArg = args.get("symbol");
  const skillArg = args.get("skill");
  const skillPath = typeof skillArg === "string" ? skillArg : undefined;
  const dataset = year
    ? await loadYearDataset(typeof symbolArg === "string" ? symbolArg : "BTCUSDT", year)
    : undefined;

  if (cmd === "backtest") {
    const strideArg = args.get("stride");
    const startArg = args.get("start");
    const equityArg = args.get("equity");
    const styleArg = args.get("style");
    const style: SignalStyle = styleArg === "pa" ? "pa" : "ict";
    const res = await runBacktest({
      dataFile,
      dataset,
      stride: typeof strideArg === "string" ? Number(strideArg) : 10,
      start: typeof startArg === "string" ? Number(startArg) : 120,
      equity: typeof equityArg === "string" ? Number(equityArg) : 100_000,
      style,
      skillPath,
      persist: args.get("persist") === true,
    });
    console.log(`=== 自进化研究回测（${res.symbol} ${res.timeframe}，风格: ${res.style}，AI 模式: ${res.llmMode}）===`);
    console.log(`K线 ${res.bars} 根 / 分析 ${res.analysisRounds} 轮 / 挂单 ${res.orders} / 平仓 ${res.trades}`);
    console.log(`胜率 ${(res.winRate * 100).toFixed(1)}% / 累计 ${res.totalR.toFixed(2)}R / 均 ${res.avgR.toFixed(2)}R / 最大回撤 ${res.maxDrawdownR.toFixed(2)}R`);
    console.log(`权益 ${res.initialEquity} → ${res.finalEquity}（${res.returnPct >= 0 ? "+" : ""}${res.returnPct}%）`);
    console.log(`参数 v${res.paramsVersion}: bias=${res.finalParams.bias} risk=${res.finalParams.riskMultiplier} stopAtr=${res.finalParams.stopAtr} minConf=${res.finalParams.minConfidence} source=${res.finalParams.source}`);
    console.log(`经验卡 ${res.cards} 张 / 参数演化 ${res.paramEvolution.length} 次 / token ${res.tokenUsage.totalTokens}`);
    const setups: Record<string, number> = {};
    for (const t of res.experience.bySetup) setups[t.setup] = t.n;
    if (Object.keys(setups).length > 0) console.log("成交形态分布:", JSON.stringify(setups));
    const groupedRejections: Record<string, number> = {};
    for (const [reason, count] of Object.entries(res.riskRejections)) {
      const key = reason.includes("手续费") ? "手续费占风险超限"
        : reason.includes("集中度") ? "超出单标的集中度"
        : reason.includes("杠杆") ? "超出最大杠杆"
        : reason.includes("离现价") ? "入场价离现价超限"
        : reason;
      groupedRejections[key] = (groupedRejections[key] ?? 0) + count;
    }
    if (Object.keys(groupedRejections).length > 0) {
      console.log("风控拒绝分布:", JSON.stringify(groupedRejections));
    }
    const groupedAiRejections: Record<string, number> = {};
    for (const [reason, count] of Object.entries(res.aiOrderRejections)) {
      const key = reason.includes("手续费") ? "手续费占风险超限"
        : reason.includes("集中度") ? "超出单标的集中度"
        : reason.includes("杠杆") ? "超出最大杠杆"
        : reason.includes("离现价") || reason.includes("偏离现价") ? "入场价离现价超限"
        : reason.includes("止损距离") ? "止损距离超限"
        : reason;
      groupedAiRejections[key] = (groupedAiRejections[key] ?? 0) + count;
    }
    if (Object.keys(groupedAiRejections).length > 0) {
      console.log("AI 订单参数校验拒绝:", JSON.stringify(groupedAiRejections));
    }
    if (res.paramEvolution.length > 0) {
      console.log("参数演化轨迹（北京时间）:");
      for (const e of res.paramEvolution.slice(-10)) {
        console.log(`  v${e.version} [${e.source}] risk=${e.risk} minConf=${e.minConf} — ${e.reason}`);
      }
    }
    if (res.lastAnalysis) {
      const o = res.lastAnalysis.order;
      console.log(`末轮 AI[${res.lastAnalysis.source}]: ${res.lastAnalysis.action} — ${res.lastAnalysis.reason}`);
      if (o) {
        console.log(`  AI 订单参数: ${o.action} ${o.side} ${o.setupType} entry=${o.entry.toFixed(2)} sl=${o.sl.toFixed(2)} tp1=${o.tp1.toFixed(2)} tp2=${o.tp2.toFixed(2)}`);
      }
    }
    return;
  }

  if (cmd === "analyze") {
    const data = dataset ?? loadDataset(dataFile);
    const window = data.candles.slice(-500);
    const report = buildReport(window, data.symbol, "crypto", data.timeframe, {
      dailyCandles: data.dailyCandles,
      correlatedSymbol: data.symbol === "BTCUSDT" ? "ETHUSDT" : "BTCUSDT",
    });
    const atr = calcAtr(window);
    const params = defaultParams(Math.floor(window[window.length - 1].time));
    const styleArg = args.get("style");
    const style: SignalStyle = styleArg === "pa" ? "pa" : "ict";
    const ictCtx = style === "ict" ? describeIctContext(window, data.timeframe, params, atr, report) : null;
    const paCtx = style === "pa" ? describePaContext(report, params, atr) : null;
    const structureEvidence = style === "ict" ? (ictCtx?.text ?? "") : (paCtx?.text ?? "");
    const ref = style === "ict" ? (ictCtx?.reference ?? null) : (paCtx?.reference ?? null);
    const cards = loadCards();
    const cycle = cycleFromReport(report);
    const analysis = await analyzeWithAi({
      report, atr, style, structureEvidence,
      fallbackCandidate: ref, cards, cycle, params, skillPath,
    });
    const ctx = summarizeReport(report, atr);
    console.log(`=== ${data.symbol} ${data.timeframe} 分析（风格: ${style}，最后 K 线 ${bjTime(ctx.recentBars[ctx.recentBars.length - 1].time)} 北京时间）===`);
    console.log(`现价 ${ctx.price} / ATR ${atr.toFixed(2)} / 结构 ${ctx.structureBias}(${ctx.structurePhase}, ${ctx.structureConfidence.toFixed(2)})`);
    console.log(`日线 ${ctx.dailyBias} / PD ${ctx.pdBias} / SMT ${ctx.smt} / 时段 ${ctx.sessionState}`);
    console.log(`叙事: ${ctx.narrative}`);
    console.log(`结构证据:\n${structureEvidence}`);
    console.log(`AI[${analysis.source}]: ${analysis.action} — ${analysis.reason}`);
    if (analysis.order) {
      const o = analysis.order;
      console.log(`AI 订单参数: ${o.action} ${o.side} ${o.setupType} entry=${o.entry.toFixed(2)} sl=${o.sl.toFixed(2)} tp1=${o.tp1.toFixed(2)} tp2=${o.tp2.toFixed(2)}`);
    }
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
