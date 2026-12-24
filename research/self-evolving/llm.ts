/**
 * AI 分析主体（参考 wtiaw/self-evolving-trader 的真实链路）：
 *
 * AI 基于最近 20 根已收盘 K 线 + SMC/ICT 结构证据 + 历史经验卡，
 * **自主输出完整订单参数**（action / side / entry / sl / tp1 / tp2 / setup_type / reason），
 * 或输出 hold 观望；代码只做有界校验、确定性风控与执行，不替 AI 决定入场。
 *
 * 仅在 AI 返回 hold 或未提供价格时才可能回退脚本参考候选；
 * AI 给了价格但被 validateAiOrder 拦截时不下单（与参考项目一致）。
 *
 * 凭据只从环境变量或本机 .trader_data/model_cfg.json 读取，不写入仓库。
 */
import fs from "node:fs";
import path from "node:path";
import type { SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import { experienceSummary, promptExamples, type Cycle } from "./cards.js";
import { validateAndSize, DEFAULT_RISK_LIMITS } from "./risk.js";
import type {
  AiAction,
  AiAnalysis,
  AiOrderPlan,
  Candidate,
  ExperienceCard,
  OrderKind,
  Position,
  PositionSize,
  RiskLimits,
  SetupType,
  Side,
  SignalStyle,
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

/** 对标参考项目 compact_seed_prompt：决策 12,000 字、复盘 6,000 字 */
export const SEED_BUDGET = { decision: 12_000, review: 6_000 } as const;

export function compactSeedPrompt(seed: string, maxChars: number): string {
  const trimmed = seed.trim();
  const chars = [...trimmed];
  if (chars.length <= maxChars) return trimmed;
  return chars.slice(0, maxChars).join("") + "\n[系统提示已压缩，实时交易只保留核心规则]";
}

const skillCache = new Map<string, { text: string; signature: string }>();

export function defaultSkillPath(style: SignalStyle): string {
  return path.resolve(process.cwd(), "research", "self-evolving", "skills", style);
}

/**
 * 对标参考项目 knowledge/seed：读取目录下全部 .txt 按文件名排序拼接为 system 提示词，
 * 支持 --skill / SELF_EVOLVING_SKILL 覆盖（目录或单文件），按 mtime 热更新并做字符预算压缩。
 */
export function loadSkill(
  style: SignalStyle,
  overridePath?: string,
  maxChars = SEED_BUDGET.decision,
): string {
  const target = path.resolve(overridePath ?? process.env["SELF_EVOLVING_SKILL"] ?? defaultSkillPath(style));
  if (!fs.existsSync(target)) {
    throw new Error(`AI 规则 Skill 不存在: ${target}`);
  }
  const stat = fs.statSync(target);
  const isDir = stat.isDirectory();
  const files = isDir
    ? fs.readdirSync(target).filter((f) => f.endsWith(".txt")).sort()
    : [target];
  const signature = isDir
    ? files.map((f) => `${f}:${fs.statSync(path.join(target, f)).mtimeMs}`).join("|")
    : `file:${stat.mtimeMs}`;
  const cached = skillCache.get(target);
  let raw: string;
  if (cached && cached.signature === signature) {
    raw = cached.text;
  } else {
    raw = files
      .map((f) => fs.readFileSync(isDir ? path.join(target, f) : f, "utf8").trim())
      .filter(Boolean)
      .join("\n\n");
    skillCache.set(target, { text: raw, signature });
  }
  return compactSeedPrompt(raw, maxChars);
}

export function buildAnalysisPrompt(
  report: SmcReport,
  atr: number,
  style: SignalStyle,
  structureEvidence: string,
  cards: ExperienceCard[],
  cycle: Cycle,
  params: StrategyParams,
): string {
  const bars = report.candles.slice(-20).map(
    (c) => `${c.open.toFixed(2)},${c.high.toFixed(2)},${c.low.toFixed(2)},${c.close.toFixed(2)},${c.volume.toFixed(1)}`,
  );
  const stat = experienceSummary(cards, { cycle, symbol: report.symbol, timeframe: report.timeframe });
  const examples = promptExamples(cards, { cycle, symbol: report.symbol, timeframe: report.timeframe });
  return [
    `当前标的：${report.symbol} (${report.timeframe}) | 当前周期初判：${cycle} | 策略风格：${style} | ATR14=${atr.toFixed(4)}`,
    `最近 20 根已收盘 K 线（开,高,低,收,量）：\n${bars.join(";")}`,
    `SMC 引擎叙事：${report.narrative}（时段：${report.sessionState}）`,
    `结构：bias=${report.structure.bias} phase=${report.structure.phase} conf=${report.structure.confidence.toFixed(2)} 最近突破=${report.structure.breaks.slice(-3).map((b) => `${b.type}/${b.direction}`).join(",") || "none"}`,
    `背景：日线=${report.dailyBias.bias} PD=${report.pdArray.currentBias} SMT=${report.smt.detected ? report.smt.type : "none"} 最近BSL=${report.liquidity.nearestBSL?.price ?? "n/a"} 最近SSL=${report.liquidity.nearestSSL?.price ?? "n/a"}`,
    structureEvidence,
    `当前策略参数：v${params.version} bias=${params.bias} risk=${params.riskMultiplier} stopAtr=${params.stopAtr} tp1R=${params.tp1R} tp2R=${params.tp2R} minRr=${params.minRr} minConf=${params.minConfidence}`,
    `历史经验统计：样本=${stat.total} 胜率=${(stat.winRate * 100).toFixed(0)}% 均净R=${stat.avgNetR.toFixed(2)} 均费耗R=${stat.avgCostR.toFixed(2)}`,
    `按形态：${stat.bySetup.slice(0, 4).map((s) => `${s.setup}(n=${s.n},均${s.avgNetR.toFixed(2)}R)`).join(" / ") || "暂无"}`,
    examples ? `【历史经验卡参考】\n${examples}` : "【历史经验卡参考】暂无",
    `请严格按 Skill 规则，仅基于已收盘 K 线返回结构化 JSON。`,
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

function num(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function parseOrder(obj: Record<string, unknown>, source: "llm" | "offline_stub"): AiOrderPlan | null {
  const action = obj.action;
  if (action !== "place_market" && action !== "place_stop" && action !== "place_limit") return null;
  const side = String(obj.side ?? "").toLowerCase();
  if (side !== "long" && side !== "short") return null;
  const entry = num(obj.entry);
  const sl = num(obj.sl);
  const tp1 = num(obj.tp1);
  const tp2 = num(obj.tp2);
  if (entry === undefined || sl === undefined || tp1 === undefined || tp2 === undefined) return null;
  const ictEvidence = Array.isArray(obj.ict_evidence) ? obj.ict_evidence.map(String) : undefined;
  return {
    action,
    setupType: String(obj.setup_type ?? "ai_analysis"),
    side: side as Side,
    entry, sl, tp1, tp2,
    reason: String(obj.reason ?? "AI 分析入场").slice(0, 240),
    cycle: String(obj.cycle ?? "未知"),
    upper: num(obj.upper),
    lower: num(obj.lower),
    ictEvidence,
    source,
  };
}

export interface AiOrderValidation {
  ok: boolean;
  reason: string;
  candidate?: Candidate;
  size?: PositionSize;
}

/**
 * 校验 AI 直接给出的订单参数（对应参考项目 strategy::validate_ai_order）。
 * 注意：AI 给了价格但校验失败时直接拦截，不回退脚本候选。
 */
export function validateAiOrder(
  order: AiOrderPlan,
  price: number,
  atr: number,
  params: StrategyParams,
  positions: Position[],
  limits: RiskLimits = DEFAULT_RISK_LIMITS,
  nowSec = Math.floor(Date.now() / 1000),
  barTime?: number,
): AiOrderValidation {
  const fail = (reason: string): AiOrderValidation => ({ ok: false, reason });
  if (params.validUntil <= nowSec) return fail("策略已过期");
  if (params.bias === "flat") return fail("策略为 flat，禁止下单");
  if (params.bias === "long" && order.side === "short") return fail("策略仅允许做多");
  if (params.bias === "short" && order.side === "long") return fail("策略仅允许做空");
  const { entry, sl, tp1, tp2, side } = order;
  if (![entry, sl, tp1, tp2].every((v) => Number.isFinite(v) && v > 0)) return fail("AI 订单价格非法");
  if (!(price > 0) || !(atr > 0)) return fail("无效现价或 ATR");

  const risk = Math.abs(entry - sl);
  if (risk < atr * 0.3 || risk > atr * 6.0) return fail("止损距离超出 0.3–6.0 ATR");
  if (side === "long" && !(sl < entry && entry < tp1 && tp1 < tp2)) return fail("多头几何非法");
  if (side === "short" && !(sl > entry && entry > tp1 && tp1 > tp2)) return fail("空头几何非法");

  const kind: OrderKind = order.action === "place_market" ? "market"
    : order.action === "place_stop" ? "stop" : "limit";
  const dist = Math.abs(entry - price);
  if (kind === "limit" && dist > atr * 4.0) return fail("限价单离现价超过 4 ATR");
  if (kind === "stop" && dist > atr * 2.5) return fail("突破单离现价超过 2.5 ATR");
  if (kind === "market" && dist > atr * 1.5) return fail("市价单入场价偏离现价超过 1.5 ATR");
  if (kind === "limit" && ((side === "long" && entry > price) || (side === "short" && entry < price))) {
    return fail("限价单方向错误");
  }
  if (kind === "stop" && ((side === "long" && entry < price) || (side === "short" && entry > price))) {
    return fail("突破单方向错误");
  }

  const candidate: Candidate = {
    kind,
    side,
    setup: (order.setupType as SetupType) || "ai_analysis",
    entry, sl, tp1, tp2,
    score: 0.75,
    reason: order.reason,
    evidence: order.ictEvidence ?? [order.reason],
    paramsVersion: params.version,
    candleTime: barTime ?? nowSec,
  };
  // 手续费（名义价值×0.04%）、净盈亏比、仓位/杠杆/集中度由确定性风控终检
  const check = validateAndSize(candidate, price, atr, params, positions, limits, nowSec);
  if (!check.ok) return { ok: false, reason: check.reason };
  return { ok: true, reason: "通过", candidate, size: check.size };
}

export interface AnalyzeInput {
  report: SmcReport;
  atr: number;
  style: SignalStyle;
  structureEvidence: string;
  /** 脚本参考候选：仅当 AI 返回 hold 或未提供价格时才考虑回退 */
  fallbackCandidate: Candidate | null;
  cards: ExperienceCard[];
  cycle: Cycle;
  params: StrategyParams;
  cfg?: LlmConfig | null;
  /** 自定义 Skill 文件路径，默认读取 skills/<style>/SKILL.md */
  skillPath?: string;
}

/** AI 主导分析：返回完整订单计划或 hold；未配置模型时走明确的离线分析桩 */
export async function analyzeWithAi(input: AnalyzeInput): Promise<AiAnalysis> {
  const { report, atr, style, structureEvidence, fallbackCandidate, cards, cycle, params } = input;
  const skill = loadSkill(style, input.skillPath);
  const cfg = input.cfg === undefined ? loadLlmConfig() : input.cfg;
  const nowSec = Math.floor(Date.now() / 1000);

  if (!cfg) {
    // 离线分析桩：按 ICT/PA 结构证据模拟 AI 直接输出订单 JSON，用于无模型配置时跑通闭环
    const lossStreak = cards.length >= 3 && cards.slice(0, 3).every((c) => c.creditR < 0);
    const ref = lossStreak ? null : fallbackCandidate;
    const order: AiOrderPlan | null = ref
      ? {
          action: ref.kind === "stop" ? "place_stop" : ref.kind === "market" ? "place_market" : "place_limit",
          setupType: ref.setup,
          side: ref.side,
          entry: ref.entry, sl: ref.sl, tp1: ref.tp1, tp2: ref.tp2,
          reason: ref.reason,
          cycle,
          ictEvidence: ref.evidence,
          source: "offline_stub",
        }
      : null;
    return {
      action: order ? order.action : "hold",
      order,
      reason: order ? `${order.reason}（离线分析桩）` : "未识别到符合 ICT 规则的入场结构，观望（离线分析桩）",
      cycle,
      strategy: ref ? { confidence: ref.score } : undefined,
      source: "offline_stub",
      generatedAt: nowSec,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const prompt = buildAnalysisPrompt(report, atr, style, structureEvidence, cards, cycle, params);
    const res = await fetch(`${cfg.base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        messages: [
          { role: "system", content: skill },
          { role: "user", content: prompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const obj = parseJsonObject(body.choices?.[0]?.message?.content ?? "");
    if (!obj) throw new Error("AI 返回无法解析的 JSON");
    const usage: TokenUsage | undefined = body.usage
      ? {
          promptTokens: body.usage.prompt_tokens ?? 0,
          completionTokens: body.usage.completion_tokens ?? 0,
          totalTokens: body.usage.total_tokens ?? 0,
        }
      : undefined;
    const order = parseOrder(obj, "llm");
    return {
      action: order ? order.action : "hold",
      order,
      reason: String(obj.reason ?? "AI 无理由").slice(0, 240),
      cycle: String(obj.cycle ?? cycle),
      upper: num(obj.upper),
      lower: num(obj.lower),
      strategy: typeof obj.strategy === "object" && obj.strategy !== null
        ? (obj.strategy as AiAnalysis["strategy"])
        : undefined,
      usage,
      source: "llm",
      generatedAt: nowSec,
    };
  } catch {
    // 网络/解析失败时退化为离线分析桩，不中断闭环
    return analyzeWithAi({ ...input, cfg: null });
  } finally {
    clearTimeout(timer);
  }
}
