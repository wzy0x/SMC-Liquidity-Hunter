/**
 * 核心不变量自测（离线，不依赖网络或 LLM 凭据）。
 * 运行：pnpm run research:test
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendCard, experienceSummary, loadCards, promptExamples } from "./cards.js";
import { createAccount, signalKey, stepAccount } from "./broker.js";
import { decideWithAi } from "./llm.js";
import { calcAtr, DEFAULT_RISK_LIMITS, validateAndSize } from "./risk.js";
import { reviewToStrategyPatch, reviewTrade } from "./review.js";
import { buildCandidate } from "./signals.js";
import { applyStrategyPatch, defaultParams, isStrategyActive, PARAM_BOUNDS } from "./strategy.js";
import type { Candidate, ClosedTrade, StrategyPatch } from "./types.js";
import { runBacktest } from "./runner.js";
import type { Candle } from "../../artifacts/api-server/src/lib/smc/types.js";

const NOW = 1_800_000_000;
let passed = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve().then(fn).then(() => {
    passed++;
    console.log(`  ✓ ${name}`);
  });
}

async function main(): Promise<void> {
  console.log("=== 自进化交易系统核心不变量自测 ===");

  await check("策略参数受范围限制、TP2 几何修正、版本仅在变化时递增", () => {
    const p0 = defaultParams(NOW);
    const evil: StrategyPatch = {
      bias: "invalid" as StrategyPatch["bias"],
      riskMultiplier: 99,
      entryBufferAtr: -5,
      stopAtr: 0.01,
      tp1R: 100,
      tp2R: 0.1,
      minRr: 99,
      validSeconds: 999_999,
    };
    const p1 = applyStrategyPatch(p0, evil, NOW, "ai", "越界测试");
    assert.equal(p1.bias, "both");
    assert.equal(p1.riskMultiplier, PARAM_BOUNDS.riskMultiplier[1]);
    assert.equal(p1.entryBufferAtr, PARAM_BOUNDS.entryBufferAtr[0]);
    assert.equal(p1.stopAtr, PARAM_BOUNDS.stopAtr[0]);
    assert.equal(p1.tp1R, PARAM_BOUNDS.tp1R[1]);
    assert.equal(p1.tp2R, 4.2); // tp1R(4.0) + 0.2，且不超过 8.0
    assert.equal(p1.minRr, PARAM_BOUNDS.minRr[1]);
    assert.ok(p1.validUntil - NOW <= PARAM_BOUNDS.validSeconds[1]);
    assert.equal(p1.version, p0.version + 1);

    const p2 = applyStrategyPatch(p1, p1, NOW + 10, "ai", "无变化");
    assert.equal(p2.version, p1.version);
    assert.ok(isStrategyActive(p2, NOW + 10));
    assert.ok(!isStrategyActive(p2, p2.validUntil));
  });

  await check("确定性风控拒绝过期策略、非法几何与超额风险", () => {
    const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 300 }, NOW, "ai", "短有效期");
    const valid: Candidate = {
      kind: "limit", side: "long", setup: "ob_retest",
      entry: 100, sl: 98, tp1: 102.4, tp2: 104.4,
      score: 0.8, reason: "test", evidence: [], paramsVersion: params.version, candleTime: NOW,
    };
    const atr = 1.5;
    assert.equal(validateAndSize(valid, 101, atr, params, [], DEFAULT_RISK_LIMITS, NOW).ok, true);
    assert.equal(validateAndSize(valid, 101, atr, params, [], DEFAULT_RISK_LIMITS, NOW + 301).ok, false);
    assert.equal(validateAndSize({ ...valid, sl: 101 }, 101, atr, params, [], DEFAULT_RISK_LIMITS, NOW).ok, false);
    assert.equal(validateAndSize({ ...valid, tp1: 100.5 }, 101, atr, params, [], DEFAULT_RISK_LIMITS, NOW).ok, false);
    assert.equal(validateAndSize({ ...valid, entry: 200 }, 101, atr, params, [], DEFAULT_RISK_LIMITS, NOW).ok, false);
    const sized = validateAndSize(valid, 101, atr, params, [], DEFAULT_RISK_LIMITS, NOW);
    assert.ok(sized.ok && sized.size && sized.size.qty > 0);
  });

  await check("同一信号键重复推进不会重复下单（幂等对账）", () => {
    const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 1800 }, NOW, "ai", "test");
    const account = createAccount(10_000, params, NOW);
    const candidate: Candidate = {
      kind: "limit", side: "long", setup: "ob_retest",
      entry: 100, sl: 98, tp1: 102.4, tp2: 104.4,
      score: 0.8, reason: "test", evidence: [], paramsVersion: params.version, candleTime: NOW,
    };
    const bar: Candle = { time: NOW, open: 101, high: 101.5, low: 100.5, close: 101, volume: 10 };
    const key = signalKey("BTCUSDT", "5m", NOW, candidate);
    const input = {
      bar, symbol: "BTCUSDT", timeframe: "5m", price: 101, atr: 1.5, params,
      candidate, decisionReason: "test", cycle: "震荡区间", nowSec: NOW,
    };
    stepAccount(account, input);
    stepAccount(account, input);
    assert.equal(account.orders.length, 1);
    assert.equal(account.processedSignals.filter((k) => k === key).length, 1);
  });

  await check("自动复盘生成经验卡、检索统计与复盘调参闭环", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-cards-"));
    const mkTrade = (r: number, i: number): ClosedTrade => ({
      id: `t${i}`, orderId: `o${i}`, symbol: "BTCUSDT", timeframe: "5m",
      side: "long", setup: "ob_retest", entry: 100, exit: r > 0 ? 102 : 98, qty: 1,
      outcome: r > 0 ? "tp1" : "sl", r, creditR: r, costR: 0.02,
      openedAt: NOW + i * 300, closedAt: NOW + i * 300 + 120,
      paramsVersion: 1, decisionReason: "test", cycle: "震荡区间",
    });
    const cards = [1, 2, 3, 4].map((i) => reviewTrade(mkTrade(i % 2 === 0 ? -1.2 : 2.0, i)));
    for (const c of cards) appendCard(c, dir);
    const loaded = loadCards(dir);
    assert.equal(loaded.length, 4);
    const stat = experienceSummary(loaded);
    assert.equal(stat.total, 4);
    assert.ok(stat.winRate === 0.5);
    assert.ok(promptExamples(loaded, { cycle: "震荡区间", symbol: "BTCUSDT", timeframe: "5m" }).includes("经验例"));
    const patch = reviewToStrategyPatch(loaded);
    assert.ok(patch !== undefined && patch.riskMultiplier === 1.05);
    const lossCards = [1, 2, 3, 4].map((i) => reviewTrade(mkTrade(-1, i)));
    const lossPatch = reviewToStrategyPatch(lossCards);
    assert.ok(lossPatch !== undefined && lossPatch.riskMultiplier === 0.85);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("AI 启发式决策在无候选时保持 wait，不绕过风控", async () => {
    const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 1800 }, NOW, "ai", "test");
    const decision = await decideWithAi(
      {
        symbol: "BTCUSDT", market: "crypto", timeframe: "5m", currentPrice: 100, generatedAt: NOW,
        candles: [], structure: {
          trend: "ranging", bias: "neutral", confidence: 0.3, pivots: [], breaks: [],
          phase: "accumulation", narrative: "test", evidence: [],
        },
        liquidity: { pools: [], nearestBSL: null, nearestSSL: null },
        orderBlocks: [], fvg: [],
        pdArray: { currentBias: "equilibrium", zones: [], dealingRange: { high: 100, low: 90, timeframe: "5m" }, equilibrium: 95 },
        dailyBias: { bias: "neutral", strength: 0, consecutiveDays: 0, referencedSwing: null, evidence: [] },
        smt: { detected: false, type: null, confidence: 0, time: null, primarySymbol: "BTCUSDT", correlatedSymbol: null },
        draw: [], trendlines: [], narrative: "test", sessionState: "test",
      },
      null, params, [], "震荡区间", null,
    );
    assert.equal(decision.verdict, "wait");
    assert.equal(decision.source, "heuristic");
  });

  await check("本地静态数据离线跑通完整自进化回测闭环", async () => {
    const dataPath = path.resolve(process.cwd(), "ict-visualizer", "data", "BTCUSDT-5m.json");
    const res = await runBacktest({ dataFile: dataPath, stride: 25, start: 120, equity: 10_000 });
    assert.equal(res.symbol, "BTCUSDT");
    assert.ok(res.analysisRounds > 0);
    assert.ok(res.paramsVersion >= 1);
    assert.ok(Number.isFinite(res.finalEquity) && res.finalEquity > 0);
    assert.ok(res.cards === res.trades);
    assert.ok(res.llmMode === "heuristic" || res.llmMode === "llm");
    console.log(`    回测摘要: ${res.analysisRounds} 轮 / ${res.trades} 笔 / ${res.totalR}R / 参数 v${res.paramsVersion} / 经验卡 ${res.cards}`);
  });

  await check("ATR 与候选构建在真实 SMC 报告上可运行", () => {
    const dataPath = path.resolve(process.cwd(), "ict-visualizer", "data", "BTCUSDT-5m.json");
    const data = JSON.parse(fs.readFileSync(dataPath, "utf8")) as { candles: Candle[] };
    const candles = data.candles.slice(-200);
    const atr = calcAtr(candles);
    assert.ok(atr > 0);
    const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 1800 }, NOW, "ai", "test");
    const candidate = buildCandidate(
      {
        symbol: "BTCUSDT", market: "crypto", timeframe: "5m",
        currentPrice: candles[candles.length - 1].close, generatedAt: NOW, candles,
        structure: {
          trend: "bullish", bias: "bullish", confidence: 0.8, pivots: [],
          breaks: [{ index: 180, price: 100, type: "BOS", direction: "bullish", time: NOW }],
          phase: "continuation", narrative: "test", evidence: [],
        },
        liquidity: { pools: [], nearestBSL: null, nearestSSL: null },
        orderBlocks: [{
          type: "bullish", proximal: candles[candles.length - 1].close * 0.999,
          distal: candles[candles.length - 1].close * 0.995,
          time: NOW, index: 190, valid: true, isMitigated: false, isBreaker: false,
          strength: 0.8, hasFvg: true, confidence: 0.8, confidenceFactors: ["test"],
        }],
        fvg: [],
        pdArray: { currentBias: "discount", zones: [], dealingRange: { high: 200, low: 100, timeframe: "5m" }, equilibrium: 150 },
        dailyBias: { bias: "bullish", strength: 0.8, consecutiveDays: 2, referencedSwing: "HH", evidence: [] },
        smt: { detected: false, type: null, confidence: 0, time: null, primarySymbol: "BTCUSDT", correlatedSymbol: null },
        draw: [], trendlines: [], narrative: "test", sessionState: "test",
      },
      params, atr,
    );
    assert.ok(candidate !== null);
    assert.equal(candidate.side, "long");
    assert.ok(candidate.sl < candidate.entry && candidate.entry < candidate.tp1 && candidate.tp1 < candidate.tp2);
  });

  console.log(`=== 全部 ${passed} 项通过 ===`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
