import { Router, type IRouter } from "express";
import type { Request, Response } from "express";
import { resolveLlmConfig } from "../lib/llm/provider.js";

const router: IRouter = Router();

function buildSystemPrompt(report: Record<string, unknown>): string {
  const r = report as {
    symbol: string;
    market: string;
    timeframe: string;
    currentPrice: number;
    structure: { trend: string; bias: string; confidence: number; breaks: Array<{ type: string; direction: string; price: number }> };
    dailyBias: { bias: string; strength: number; consecutiveDays: number; referencedSwing: string | null };
    liquidity: { nearestBSL: { price: number; score: number } | null; nearestSSL: { price: number; score: number } | null; pools: Array<{ type: string; price: number; touches: number; wasSwept: boolean; session: string | null }> };
    orderBlocks: Array<{ type: string; proximal: number; distal: number; valid: boolean; isMitigated: boolean; isBreaker: boolean; hasFvg: boolean; strength: number }>;
    fvg: Array<{ type: string; top: number; bottom: number; fillFraction: number; isInversion: boolean }>;
    pdArray: { currentBias: string; equilibrium: number; dealingRange: { high: number; low: number; timeframe: string } };
    smt: { detected: boolean; type: string | null; confidence: number; primarySymbol: string | null; correlatedSymbol: string | null };
    draw: Array<{ label: string; score: number; direction: string }>;
  };

  const recentBreaks  = (r.structure.breaks ?? []).slice(-3).map(b => `${b.type} ${b.direction} @ ${b.price}`).join(", ") || "none";
  const bslInfo       = r.liquidity.nearestBSL ? `BSL @ ${r.liquidity.nearestBSL.price} (score ${r.liquidity.nearestBSL.score.toFixed(2)})` : "none";
  const sslInfo       = r.liquidity.nearestSSL ? `SSL @ ${r.liquidity.nearestSSL.price} (score ${r.liquidity.nearestSSL.score.toFixed(2)})` : "none";
  const liveOBs       = (r.orderBlocks ?? []).filter(ob => ob.valid && !ob.isMitigated).slice(0, 5)
    .map(ob => `${ob.type} OB ${ob.proximal}→${ob.distal}${ob.hasFvg ? " +FVG" : ""}${ob.isBreaker ? " BREAKER" : ""}`).join(", ") || "none";
  const unfilledFVGs  = (r.fvg ?? []).filter(g => g.fillFraction < 0.5).slice(-5)
    .map(g => `${g.type} FVG ${g.bottom}–${g.top} (${Math.round(g.fillFraction * 100)}% filled)${g.isInversion ? " INV" : ""}`).join(", ") || "none";
  const topDraws      = (r.draw ?? []).slice(0, 3).map(d => `${d.label} (score ${d.score.toFixed(2)})`).join(", ");
  const smtLine       = r.smt.detected ? `DETECTED — ${r.smt.type} (${Math.round(r.smt.confidence * 100)}% confidence) between ${r.smt.primarySymbol} / ${r.smt.correlatedSymbol}` : "Not detected";
  const liquidityPools = (r.liquidity.pools ?? []).slice(0, 8)
    .map(p => `${p.type} @ ${p.price} (${p.touches}x${p.session ? " " + p.session : ""}${p.wasSwept ? " SWEPT" : ""})`).join(", ");

  return `You are an expert SMC (Smart Money Concepts) and ICT analyst embedded in "SMC Pulse Predict — Liquidity Hunter". You have access to a live market analysis report and you help traders understand the current institutional narrative.

CURRENT MARKET CONTEXT:
- Symbol: ${r.symbol} (${r.market})
- Timeframe: ${r.timeframe}
- Current Price: ${r.currentPrice}

MARKET STRUCTURE:
- Trend: ${r.structure.trend} | Bias: ${r.structure.bias} | Confidence: ${Math.round(r.structure.confidence * 100)}%
- Recent Breaks: ${recentBreaks}

DAILY BIAS:
- ${r.dailyBias.bias} | Strength: ${Math.round(r.dailyBias.strength * 100)}% | Consecutive: ${r.dailyBias.consecutiveDays} days
- Swing Reference: ${r.dailyBias.referencedSwing ?? "none"}

LIQUIDITY MAP:
- Nearest BSL (Buy-Side): ${bslInfo}
- Nearest SSL (Sell-Side): ${sslInfo}
- Active Pools: ${liquidityPools}

ORDER BLOCKS (Live/Unmitigated):
- ${liveOBs}

FAIR VALUE GAPS (Unfilled):
- ${unfilledFVGs}

PD ARRAY:
- Current Position: ${r.pdArray.currentBias}
- Equilibrium: ${r.pdArray.equilibrium}
- Dealing Range (${r.pdArray.dealingRange.timeframe}): ${r.pdArray.dealingRange.low} – ${r.pdArray.dealingRange.high}

SMT DIVERGENCE:
- ${smtLine}

TOP DRAW ON LIQUIDITY TARGETS:
- ${topDraws}

INSTRUCTIONS:
- Answer as a focused SMC/ICT analyst. Be precise and reference actual price levels from the context above.
- Do not give financial advice or buy/sell signals.
- Explain concepts clearly using SMC terminology.
- If asked about invalidation, be specific about what price action would negate the current thesis.
- Keep answers concise but thorough — 3–6 sentences unless more detail is requested.
- Always respond in Simplified Chinese (简体中文).`;
}

// ── /agents/ask —— 带报告上下文的流式问答 ────────────────────────────────────

router.post("/agents/ask", async (req: Request, res: Response): Promise<void> => {
  const { question, report, history = [] } = req.body as {
    question: string;
    report: Record<string, unknown>;
    history: Array<{ role: "user" | "assistant"; content: string }>;
  };

  if (!question || typeof question !== "string") {
    res.status(400).json({ error: "question is required" });
    return;
  }

  if (!report || typeof report !== "object") {
    res.status(400).json({ error: "report context is required" });
    return;
  }

  const llmConfig = resolveLlmConfig();
  if (!llmConfig.apiKey && llmConfig.provider !== "amd") {
    res.status(500).json({ error: "AI not configured — set FIREWORKS_API_KEY or LLM_API_KEY" });
    return;
  }

  const messages = [
    ...history.slice(-8),
    { role: "user" as const, content: question },
  ];

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  try {
    const response = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(llmConfig.apiKey && llmConfig.apiKey !== "not-needed"
          ? { Authorization: `Bearer ${llmConfig.apiKey}` }
          : {}),
      },
      body: JSON.stringify({
        model: llmConfig.model,
        stream: true,
        max_tokens: 1024,
        messages: [
          { role: "system", content: buildSystemPrompt(report) },
          ...messages,
        ],
      }),
    });

    if (!response.ok || !response.body) {
      const text = await response.text();
      res.write(`data: ${JSON.stringify({ error: `AI error: ${response.status} ${text}` })}\n\n`);
      res.end();
      return;
    }

    const reader  = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer    = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "data: [DONE]") continue;
        if (!trimmed.startsWith("data: ")) continue;
        try {
          const json  = JSON.parse(trimmed.slice(6));
          const delta = json.choices?.[0]?.delta?.content;
          if (delta) res.write(`data: ${JSON.stringify({ content: delta })}\n\n`);
        } catch { /* skip malformed chunk */ }
      }
    }

    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (err) {
    req.log.error({ err }, "Agent ask failed");
    res.write(`data: ${JSON.stringify({ error: "Stream error" })}\n\n`);
    res.end();
  }
});

// ── /agents/pipeline —— 顺序多智能体分析 ─────────────────────────────────────

router.post("/agents/pipeline", async (req: Request, res: Response): Promise<void> => {
  const { report } = req.body as { report: Record<string, unknown> };

  if (!report) {
    res.status(400).json({ error: "report is required" });
    return;
  }

  const llmConfig = resolveLlmConfig();
  if (!llmConfig.apiKey && llmConfig.provider !== "amd") {
    res.status(500).json({ error: "AI not configured — set FIREWORKS_API_KEY or LLM_API_KEY" });
    return;
  }

  const systemPrompt = buildSystemPrompt(report);

  const agentPrompts: Array<{ agent: string; prompt: string }> = [
    {
      agent: "Structure Agent",
      prompt: "请用简体中文，用 2–3 句话描述当前市场结构：谁在掌控市场、最近一次 MSS/BOS、以及该方向偏好对下一步走势的含义。请给出具体价位。",
    },
    {
      agent: "Liquidity Agent",
      prompt: "请用简体中文，用 2–3 句话指出最重要的买方与卖方流动性位于何处、下一处更可能被猎杀的是哪一侧以及原因。引用具体价位。",
    },
    {
      agent: "FVG Agent",
      prompt: "请用简体中文，用 2–3 句话指出最重要的未回补 FVG，并说明价格在延续前是否可能去回补，还是会作为延续型缺口保留。",
    },
    {
      agent: "Confluence Agent",
      prompt: "请用简体中文，用 3–4 句话综合所有智能体并给出最终叙事：最高概率的流动性目标是什么、有哪些确认因素、什么价格行为会使其失效。",
    },
  ];

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  // 累积每个智能体的完整流式输出，让共振智能体可以基于前几个智能体
  // 实际说出的内容做综合，而不是重读它们共同起步时的同一份 SmcReport。
  // 这才让流水线成为真正的多步链条，而不是四次独立的单轮调用。
  const priorOutputs: Array<{ agent: string; text: string }> = [];

  for (const { agent, prompt } of agentPrompts) {
    res.write(`data: ${JSON.stringify({ agent, type: "start" })}\n\n`);

    // 共振智能体会收到 结构、流动性、FVG 三个智能体的真实输出。
    // 前面的智能体保持原有提示词不变。
    const userContent = priorOutputs.length
      ? `Previous agents in this pipeline produced the following analyses. Synthesize your answer from THESE outputs (not from the raw report):\n\n` +
        priorOutputs.map((o) => `### ${o.agent}\n${o.text}`).join("\n\n") +
        `\n\nNow, as the Confluence Agent: ${prompt}`
      : prompt;

    try {
      const response = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(llmConfig.apiKey && llmConfig.apiKey !== "not-needed"
            ? { Authorization: `Bearer ${llmConfig.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model: llmConfig.model,
          stream: true,
          max_tokens: 512,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
        }),
      });

      if (!response.ok || !response.body) {
        res.write(`data: ${JSON.stringify({ agent, type: "error", content: `Error ${response.status}` })}\n\n`);
        continue;
      }

      const reader  = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer    = "";
      let agentText = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === "data: [DONE]") continue;
          if (!trimmed.startsWith("data: ")) continue;
          try {
            const json  = JSON.parse(trimmed.slice(6));
            const delta = json.choices?.[0]?.delta?.content;
            if (delta) {
              agentText += delta;
              res.write(`data: ${JSON.stringify({ agent, type: "delta", content: delta })}\n\n`);
            }
          } catch { /* skip */ }
        }
      }

      priorOutputs.push({ agent, text: agentText });
      res.write(`data: ${JSON.stringify({ agent, type: "done" })}\n\n`);
    } catch (err) {
      req.log.error({ err, agent }, "Pipeline agent failed");
      res.write(`data: ${JSON.stringify({ agent, type: "error", content: "Agent failed" })}\n\n`);
    }
  }

  res.write(`data: ${JSON.stringify({ type: "pipeline_done" })}\n\n`);
  res.end();
});

export default router;
