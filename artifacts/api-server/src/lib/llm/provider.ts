/**
 * 统一的大模型提供商抽象
 *
 * 支持：
 *   - Fireworks AI（默认 —— 保持原有行为，无需改动配置）
 *   - AMD Developer Cloud / vLLM（通过 LLM_PROVIDER=amd 或 LLM_BASE_URL 启用）
 *   - 任意 OpenAI 兼容端点（BYOK —— 设置 LLM_BASE_URL + LLM_API_KEY + LLM_MODEL）
 *
 * 环境变量：
 *   LLM_PROVIDER    = "fireworks"（默认）| "amd" | "openai" | "custom"
 *   LLM_BASE_URL    = 覆盖基础 URL（如 http://your-mi300x:8000/v1）
 *   LLM_API_KEY     = 覆盖 API 密钥
 *   LLM_MODEL       = 覆盖模型名称
 */

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  provider: "fireworks" | "amd" | "openai" | "custom";
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  tool_calls?: unknown;
}

export interface LlmStreamEvent {
  type: "delta" | "done" | "error";
  content?: string;
  error?: string;
}

// ── 默认提供商 ────────────────────────────────────────────────────────────────

const FIREWORKS_BASE = "https://api.fireworks.ai/inference/v1";
const FIREWORKS_MODEL = "accounts/fireworks/models/deepseek-v4-pro";

// AMD Developer Cloud —— MI300X 上的 vLLM 默认模型
const AMD_DEFAULT_BASE = "http://localhost:8000/v1";
// 重要：保持与 .env.amd 中 LLM_MODEL 默认值同步。
// 该常量是非 Docker 路径（裸机）的兜底；Docker 路径使用 compose 文件中的
// ${LLM_MODEL:-...} + .env.amd。两者必须一致，以保证不同部署模式行为相同。
const AMD_DEFAULT_MODEL = "google/gemma-4-26B-A4B-it";

// ── 从环境变量解析配置 ────────────────────────────────────────────────────────

export function resolveLlmConfig(): LlmConfig {
  const provider = (process.env.LLM_PROVIDER || "fireworks") as LlmConfig["provider"];

  switch (provider) {
    case "amd":
      return {
        provider: "amd",
        baseUrl: process.env.LLM_BASE_URL || AMD_DEFAULT_BASE,
        apiKey: process.env.LLM_API_KEY || "not-needed",
        model: process.env.LLM_MODEL || AMD_DEFAULT_MODEL,
      };
    case "openai":
      return {
        provider: "openai",
        baseUrl: process.env.LLM_BASE_URL || "https://api.openai.com/v1",
        apiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "",
        model: process.env.LLM_MODEL || "gpt-4o",
      };
    case "custom":
      return {
        provider: "custom",
        baseUrl: process.env.LLM_BASE_URL || FIREWORKS_BASE,
        apiKey: process.env.LLM_API_KEY || process.env.FIREWORKS_API_KEY || "",
        model: process.env.LLM_MODEL || FIREWORKS_MODEL,
      };
    case "fireworks":
    default:
      return {
        provider: "fireworks",
        baseUrl: process.env.LLM_BASE_URL || FIREWORKS_BASE,
        apiKey: process.env.LLM_API_KEY || process.env.FIREWORKS_API_KEY || "",
        model: process.env.LLM_MODEL || FIREWORKS_MODEL,
      };
  }
}

// ── 流式对话补全 ──────────────────────────────────────────────────────────────

export async function* streamChatCompletion(
  messages: ChatMessage[],
  options?: {
    maxTokens?: number;
    temperature?: number;
    config?: LlmConfig;
  },
): AsyncGenerator<LlmStreamEvent> {
  const config = options?.config || resolveLlmConfig();

  if (!config.apiKey && config.provider !== "amd") {
    yield { type: "error", error: `Missing API key for provider "${config.provider}". Set LLM_API_KEY or FIREWORKS_API_KEY.` };
    return;
  }

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    max_tokens: options?.maxTokens ?? 1024,
    temperature: options?.temperature ?? 0.3,
    stream: true,
  };

  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey && config.apiKey !== "not-needed"
          ? { Authorization: `Bearer ${config.apiKey}` }
          : {}),
      },
      body: JSON.stringify(body),
    });
  } catch (err: any) {
    yield { type: "error", error: `LLM request failed: ${err.message}` };
    return;
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => "Unknown error");
    yield { type: "error", error: `LLM HTTP ${response.status}: ${errorText.slice(0, 200)}` };
    return;
  }

  if (!response.body) {
    yield { type: "error", error: "No response body from LLM" };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data: ")) continue;
        const data = trimmed.slice(6);
        if (data === "[DONE]") {
          yield { type: "done" };
          return;
        }
        try {
          const json = JSON.parse(data);
          const delta = json.choices?.[0]?.delta?.content;
          if (delta) yield { type: "delta", content: delta };
          if (json.choices?.[0]?.finish_reason === "stop") {
            yield { type: "done" };
            return;
          }
        } catch {
          // 跳过格式错误的分块
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  yield { type: "done" };
}

// ── 非流式对话补全 ────────────────────────────────────────────────────────────

export async function chatCompletion(
  messages: ChatMessage[],
  options?: {
    maxTokens?: number;
    temperature?: number;
    config?: LlmConfig;
  },
): Promise<string> {
  const config = options?.config || resolveLlmConfig();

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    max_tokens: options?.maxTokens ?? 1024,
    temperature: options?.temperature ?? 0.3,
    stream: false,
  };

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(config.apiKey && config.apiKey !== "not-needed"
        ? { Authorization: `Bearer ${config.apiKey}` }
        : {}),
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "Unknown error");
    throw new Error(`LLM HTTP ${response.status}: ${errorText.slice(0, 200)}`);
  }

  const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json.choices?.[0]?.message?.content ?? "";
}
