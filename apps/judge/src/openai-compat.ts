/**
 * OpenAI-compatible chat-completions provider for Judge.ai (e.g. Grafilab serving Qwen).
 *
 * Configured with JUDGE_LLM_BASE_URL, JUDGE_LLM_API_KEY and JUDGE_LLM_MODEL. When set, it takes
 * priority over the Claude path for Judge.ai reviews. Structured output is requested with
 * `response_format: json_schema` and the schema is also stated in the system prompt, because
 * not every compatible server enforces it. The reply is validated with the same zod schema as
 * the Claude path, so a bad reply becomes an `incomplete` report, never a wrong `complete` one.
 *
 * Uses plain `fetch` (Node >= 20); no extra SDK dependency.
 */
import * as z from "zod/v4";
import type { StructuredResult } from "./claude.js";

export const OPENAI_MAX_TOKENS = 16_000;
/** Reasoning models can think for a while on a full battle prompt. */
export const OPENAI_TIMEOUT_MS = 300_000;

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** Reads the JUDGE_LLM_* variables. Null when no key is set; throws if the key is set but the rest is not. */
export function judgeLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const apiKey = env.JUDGE_LLM_API_KEY?.trim();
  if (!apiKey) return null;
  const baseUrl = env.JUDGE_LLM_BASE_URL?.trim();
  const model = env.JUDGE_LLM_MODEL?.trim();
  const missing = [!baseUrl && "JUDGE_LLM_BASE_URL", !model && "JUDGE_LLM_MODEL"].filter(Boolean);
  if (missing.length) throw new Error(`JUDGE_LLM_API_KEY is set but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} missing in .env`);
  return { baseUrl: baseUrl!.replace(/\/+$/, ""), apiKey, model: model! };
}

export interface OpenAIRequest {
  model: string;
  temperature: number;
  top_p: number;
  max_tokens: number;
  response_format: { type: "json_schema"; json_schema: { name: string; strict: boolean; schema: unknown } };
  messages: { role: "system" | "user"; content: string }[];
}

export function buildOpenAIRequest(opts: { model: string; system: string; user: string; schema: z.ZodType; name: string }): OpenAIRequest {
  const jsonSchema = z.toJSONSchema(opts.schema);
  const system =
    `${opts.system}\n\n` +
    `Output format: respond with exactly one JSON object and nothing else (no prose, no markdown, no code fences). ` +
    `It must match this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
  return {
    model: opts.model,
    // Recommended sampling for Qwen thinking models (as in the provider's example).
    temperature: 0.6,
    top_p: 0.95,
    max_tokens: OPENAI_MAX_TOKENS,
    response_format: { type: "json_schema", json_schema: { name: opts.name, strict: true, schema: jsonSchema } },
    messages: [
      { role: "system", content: system },
      { role: "user", content: opts.user },
    ],
  };
}

/** An HTTP error response from the provider. */
export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LlmHttpError";
  }
}

/** A network failure or timeout reaching the provider. */
export class LlmConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConnectionError";
  }
}

/** Removes reasoning tags and code fences some servers leave around the JSON. */
export function extractJsonText(content: string): string {
  let t = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!.trim();
  if (!t.startsWith("{")) {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a !== -1 && b > a) t = t.slice(a, b + 1);
  }
  return t;
}

interface ChatCompletion {
  model?: string;
  choices?: { finish_reason?: string | null; message?: { content?: string | null; refusal?: string | null } }[];
  error?: { message?: string } | string;
}

/** Sends one request and classifies the reply like `runStructured`. HTTP/network failures throw typed errors. */
export async function runOpenAIStructured<S extends z.ZodType>(
  cfg: LlmConfig,
  req: OpenAIRequest,
  schema: S,
  fetchImpl: typeof fetch = fetch,
): Promise<StructuredResult<z.infer<S>>> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
    });
  } catch (e) {
    throw new LlmConnectionError(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  }
  const body = await res.text();
  let j: ChatCompletion | null = null;
  try {
    j = JSON.parse(body) as ChatCompletion;
  } catch {
    // handled below
  }
  if (!res.ok || !j || j.error) {
    const detail = j?.error ? (typeof j.error === "string" ? j.error : j.error.message ?? JSON.stringify(j.error)) : body.slice(0, 300);
    throw new LlmHttpError(res.status, detail || res.statusText);
  }

  const servedBy = j.model ?? cfg.model;
  const choice = j.choices?.[0];
  const msg = choice?.message;
  if (msg?.refusal) return { kind: "refusal", category: null, explanation: msg.refusal, servedBy };
  if (choice?.finish_reason === "content_filter") return { kind: "refusal", category: "content_filter", explanation: null, servedBy };

  const raw = msg?.content ?? "";
  const stopReason = choice?.finish_reason ?? null;
  if (stopReason === "length") return { kind: "invalid", reason: "response truncated at max_tokens", stopReason, rawText: raw, servedBy };
  if (!raw.trim()) return { kind: "invalid", reason: "empty response content", stopReason, rawText: raw, servedBy };

  const text = extractJsonText(raw);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "invalid", reason: "structured output was not valid JSON", stopReason, rawText: raw, servedBy };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { kind: "invalid", reason: `schema mismatch: ${parsed.error.message}`, stopReason, rawText: raw, servedBy };
  return { kind: "ok", value: parsed.data, servedBy, rawText: raw };
}

/** Human-readable classification of a provider error, or null for anything else (programmer errors). */
export function describeLlmError(e: unknown): string | null {
  if (e instanceof LlmConnectionError) return `connection error: ${e.message}`;
  if (!(e instanceof LlmHttpError)) return null;
  const s = e.status;
  const kind =
    s === 401 ? "authentication failed" : s === 403 ? "permission denied" : s === 404 ? "not found" : s === 429 ? "rate limited" : s === 400 ? "bad request" : s >= 500 ? "server error" : "API error";
  return `${kind} (${s}): ${e.message}`;
}
