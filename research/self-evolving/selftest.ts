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
import { analyzeWithAi, buildAnalysisPrompt, compactSeedPrompt, loadSkill, SEED_BUDGET, validateAiOrder } from "./llm.js";
import { calcAtr, DEFAULT_RISK_LIMITS, validateAndSize } from "./risk.js";
import { reviewToStrategyPatch, reviewTrade } from "./review.js";
import { detectIctSetup } from "./ict.js";
import { buildPaCandidate } from "./pa.js";
import { buildCandidate } from "./signals.js";
import { applyStrategyPatch, defaultParams, isStrategyActive, PARAM_BOUNDS } from "./strategy.js";
import type { AiOrderPlan, Candidate, ClosedTrade, ExperienceCard, StrategyPatch } from "./types.js";
import type { SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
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

  await check("手续费按名义价值（本金×杠杆）×0.04% 计，分仓平仓不重复计费", () => {
    const feeRate = DEFAULT_RISK_LIMITS.feeRate;
    assert.equal(feeRate, 0.0004);
    const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 1800 }, NOW, "ai", "test");
    const limits = { ...DEFAULT_RISK_LIMITS, equity: 10_000 };
    const cand: Candidate = {
      kind: "limit", side: "long", setup: "ict_sweep_retrace",
      entry: 100, sl: 98, tp1: 102.4, tp2: 104.4,
      score: 0.8, reason: "test", evidence: [], paramsVersion: params.version, candleTime: NOW,
    };
    const r1 = validateAndSize(cand, 101, 1.5, params, [], limits, NOW);
    assert.ok(r1.ok && r1.size);
    const notional1 = r1.size.qty * cand.entry; // 保证金（本金）× 杠杆
    assert.ok(Math.abs(r1.size.costPrice - cand.entry * 2 * feeRate) < 1e-9);

    // 杠杆放大 2 倍（同等本金下名义价值翻倍）→ 单边/往返手续费金额同比翻倍
    const r2 = validateAndSize(cand, 101, 1.5, params, [], { ...limits, riskPerTradePct: 0.02 }, NOW);
    assert.ok(r2.ok && r2.size);
    assert.ok(Math.abs(r2.size.notional - notional1 * 2) < 1e-6);
    assert.ok(Math.abs(r2.size.costPrice - r1.size.costPrice) < 1e-9); // 每单位价格手续费恒定
    assert.ok(Math.abs(r2.size.notional * 2 * feeRate - notional1 * 2 * feeRate * 2) < 1e-6);

    // 成交 → TP1 减半 → TP2 平完，核对总手续费与现金账本
    const account = createAccount(10_000, params, NOW);
    const baseInput = {
      symbol: "BTCUSDT", timeframe: "5m", price: 101, atr: 1.5, params,
      decisionReason: "test", cycle: "震荡区间", limits,
    };
    stepAccount(account, {
      ...baseInput, bar: { time: NOW, open: 101, high: 101.5, low: 100.5, close: 101, volume: 10 },
      candidate: cand, nowSec: NOW,
    });
    assert.equal(account.orders.length, 1);
    assert.equal(account.positions.length, 0); // 挂单最早下一根 K 线成交
    // 下一根触及挂单价成交，同根触及 TP1 减仓一半
    stepAccount(account, {
      ...baseInput, bar: { time: NOW + 300, open: 101, high: 102.5, low: 99.8, close: 102.4, volume: 10 },
      candidate: null, nowSec: NOW + 300, allowNewOrder: false,
    });
    assert.equal(account.positions.length, 1);
    assert.equal(account.trades.length, 1);
    const pos = account.positions[0];
    const initialQty = pos.initialQty;
    const expectedOpenFee = pos.entry * initialQty * feeRate;
    assert.ok(Math.abs(pos.openFee - expectedOpenFee * 0.5) < 1e-6); // 开仓费按 50% 平仓比例分摊

    stepAccount(account, {
      ...baseInput, bar: { time: NOW + 600, open: 102.4, high: 104.5, low: 102.2, close: 104.4, volume: 10 },
      candidate: null, nowSec: NOW + 600, allowNewOrder: false,
    });
    assert.equal(account.trades.length, 2);
    const expectedTotalFee =
      pos.entry * initialQty * feeRate +
      pos.tp1 * (initialQty * 0.5) * feeRate +
      pos.tp2 * (initialQty * 0.5) * feeRate;
    assert.ok(account.trades.every((t) => t.costR > 0));
    // 真实现金账本：开仓名义×0.04% + TP1 名义×0.04% + TP2 名义×0.04%，各只收一次
    const expectedGrossPnl = (pos.tp1 - pos.entry) * initialQty * 0.5 + (pos.tp2 - pos.entry) * initialQty * 0.5;
    assert.ok(Math.abs(account.cash - (10_000 + expectedGrossPnl - expectedTotalFee)) < 1e-5);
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
      paramsVersion: 1, decisionReason: "test", evidence: ["test"], cycle: "震荡区间",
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

  await check("AI 主导分析：无结构时 hold，AI 直接给订单参数且被拒不回退脚本", async () => {
    const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 1800 }, NOW, "ai", "test");
    const report = {
      symbol: "BTCUSDT", market: "crypto", timeframe: "5m", currentPrice: 100, generatedAt: NOW,
      candles: [{ time: NOW, open: 100, high: 100.4, low: 99.6, close: 100, volume: 10 }],
      structure: {
        trend: "ranging", bias: "neutral", confidence: 0.3, pivots: [], breaks: [],
        phase: "accumulation", narrative: "test", evidence: [],
      },
      liquidity: { pools: [], nearestBSL: null, nearestSSL: null },
      orderBlocks: [], fvg: [],
      pdArray: { currentBias: "equilibrium", zones: [], dealingRange: { high: 100, low: 90, timeframe: "5m" }, equilibrium: 95 },
      dailyBias: { bias: "neutral", strength: 0, consecutiveDays: 0, referencedSwing: null, evidence: [] },
      smt: { detected: false, type: null, confidence: 0, time: null, primarySymbol: "BTCUSDT", correlatedSymbol: null },
      draw: [], trendlines: [], narrative: "test", sessionState: "test",
    } as SmcReport;

    const empty = await analyzeWithAi({
      report, atr: 1.5, style: "ict", structureEvidence: "【ICT】无结构",
      fallbackCandidate: null, cards: [], cycle: "震荡区间", params, cfg: null,
    });
    assert.equal(empty.action, "hold");
    assert.equal(empty.order, null);
    assert.equal(empty.source, "offline_stub");

    const prompt = buildAnalysisPrompt(report, 1.5, "ict", "【ICT】OB 97..100", [], "震荡区间", params);
    assert.ok(prompt.includes("100.00,100.40,99.60,100.00"));
    assert.ok(prompt.includes("【ICT】OB 97..100"));
    assert.ok(prompt.includes("请严格按 Skill 规则"));

    const order: AiOrderPlan = {
      action: "place_limit", setupType: "ict_sweep_retrace", side: "long",
      entry: 100, sl: 98, tp1: 102.4, tp2: 104.4,
      reason: "AI 判断扫荡后回踩 OB", cycle: "震荡区间", source: "llm",
    };
    const ok = validateAiOrder(order, 101, 1.5, params, [], DEFAULT_RISK_LIMITS, NOW);
    assert.equal(ok.ok, true);
    assert.ok(ok.candidate && ok.candidate.entry === 100);
    // AI 给价但几何非法 → 拦截，不回退脚本候选
    const bad = validateAiOrder({ ...order, sl: 101 }, 101, 1.5, params, [], DEFAULT_RISK_LIMITS, NOW);
    assert.equal(bad.ok, false);
    assert.equal(bad.candidate, undefined);
  });

  await check("AI 规则按 seed 机制多文件排序拼接、压缩并支持热更新", () => {
    const ictSkill = loadSkill("ict");
    assert.ok(ictSkill.includes("ict_sweep_retrace"));
    assert.ok(ictSkill.includes("ict_sweep_consolidate_reverse"));
    assert.ok(ictSkill.includes("名义价值（本金 × 杠杆）× 0.04%"));
    assert.ok(ictSkill.includes("几根 K 线内"));
    assert.ok(ictSkill.includes("【周期模板｜震荡区间】"));
    assert.ok(ictSkill.indexOf("【00 人设与思维") < ictSkill.indexOf("【01 逐棒检查单"));
    assert.ok(ictSkill.indexOf("【01 逐棒检查单") < ictSkill.indexOf("【02 用户 ICT"));
    const paSkill = loadSkill("pa");
    assert.ok(paSkill.includes("pullback_ema") && paSkill.includes("breakout"));

    // 字符预算压缩（对标参考项目 compact_seed_prompt）
    const compact = compactSeedPrompt("甲".repeat(50), 12);
    assert.equal([...compact].length, 12 + 1 + "[系统提示已压缩，实时交易只保留核心规则]".length);
    assert.ok(compact.includes("[系统提示已压缩，实时交易只保留核心规则]"));
    assert.equal(SEED_BUDGET.decision, 12_000);
    assert.equal(SEED_BUDGET.review, 6_000);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-seed-"));
    fs.writeFileSync(path.join(dir, "02_后.txt"), "第二段", "utf8");
    fs.writeFileSync(path.join(dir, "00_先.txt"), "第一段", "utf8");
    assert.ok(loadSkill("ict", dir).indexOf("第一段") < loadSkill("ict", dir).indexOf("第二段"));
    const single = path.join(dir, "custom.txt");
    fs.writeFileSync(single, "单文件规则", "utf8");
    assert.equal(loadSkill("ict", single), "单文件规则");
    fs.writeFileSync(single, "更新后规则", "utf8");
    const future = new Date(Date.now() + 2_000);
    fs.utimesSync(single, future, future); // 确保 mtime 变化触发热更新
    assert.equal(loadSkill("ict", single), "更新后规则");
    assert.throws(() => loadSkill("ict", path.join(dir, "missing")));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("经验卡按静态层 + 本机增量层合并去重", () => {
    const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), "set-static-"));
    const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), "set-live-"));
    const makeCard = (id: string, t: number): ExperienceCard => ({
      id, episode: id, cycle: "震荡区间", symbol: "BTCUSDT", timeframe: "5m",
      source: "binance_um", action: "place_limit", setupType: "ict_sweep_retrace", side: "long",
      outcome: "止盈 1", r: 1, creditR: 1, costR: 0.1, quality: 0.7, reason: "test",
      evidence: [], zoneText: "test", after: "test", decisionTime: t, paramsVersion: 1,
      reviewSource: "auto_trade_review",
    });
    appendCard(makeCard("dup", 100), staticDir);
    appendCard(makeCard("static-only", 200), staticDir);
    appendCard(makeCard("dup", 100), liveDir);
    appendCard(makeCard("live-only", 300), liveDir);
    const merged = loadCards(staticDir, liveDir);
    assert.equal(merged.length, 3); // dup 去重，静态优先
    assert.deepEqual(merged.map((c) => c.id), ["live-only", "static-only", "dup"]);
    fs.rmSync(staticDir, { recursive: true, force: true });
    fs.rmSync(liveDir, { recursive: true, force: true });
  });

  // ── 合成 K 线：验证用户两条 ICT 规则（不依赖真实行情） ──────────────────
  const base: Candle[] = [];
  for (let i = 0; i < 30; i++) {
    base.push({ time: NOW + i * 300, open: 100, high: 100.4, low: 99.6, close: 100, volume: 10 });
  }
  base.push({ time: NOW + 30 * 300, open: 100, high: 100.4, low: 98.5, close: 99.2, volume: 10 }); // SSL 池
  base.push({ time: NOW + 31 * 300, open: 99.2, high: 100.6, low: 99.5, close: 100.4, volume: 10 });
  base.push({ time: NOW + 32 * 300, open: 100.4, high: 100.8, low: 100.0, close: 100.5, volume: 10 });
  const synth = (tail: Array<[number, number, number, number]>): Candle[] => [
    ...base,
    ...tail.map(([o, h, l, c], idx) => ({
      time: NOW + (33 + idx) * 300, open: o, high: h, low: l, close: c, volume: 12,
    })),
  ];
  const params = applyStrategyPatch(defaultParams(NOW), { validSeconds: 1800 }, NOW, "ai", "test");

  await check("ICT 规则 1：扫流动性后快速反转，等回踩扫荡段 OB 才入场", () => {
    const candles = synth([
      [100.5, 100.8, 97.0, 97.3],    // K33 扫 SSL 98.5
      [97.3, 101.5, 97.2, 101.0],   // K34 强反转
      [101.0, 101.2, 98.0, 98.8],   // K35 回踩 OB [97.0, 100.5]
    ]);
    const atr = calcAtr(candles);
    const det = detectIctSetup(candles, "5m", atr);
    assert.equal(det.state, "retraced");
    assert.equal(det.setup?.rule, "ict_sweep_retrace");
    assert.equal(det.setup?.side, "long");
    assert.ok(Math.abs((det.setup?.bottom ?? 0) - 97.0) < 1e-6);
    assert.ok(Math.abs((det.setup?.top ?? 0) - 100.5) < 1e-6);
    const cand = buildCandidate(
      { candles, currentPrice: candles[candles.length - 1].close, timeframe: "5m" } as never,
      params, atr, "ict", candles,
    );
    assert.ok(cand !== null);
    assert.equal(cand.setup, "ict_sweep_retrace");
    assert.equal(cand.side, "long");
    assert.equal(cand.kind, "limit");
    assert.ok(cand.sl < cand.entry && cand.entry < cand.tp1 && cand.tp1 < cand.tp2);
  });

  await check("ICT 规则 2：扫后回池震荡→二次突破→立刻反转，取二次扫荡段 OB 回调入场", () => {
    const candles = synth([
      [100.5, 100.8, 97.0, 97.3],   // K33 首次扫 SSL
      [97.3, 98.6, 97.1, 98.4],     // K34 回到流动性处震荡
      [98.4, 98.8, 97.8, 98.3],     // K35 震荡
      [98.3, 98.7, 97.5, 98.2],     // K36 震荡
      [98.2, 98.6, 96.5, 96.8],     // K37 二次突破（获取流动性那一段）
      [96.8, 100.8, 96.7, 100.4],   // K38 立刻反转
      [100.4, 100.6, 97.5, 98.0],   // K39 回踩 OB [96.5, 98.2]
    ]);
    const atr = calcAtr(candles);
    const det = detectIctSetup(candles, "5m", atr);
    assert.equal(det.state, "retraced");
    assert.equal(det.setup?.rule, "ict_sweep_consolidate_reverse");
    assert.equal(det.setup?.breakIndex, 37);
    assert.ok(Math.abs((det.setup?.bottom ?? 0) - 96.5) < 1e-6);
    assert.ok(Math.abs((det.setup?.top ?? 0) - 98.2) < 1e-6);
    const cand = buildCandidate(
      { candles, currentPrice: candles[candles.length - 1].close, timeframe: "5m" } as never,
      params, atr, "ict", candles,
    );
    assert.ok(cand !== null);
    assert.equal(cand.setup, "ict_sweep_consolidate_reverse");
  });

  await check("ICT 扫荡后未回踩 OB 时保持等待，不追单", () => {
    const candles = synth([
      [100.5, 100.8, 97.0, 97.3],
      [97.3, 101.5, 97.2, 101.0],
    ]);
    const atr = calcAtr(candles);
    const det = detectIctSetup(candles, "5m", atr);
    assert.equal(det.state, "waiting_retrace");
    const cand = buildCandidate(
      { candles, currentPrice: candles[candles.length - 1].close, timeframe: "5m" } as never,
      params, atr, "ict", candles,
    );
    assert.equal(cand, null);
  });

  await check("PA 基线独立保留，不产出 ICT setup", () => {
    const dataPath = path.resolve(process.cwd(), "ict-visualizer", "data", "BTCUSDT-5m.json");
    const data = JSON.parse(fs.readFileSync(dataPath, "utf8")) as { candles: Candle[] };
    const candles = data.candles.slice(-100);
    const atr = calcAtr(candles);
    const report = {
      symbol: "BTCUSDT", market: "crypto", timeframe: "5m",
      currentPrice: candles[candles.length - 1].close, generatedAt: NOW, candles,
      structure: { bias: "neutral", trend: "ranging", confidence: 0.5, pivots: [], breaks: [], phase: "unknown", narrative: "", evidence: [] },
      dailyBias: { bias: "neutral", strength: 0, consecutiveDays: 0, referencedSwing: null, evidence: [] },
      pdArray: { currentBias: "equilibrium", zones: [], dealingRange: { high: 0, low: 0, timeframe: "5m" }, equilibrium: 0 },
      smt: { detected: false, type: null, confidence: 0, time: null, primarySymbol: "BTCUSDT", correlatedSymbol: null },
    } as never;
    const pa = buildPaCandidate(report, params, atr);
    if (pa) assert.ok(pa.setup.startsWith("pa_"));
    const ict = buildCandidate(report, params, atr, "pa", candles);
    assert.equal(ict?.setup.startsWith("ict_"), false);
  });

  await check("本地静态数据离线跑通 ICT / PA 双风格闭环", async () => {
    const dataPath = path.resolve(process.cwd(), "ict-visualizer", "data", "BTCUSDT-5m.json");
    const ictRes = await runBacktest({ dataFile: dataPath, stride: 10, start: 120, equity: 100_000 });
    const paRes = await runBacktest({ dataFile: dataPath, stride: 10, start: 120, equity: 100_000, style: "pa" });
    assert.equal(ictRes.style, "ict");
    assert.equal(paRes.style, "pa");
    assert.equal(ictRes.symbol, "BTCUSDT");
    assert.ok(ictRes.analysisRounds > 0 && paRes.analysisRounds > 0);
    assert.ok(ictRes.paramsVersion >= 1 && paRes.paramsVersion >= 1);
    assert.ok(ictRes.cards === ictRes.trades && paRes.cards === paRes.trades);
    console.log(`    ICT: ${ictRes.trades} 笔 / ${ictRes.totalR}R / v${ictRes.paramsVersion}；PA: ${paRes.trades} 笔 / ${paRes.totalR}R / v${paRes.paramsVersion}`);
  });

  console.log(`=== 全部 ${passed} 项通过 ===`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
