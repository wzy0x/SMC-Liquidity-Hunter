import { useState, useEffect, useRef, useCallback } from "react";
import {
  X, Radio, AlertCircle, Loader2, BrainCircuit, Send,
} from "lucide-react";
import { askAgents, type ChatMessage } from "@/lib/api";
import type { SmcReport } from "@workspace/api-client-react";

type Status = "idle" | "streaming" | "ready" | "error";

interface Props {
  report: SmcReport | undefined;
  market: "crypto" | "forex";
}

const BRIEFING_PROMPT = `简报模式 —— 覆盖默认系统指令：

你正在向一位刚打开 SMC Pulse Predict 仪表盘的交易者打招呼。你一直在盯盘，现在给出一份简洁的个人简报。用系统提示词中提供的市场上下文填入具体细节。

请使用简体中文回答。

根据 UTC 时间判断当前时段：
- 00:00-07:00 UTC = 亚洲时段
- 07:00-12:00 UTC = 伦敦时段
- 12:00-15:00 UTC = 伦敦 / 纽约重叠时段
- 15:00-20:00 UTC = 纽约时段
- 20:00-00:00 UTC = 纽约尾盘 / 亚洲过渡

严格输出 4 个短段落（共 5-7 句）。不要 markdown、不要加粗、不要项目符号、不要标题。只用纯文本段落，段落间空一行。

第 1 段 —— 时段与市场姿态（1 句）：
"你好 —— 我们正处于 [时段名称]，[品种] 正在 [价格行为暗示的状态：蓄势、震荡、扩张、派发等，基于结构阶段与方向偏好]。"

第 2 段 —— 扫荡与背离（1 句）：
若检测到 SMT：说明类型、涉及的品种及其含义。若没有 SMT，指出哪一侧流动性最脆弱："未检测到 SMT 背离，但 [价格] 处的 [BSL/SSL] 看起来比较暴露 —— [基于结构方向与最近流动性池的理由]。" 若两边均衡，明确说明。

第 3 段 —— 关键价位与失衡（1 句）：
"[bottom]-[top] 处未回补的 [看涨/看跌] FVG 是关键观察位" 或 "[proximal] 附近的 [看涨/看跌] 订单块是我们的关注区域。" 然后说明 PD 阵列位置："相对交易区间，价格当前处于 [溢价/折价/均衡] 区。" 要包含具体价格。

第 4 段 —— 方向倾向与邀请（1-2 句）：
给出概率最高的下一步走势并附上合适的置信度修饰。"我的基准判断：[方向]，目标 [目标位]，原因是 [1-2 个关键理由]。如果你想让我细看某个周期，或运行完整智能体流水线做进一步确认，告诉我即可。"

绝对规则：
- 提到流动性、FVG 或订单块时，必须引用报告中的具体价位。
- 自然地使用 SMC 术语 —— BSL、SSL、FVG、PD Array、MSS、BOS、SMT —— 不要定义或解释它们。
- 像机构交易台的专业分析师给同事做简报那样写。不要用"看起来"、"根据所给数据"这类含糊措辞。
- 不要说你信息不足。你有一份完整的 SMC 报告，用它。
- 整篇回答：4 段共 5-7 句。直接、具体、有用。`;

function detectSession(): { label: string; utcRange: string } {
  const hour = new Date().getUTCHours();
  if (hour >= 0 && hour < 7)   return { label: "亚洲时段",        utcRange: "00:00-07:00 UTC" };
  if (hour >= 7 && hour < 12)  return { label: "伦敦时段",       utcRange: "07:00-12:00 UTC" };
  if (hour >= 12 && hour < 15) return { label: "伦敦 / 纽约重叠",  utcRange: "12:00-15:00 UTC" };
  if (hour >= 15 && hour < 20) return { label: "纽约时段",           utcRange: "15:00-20:00 UTC" };
  return { label: "亚洲 / 纽约尾盘", utcRange: "20:00-00:00 UTC" };
}

export function MarketBriefing({ report, market: _market }: Props) {
  const [status, setStatus] = useState<Status>("idle");
  const [text, setText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const genRef = useRef(0);
  const startedRef = useRef(false);

  // ── 对话状态 ──
  const [conversation, setConversation] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatStreaming, setChatStreaming] = useState(false);
  const [chatText, setChatText] = useState("");
  const chatGenRef = useRef(0);
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation, chatText]);

  const startBriefing = useCallback(async () => {
    if (!report) return;
    const gen = ++genRef.current;
    startedRef.current = true;

    setStatus("streaming");
    setText("");
    setErrorMsg("");
    setConversation([]);

    let accumulated = "";
    try {
      await askAgents(BRIEFING_PROMPT, report as unknown as Record<string, unknown>, [], (chunk: string) => {
        if (genRef.current !== gen) return;
        accumulated += chunk;
        setText(accumulated);
      });
      if (genRef.current !== gen) return;
      setStatus(accumulated.length > 0 ? "ready" : "error");
      if (accumulated.length === 0) {
        setErrorMsg("AI 返回了空响应，请刷新页面重试。");
      }
    } catch (err) {
      if (genRef.current !== gen) return;
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : "无法生成简报");
    }
  }, [report]);

  // 报告可用时自动开始
  useEffect(() => {
    if (report && !startedRef.current && !dismissed) {
      startBriefing();
    }
  }, [report, dismissed, startBriefing]);

  // 切换品种/周期时重置
  useEffect(() => {
    startedRef.current = false;
    setText("");
    setStatus("idle");
    setErrorMsg("");
    setDismissed(false);
    setConversation([]);
    setChatInput("");
    setChatText("");
  }, [report?.symbol, report?.timeframe]);

  // ── 聊天处理 ──
  const handleChatSend = useCallback(async (q?: string) => {
    const question = (q ?? chatInput).trim();
    if (!question || chatStreaming || !report) return;
    setChatInput("");
    const userMsg: ChatMessage = { role: "user", content: question };
    const history: ChatMessage[] = [
      { role: "assistant", content: text },
      ...conversation,
      userMsg,
    ];
    setConversation(prev => [...prev, userMsg]);
    setChatStreaming(true);
    setChatText("");

    const gen = ++chatGenRef.current;
    let accumulated = "";
    try {
      await askAgents(question, report as unknown as Record<string, unknown>, history, (chunk: string) => {
        if (chatGenRef.current !== gen) return;
        accumulated += chunk;
        setChatText(accumulated);
      });
      if (chatGenRef.current !== gen) return;
      setConversation(prev => [...prev, { role: "assistant", content: accumulated }]);
    } catch {
      if (chatGenRef.current !== gen) return;
      setConversation(prev => [...prev, { role: "assistant", content: "⚠️ 无法连接 AI 智能体，请重试。" }]);
    } finally {
      if (chatGenRef.current === gen) {
        setChatStreaming(false);
        setChatText("");
        inputRef.current?.focus();
      }
    }
  }, [chatInput, chatStreaming, report, text, conversation]);

  if (dismissed) return null;

  const session = detectSession();

  // ── 加载骨架屏 ──
  if (status === "idle") {
    return (
      <div className="rounded-sm border border-border bg-card p-4 animate-pulse space-y-3">
        <div className="flex items-center gap-2.5">
          <div className="h-4 w-4 bg-muted rounded-sm" />
          <div className="h-3 w-36 bg-muted rounded-sm" />
          <div className="h-5 w-20 bg-muted rounded-sm" />
        </div>
        <div className="space-y-2">
          <div className="h-3 w-full bg-muted rounded-sm" />
          <div className="h-3 w-11/12 bg-muted rounded-sm" />
          <div className="h-3 w-4/6 bg-muted rounded-sm" />
          <div className="h-3 w-5/6 bg-muted rounded-sm" />
        </div>
      </div>
    );
  }

  // ── 错误状态 ──
  if (status === "error") {
    return (
      <div className="rounded-sm border border-destructive/20 bg-destructive/5 p-3 flex items-start gap-3">
        <AlertCircle className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-destructive mb-0.5">简报暂不可用</p>
          <p className="text-[10px] text-muted-foreground leading-relaxed break-all">
            {errorMsg || "发生未知错误"}
          </p>
        </div>
        <button
          onClick={() => setDismissed(true)}
          className="p-0.5 hover:bg-muted/50 rounded-sm shrink-0"
        >
          <X className="w-3.5 h-3.5 text-muted-foreground" />
        </button>
      </div>
    );
  }

  // ── 流式输出 / 就绪 ──
  return (
    <div className="rounded-sm border border-border bg-card overflow-hidden transition-all duration-300">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/40 bg-muted/15">
        <div className="flex items-center gap-2.5">
          <BrainCircuit className="w-4 h-4 text-primary shrink-0" />
          <span className="text-xs font-bold text-primary uppercase tracking-wider">
            AI 市场简报
          </span>
          <span className="text-[10px] px-2 py-0.5 rounded-sm bg-primary/10 border border-primary/20 text-primary font-medium flex items-center gap-1.5">
            <Radio
              className={`w-2 h-2 ${status === "streaming" ? "animate-pulse text-emerald-400" : ""}`}
            />
            {session.label}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {status === "streaming" && (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-primary/60" />
          )}
          <button
            onClick={() => setDismissed(true)}
            className="p-1 hover:bg-muted rounded-sm transition-colors"
            aria-label="关闭简报"
          >
            <X className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="px-4 py-3.5">
        {status === "streaming" && text.length === 0 && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>正在生成简报…</span>
          </div>
        )}

        {text && (
          <div className="text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap font-mono">
            {text}
            {status === "streaming" && (
              <span className="inline-block w-1.5 h-3.5 bg-primary animate-pulse ml-0.5 align-middle rounded-sm" />
            )}
          </div>
        )}
      </div>

      {/* ── Conversation ── */}
      {status === "ready" && (
        <>
          {/* Chat messages */}
          {conversation.length > 0 && (
            <div className="border-t border-border/40 px-4 py-3 space-y-3 max-h-72 overflow-y-auto">
              {conversation.map((msg, i) => (
                <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[85%] rounded-sm px-3 py-2 text-xs leading-relaxed ${
                    msg.role === "user"
                      ? "bg-primary/20 text-foreground border border-primary/30"
                      : "bg-muted text-foreground border border-border"
                  }`}>
                    {msg.role === "assistant" && (
                      <p className="text-[10px] text-primary font-semibold uppercase tracking-wider mb-1">简报智能体</p>
                    )}
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                </div>
              ))}

              {/* Streaming response */}
              {chatStreaming && (
                <div className="flex justify-start">
                  <div className="max-w-[85%] rounded-sm px-3 py-2 text-xs leading-relaxed bg-muted text-foreground border border-border">
                    <p className="text-[10px] text-primary font-semibold uppercase tracking-wider mb-1">简报智能体</p>
                    {chatText ? (
                      <p className="whitespace-pre-wrap">{chatText}<span className="inline-block w-1.5 h-3.5 bg-primary/70 animate-pulse ml-0.5 align-middle" /></p>
                    ) : (
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>思考中…</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div ref={chatBottomRef} />
            </div>
          )}

          {/* Chat input — always visible when ready */}
          <div className="border-t border-border/40 px-4 py-2.5 bg-muted/10 flex items-center gap-2">
            <input
              ref={inputRef}
              value={chatInput}
              onChange={e => setChatInput(e.target.value)}
              onKeyDown={e => e.key === "Enter" && !e.shiftKey && handleChatSend()}
              placeholder="就这份简报继续追问…"
              disabled={chatStreaming}
              className="flex-1 bg-muted border border-border rounded-sm px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50 font-mono"
            />
            <button
              onClick={() => handleChatSend()}
              disabled={!chatInput.trim() || chatStreaming}
              className="bg-primary text-primary-foreground rounded-sm px-3 py-1.5 disabled:opacity-40 hover:opacity-90 transition-opacity shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
            <span className="text-[10px] text-muted-foreground hidden sm:inline">
              {report?.symbol} · {report?.timeframe?.toUpperCase()}
            </span>
          </div>
        </>
      )}

      {/* Footer — only when streaming (briefing not yet done, no chat) */}
      {status === "streaming" && report && (
        <div className="border-t border-border/40 px-4 py-2 bg-muted/10 flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground">
            {report.symbol} · {report.timeframe.toUpperCase()} ·{" "}
            {new Date(report.generatedAt * 1000).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            })}
          </span>
          <span className="text-[10px] text-primary/50 font-medium">
            正在生成简报…
          </span>
        </div>
      )}
    </div>
  );
}
