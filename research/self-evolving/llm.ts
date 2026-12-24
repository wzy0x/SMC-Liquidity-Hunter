/**
 * AI 决策层：OpenAI 兼容接口 + 有界结构化输出，离线时退化为启发式决策。
 *
 * 凭据只从环境变量或本机 .trader_data/model_cfg.json 读取，不写入仓库。
 * AI 只输出市场状态、候选交易是否放行以及受范围限制的 StrategyPatch，
 * 最终的入场几何与仓位仍由 risk.ts 确定性计算。
 */
import fs from "node:fs";
import path from "node:path";
import type { SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import { experienceSummary, promptExamples, type Cycle } from "./cards.js";
import type {
  AiDecision,
  Candidate,
  ExperienceCard,
  MarketState,
  StrategyParams,
  TokenUsage,
} from "./types.js";

export interface LlmConfig {
  base: string;
  model: string;
  key: string;
}

export function loadLlmConfig(): LlmConfig | null {
  const base = process.env["SELF_EVOLVING_LLM_BASE"];
  const model = process.env["SELF_EVOLVING_LLM_MODEL"];
  const key = process.env["SELF_EVOLVING_LLM_KEY"];
  if (base && model) return { base: base.replace(/\/$/, ""), model, key: key ?? "local-gateway" };

  const cfgPath = path.resolve(process.cwd(), ".trader_data", "model_cfg.json");
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Partial<LlmConfig>;
    if (cfg.base && cfg.model) {
      return { base: cfg.base.replace(/\/$/, ""), model: cfg.model, key: cfg.key ?? "local-gateway" };
    }
  } catch {
    return null;
  }
  return null;
}

const SYSTEM_PROMPT = `你是一个 ICT/SMC 结构交易研究助手，负责判断市场状态并给出受范围限制的策略参数建议。
必须只返回 JSON，不要 markdown 代码块，字段如下：
{
  "marketState": "trending_up|trending_down|ranging|reversal|unknown",
  "verdict": "approve|veto|wait",
  "reason": "不超过 120 字的中文判断依据",
  "confidence": 0..1,
  "strategy": {
    "bias": "long|short|both|flat（可选）",
    "riskMultiplier": 0.25..1.25（可选）,
    "entryBufferAtr": 0..0.5（可选）,
    "stopAtr": 0.5..3.0（可选）,
    "tp1R": 0.5..4.0（可选）,
    "tp2R": 0.5..8.0（可选）,
    "minRr": 1.0..4.0（可选）,
    "minConfidence": 0..1（可选）,
    "validSeconds": 300..21600（可选）
  }
}
规则：
1. 你只能调整以上范围内的参数，不能给定具体下单数量或绕过风控。
2. 若结构冲突、信号过期、或近期同类形态实绩明显为负，选择 veto 或 wait，并下调 riskMultiplier。
3. 结合历史经验卡实绩，胜率/净 R 较好的形态可维持或小幅提高风险，弱势形态需更高确认。`;

function buildUserPrompt(
  report: SmcReport,
  candidate: Candidate | null,
  params: StrategyParams,
  cards: ExperienceCard[],
  cycle: Cycle,
): string {
  const bars = report.candles.slice(-20).map(
    (c) => `${new Date(c.time * 1000).toISOString().slice(5, 16)} O${c.open} H${c.high} L${c.low} C${c.close} V${c.volume.toFixed(1)}`,
  );
  const stat = experienceSummary(cards, { cycle, symbol: report.symbol, timeframe: report.timeframe });
  const examples = promptExamples(cards, { cycle, symbol: report.symbol, timeframe: report.timeframe });
  const candidateText = candidate
    ? `${candidate.kind} ${candidate.side} ${candidate.setup} entry=${candidate.entry.toFixed(2)} sl=${candidate.sl.toFixed(2)} tp1=${candidate.tp1.toFixed(2)} tp2=${candidate.tp2.toFixed(2)} score=${candidate.score.toFixed(2)} | ${candidate.reason} | 证据: ${candidate.evidence.join("; ")}`
    : "无合格候选交易";

  return [
    `品种=${report.symbol} 周期=${report.timeframe} 现价=${report.currentPrice} 周期分类=${cycle}`,
    `SMC 叙事: ${report.narrative}（时段: ${report.sessionState}）`,
    `结构: bias=${report.structure.bias} phase=${report.structure.phase} conf=${report.structure.confidence.toFixed(2)} 最近突破=${report.structure.breaks.slice(-3).map((b) => `${b.type}/${b.direction}`).join(",") || "none"}`,
    `背景: 日线=${report.dailyBias.bias} PD=${report.pdArray.currentBias} SMT=${report.smt.detected ? report.smt.type : "none"} 最近BSL=${report.liquidity.nearestBSL?.price ?? "n/a"} 最近SSL=${report.liquidity.nearestSSL?.price ?? "n/a"}`,
    `当前参数: v${params.version} bias=${params.bias} risk=${params.riskMultiplier} stopAtr=${params.stopAtr} tp1R=${params.tp1R} tp2R=${params.tp2R} minRr=${params.minRr} minConf=${params.minConfidence}`,
    `脚本候选: ${candidateText}`,
    `历史实绩: 样本=${stat.total} 胜率=${(stat.winRate * 100).toFixed(0)}% 均净R=${stat.avgNetR.toFixed(2)} 均费耗R=${stat.avgCostR.toFixed(2)}`,
    examples ? `精选经验卡:\n${examples}` : "精选经验卡: 暂无",
    `最近20根已收盘K线:\n${bars.join("\n")}`,
  ].join("\n");
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    return typeof obj === "object" && obj !== null ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function asMarketState(v: unknown): MarketState {
  const allowed: MarketState[] = ["trending_up", "trending_down", "ranging", "reversal", "unknown"];
  return typeof v === "string" && allowed.includes(v as MarketState) ? (v as MarketState) : "unknown";
}

function heuristicDecision(
  report: SmcReport,
  candidate: Candidate | null,
  cards: ExperienceCard[],
  cycle: Cycle,
): AiDecision {
  const marketState: MarketState =
    report.structure.phase === "manipulation" || report.structure.phase === "distribution"
      ? "reversal"
      : report.structure.trend === "bullish"
        ? "trending_up"
        : report.structure.trend === "bearish"
          ? "trending_down"
          : "ranging";

  const stat = experienceSummary(cards.slice(0, 8), { cycle, symbol: report.symbol, timeframe: report.timeframe });
  const recentLossStreak = cards.slice(0, 3).every((c) => c.creditR < 0) && cards.length >= 3;

  if (!candidate) {
    return {
      marketState,
      verdict: "wait",
      reason: "SMC 结构未产生合格候选，等待关键位确认",
      confidence: report.structure.confidence,
      source: "heuristic",
      generatedAt: Math.floor(Date.now() / 1000),
    };
  }

  const dailyAligned =
    (candidate.side === "long" && report.dailyBias.bias === "bullish") ||
    (candidate.side === "short" && report.dailyBias.bias === "bearish");
  const setupStat = stat.bySetup.find((s) => s.setup === candidate.setup);
  const weakSetup = setupStat !== undefined && setupStat.n >= 2 && setupStat.avgNetR < -0.3;

  let verdict: AiDecision["verdict"] = "approve";
  let reason = `${candidate.setup} 结构评分 ${candidate.score.toFixed(2)}，${dailyAligned ? "日线同向" : "日线未确认"}`;
  if (recentLossStreak || weakSetup) {
    verdict = "veto";
    reason = `近期同类形态实绩偏弱（连败=${recentLossStreak}，均净R=${setupStat?.avgNetR.toFixed(2) ?? "n/a"}），暂停入场`;
  } else if (candidate.score < 0.55 && !dailyAligned) {
    verdict = "wait";
    reason = "结构分数与日线背景共振不足，等待更高确认";
  }

  const strategy =
    stat.total >= 4 && (stat.avgNetR < -0.25 || recentLossStreak)
      ? { riskMultiplier: 0.85, minConfidence: 0.55, confidence: candidate.score }
      : stat.total >= 4 && stat.avgNetR > 0.25 && stat.winRate >= 0.5
        ? { riskMultiplier: 1.05, confidence: candidate.score }
        : { confidence: candidate.score };

  return {
    marketState,
    verdict,
    reason,
    confidence: candidate.score,
    strategy,
    source: "heuristic",
    generatedAt: Math.floor(Date.now() / 1000),
  };
}

export async function decideWithAi(
  report: SmcReport,
  candidate: Candidate | null,
  params: StrategyParams,
  cards: ExperienceCard[],
  cycle: Cycle,
  cfg: LlmConfig | null = loadLlmConfig(),
): Promise<AiDecision> {
  if (!cfg) return heuristicDecision(report, candidate, cards, cycle);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(`${cfg.base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.key}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: buildUserPrompt(report, candidate, params, cards, cycle) },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const content = body.choices?.[0]?.message?.content ?? "";
    const obj = parseJsonObject(content);
    if (!obj) throw new Error("AI 返回无法解析的 JSON");

    const verdict = obj.verdict;
    const usage: TokenUsage | undefined = body.usage
      ? {
          promptTokens: body.usage.prompt_tokens ?? 0,
          completionTokens: body.usage.completion_tokens ?? 0,
          totalTokens: body.usage.total_tokens ?? 0,
        }
      : undefined;

    return {
      marketState: asMarketState(obj.marketState),
      verdict: verdict === "approve" || verdict === "veto" || verdict === "wait" ? verdict : "wait",
      reason: typeof obj.reason === "string" ? obj.reason.slice(0, 240) : "无理由",
      confidence: typeof obj.confidence === "number" ? Math.min(1, Math.max(0, obj.confidence)) : 0,
      strategy: typeof obj.strategy === "object" && obj.strategy !== null
        ? (obj.strategy as AiDecision["strategy"])
        : undefined,
      usage,
      source: "llm",
      generatedAt: Math.floor(Date.now() / 1000),
    };
  } catch {
    return heuristicDecision(report, candidate, cards, cycle);
  } finally {
    clearTimeout(timer);
  }
}
