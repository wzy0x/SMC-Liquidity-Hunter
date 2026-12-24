/**
 * 经验卡：自动复盘产出、按相关性与质量精选注入 AI Prompt。
 *
 * 参考思路：静态 + 实时经验卡按类别精选、episode 去重、控制 prompt 规模；
 * 这里简化为本地 jsonl 存储，并用 SMC 阶段作为行情周期分类。
 */
import fs from "node:fs";
import path from "node:path";
import type { SmcReport } from "../../artifacts/api-server/src/lib/smc/types.js";
import type { ExperienceCard } from "./types.js";

export const CYCLES = ["极速上涨", "上涨通道", "下跌通道", "极速下跌", "震荡区间"] as const;
export type Cycle = (typeof CYCLES)[number];

/** 静态经验卡层（随仓库提交，对标参考项目 knowledge/cards） */
export function staticCardsDir(): string {
  return path.resolve(process.cwd(), "research", "self-evolving", "knowledge", "cards");
}

/** 本机增量经验卡层（gitignore，对标参考项目 knowledge/cards_live） */
export function defaultCardsDir(): string {
  return path.resolve(process.cwd(), "research", "self-evolving", "knowledge", "cards_live");
}

export function cycleFromReport(report: SmcReport): Cycle {
  const { trend, phase } = report.structure;
  if (trend === "bullish") return phase === "expansion" ? "极速上涨" : "上涨通道";
  if (trend === "bearish") return phase === "expansion" ? "极速下跌" : "下跌通道";
  return "震荡区间";
}

function readCardsFromDir(dir: string): ExperienceCard[] {
  if (!fs.existsSync(dir)) return [];
  const cards: ExperienceCard[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) {
    const content = fs.readFileSync(path.join(dir, file), "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        cards.push(JSON.parse(trimmed) as ExperienceCard);
      } catch {
        // 忽略损坏行
      }
    }
  }
  return cards;
}

/** 默认合并静态层 + 本机增量层，按 id 去重（静态优先）、按决策时间降序 */
export function loadCards(dir?: string, extraDir?: string): ExperienceCard[] {
  const dirs = dir
    ? (extraDir ? [dir, extraDir] : [dir])
    : [staticCardsDir(), defaultCardsDir()];
  const raw = dirs.flatMap(readCardsFromDir);
  const seen = new Set<string>();
  const cards: ExperienceCard[] = [];
  for (const c of raw) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    cards.push(c);
  }
  return cards.sort((a, b) => b.decisionTime - a.decisionTime);
}

export function appendCard(card: ExperienceCard, dir = defaultCardsDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  const safeCycle = card.cycle.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, "_") || "未分类";
  fs.appendFileSync(path.join(dir, `${safeCycle}.jsonl`), JSON.stringify(card) + "\n", "utf8");
}

function cardScore(c: ExperienceCard): number {
  return Math.abs(c.creditR) > 1e-9 ? c.creditR : c.r;
}

function episodeKey(c: ExperienceCard): string {
  return `${c.symbol}:${c.timeframe}:${c.episode}`;
}

export interface PromptContext {
  cycle: Cycle;
  symbol: string;
  timeframe: string;
}

function relevanceScore(c: ExperienceCard, ctx: PromptContext): number {
  let score = 0;
  if (c.cycle === ctx.cycle) score += 4;
  if (c.symbol === ctx.symbol) score += 2.5;
  if (c.timeframe === ctx.timeframe) score += 1.5;
  score += Math.min(1, Math.max(0, c.quality)) * 1.5;
  if (c.reviewSource === "auto_trade_review") score += 1;
  return score;
}

/** 精选盈亏样本给 AI Prompt，同 episode 去重，控制 token 规模 */
export function promptExamples(
  cards: ExperienceCard[],
  ctx: PromptContext,
  maxPerSide = 3,
): string {
  if (maxPerSide <= 0) return "";
  const wins: ExperienceCard[] = [];
  const losses: ExperienceCard[] = [];
  for (const c of cards) {
    const s = cardScore(c);
    if (Math.abs(s) <= 1e-6) continue;
    (s > 0 ? wins : losses).push(c);
  }
  const byPriority = (a: ExperienceCard, b: ExperienceCard) =>
    relevanceScore(b, ctx) - relevanceScore(a, ctx) || b.decisionTime - a.decisionTime;
  wins.sort(byPriority);
  losses.sort(byPriority);

  const seen = new Set<string>();
  const pick = (list: ExperienceCard[]): ExperienceCard[] => {
    const out: ExperienceCard[] = [];
    for (const c of list) {
      if (out.length >= maxPerSide) break;
      const key = episodeKey(c);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
    return out;
  };
  const samples = [...pick(wins), ...pick(losses)];
  return samples
    .map((c, i) =>
      `[经验例${i + 1} 周期=${c.cycle} ${c.symbol} ${c.timeframe} ΔR=${cardScore(c).toFixed(2)} 整局=${c.outcome}] ` +
      `${c.zoneText} | 动作: ${c.setupType} ${c.side} | 理由: ${c.reason.slice(0, 160)}` +
      (c.evidence?.length ? ` | 证据: ${c.evidence.slice(0, 2).join("; ").slice(0, 180)}` : ""),
    )
    .join("\n");
}

/** 按入场形态汇总历史实绩，供 AI 与复盘调参使用 */
export function experienceSummary(cards: ExperienceCard[], ctx?: PromptContext): {
  total: number;
  winRate: number;
  avgNetR: number;
  avgCostR: number;
  bySetup: Array<{ setup: string; n: number; winRate: number; avgNetR: number }>;
} {
  const pool = ctx
    ? cards.filter((c) => c.cycle === ctx.cycle || c.symbol === ctx.symbol)
    : cards;
  const total = pool.length;
  if (total === 0) return { total: 0, winRate: 0, avgNetR: 0, avgCostR: 0, bySetup: [] };

  const wins = pool.filter((c) => cardScore(c) > 0).length;
  const avgNetR = pool.reduce((s, c) => s + cardScore(c), 0) / total;
  const avgCostR = pool.reduce((s, c) => s + c.costR, 0) / total;

  const groups = new Map<string, ExperienceCard[]>();
  for (const c of pool) {
    const list = groups.get(c.setupType) ?? [];
    list.push(c);
    groups.set(c.setupType, list);
  }
  const bySetup = [...groups.entries()]
    .map(([setup, list]) => ({
      setup,
      n: list.length,
      winRate: list.filter((c) => cardScore(c) > 0).length / list.length,
      avgNetR: list.reduce((s, c) => s + cardScore(c), 0) / list.length,
    }))
    .sort((a, b) => b.avgNetR - a.avgNetR || b.n - a.n);

  return { total, winRate: wins / total, avgNetR, avgCostR, bySetup };
}
