/**
 * One way to talk to a large language model, whoever makes it.
 *
 * Anthropic, OpenAI and Google each describe a tool and a tool call
 * differently. This file is the only place that knows the differences: it
 * takes one shape in and gives one shape back, so the assistant's agent
 * loop never branches on the provider. Changing provider is a setting.
 *
 * Nothing here reads the database or the request. It is given a key and a
 * model and it makes one HTTP call.
 */

export type Provider = "anthropic" | "openai" | "gemini" | "openrouter";

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. Keep it flat; every provider accepts that. */
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description: string; enum?: string[] }>;
    required?: string[];
  };
}

/** One turn of the conversation, in our own shape. */
export type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; calls: ToolCall[] }
  | { role: "tool"; callId: string; name: string; result: string };

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface Reply {
  text: string;
  calls: ToolCall[];
  tokensIn: number;
  tokensOut: number;
  /** The model's own name for itself, when it gives one. */
  model: string;
  stopped: "end" | "tools" | "length";
}

export class AiError extends Error {
  status: number;
  provider: Provider;
  constructor(provider: Provider, status: number, message: string) {
    super(message);
    this.name = "AiError";
    this.status = status;
    this.provider = provider;
  }
}

/* ------------------------------------------------------- free models ---
 *
 * OpenRouter publishes a shelf of models that cost nothing: a `:free` suffix
 * and a published price of zero at both ends. They are rate-limited rather
 * than billed, which is why `ai.dailyCallCap` exists beside the money cap —
 * a cap in dollars never bites on a model that is free, and somebody would
 * find that out by being cut off mid-afternoon with no idea why.
 *
 * Checked against https://openrouter.ai/api/v1/models. A model that leaves
 * the free shelf starts charging rather than failing, so the list is worth
 * re-checking; `ai.customModelId` takes anything OpenRouter will accept.
 */
export const FREE_MODELS: Array<{ id: string; label: string; contextK: number; note: string }> = [
  { id: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron 3 Ultra 550B", contextK: 1000,
    note: "The largest of the free ones. Slowest to answer, best at a question that needs several look-ups." },
  { id: "nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5 Super VL", contextK: 1000,
    note: "Reads images as well as text." },
  { id: "nvidia/nemotron-3.5-lightning:free", label: "Nemotron 3.5 Lightning", contextK: 1000,
    note: "Quickest to answer. Good for the short questions people actually ask." },
  { id: "meta/muse-ember-1.1:free", label: "Muse Ember 1.1", contextK: 1048,
    note: "The longest context on the free shelf." },
  { id: "google/gemma-4-31b-it:free", label: "Gemma 4 31B", contextK: 262,
    note: "Google's open model, instruction-tuned." },
  { id: "google/gemma-4-26b-a4b-it:free", label: "Gemma 4 26B", contextK: 262,
    note: "Smaller Gemma, faster and cheaper on rate limits." },
  { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", label: "Nemotron 3 Nano Omni (reasoning)", contextK: 256,
    note: "Small, and shows its working. Slower per answer than its size suggests." },
  { id: "recursive/flint-v1.1:free", label: "Flint v1.1", contextK: 262, note: "" },
  { id: "liquid/lfm-3-1.7b:free", label: "Liquid LFM 3 1.7B", contextK: 262,
    note: "Tiny. Fine for a one-line question, out of its depth on a real one." },
  { id: "scaledown/toolcall:free", label: "ScaleDown Toolcall", contextK: 1000,
    note: "Built for calling tools rather than for prose." },
];

/** A model whose price is published as nothing at both ends. */
export function isFreeModel(id: string | null | undefined): boolean {
  return typeof id === "string" && id.endsWith(":free");
}

export const PROVIDERS: Array<{ value: Provider; label: string; base: string; model: string; keyHint: string }> = [
  { value: "anthropic", label: "Claude (Anthropic)", base: "https://api.anthropic.com", model: "claude-opus-5", keyHint: "sk-ant-…" },
  { value: "openai", label: "OpenAI", base: "https://api.openai.com", model: "gpt-5", keyHint: "sk-…" },
  { value: "gemini", label: "Gemini (Google)", base: "https://generativelanguage.googleapis.com", model: "gemini-2.5-pro", keyHint: "AIza…" },
  /* One key, many companies' models, and a shelf of them that cost nothing.
     It speaks OpenAI's wire format, so the adapter below is shared. */
  { value: "openrouter", label: "OpenRouter (many models, some free)", base: "https://openrouter.ai/api",
    model: FREE_MODELS[0].id, keyHint: "sk-or-v1-…" },
];

export function providerOf(v: string | null | undefined): Provider {
  return v === "openai" || v === "gemini" || v === "openrouter" ? v : "anthropic";
}

export function defaultBase(p: Provider): string {
  return PROVIDERS.find((x) => x.value === p)!.base;
}

/* ---------------------------------------------------------------- price  */

/**
 * US dollars per million tokens. Prefix match, longest first.
 *
 * A model that is not on this list costs `null`, not zero: the product's
 * rule is that an unknown figure is never dressed up as a known one, and
 * "this month cost $0.00" would be a lie rather than a gap.
 */
const PRICES: Array<{ prefix: string; in: number; out: number }> = [
  { prefix: "claude-opus-5", in: 15, out: 75 },
  { prefix: "claude-sonnet-5", in: 3, out: 15 },
  { prefix: "claude-haiku-5", in: 1, out: 5 },
  { prefix: "claude-fable-5", in: 3, out: 15 },
  { prefix: "gpt-5-mini", in: 0.25, out: 2 },
  { prefix: "gpt-5", in: 1.25, out: 10 },
  { prefix: "gpt-4.1-mini", in: 0.4, out: 1.6 },
  { prefix: "gpt-4.1", in: 2, out: 8 },
  { prefix: "gpt-4o-mini", in: 0.15, out: 0.6 },
  { prefix: "gpt-4o", in: 2.5, out: 10 },
  { prefix: "gemini-2.5-flash", in: 0.3, out: 2.5 },
  { prefix: "gemini-2.5-pro", in: 1.25, out: 10 },
  { prefix: "gemini-2.0-flash", in: 0.1, out: 0.4 },
];

export function priceOf(model: string, tokensIn: number, tokensOut: number): number | null {
  /* A free model is the one place a zero here is a figure rather than a gap:
     the price is published as nothing at both ends, so nothing is what it
     cost. Everything else that is not on the list stays null, because a model
     we have no price for has not suddenly become free. */
  if (isFreeModel(model)) return 0;
  const hit = [...PRICES].sort((a, b) => b.prefix.length - a.prefix.length)
    .find((p) => model.startsWith(p.prefix));
  if (!hit) return null;
  return (tokensIn / 1e6) * hit.in + (tokensOut / 1e6) * hit.out;
}

/** What a model is allowed to write back, by how much thinking we asked for. */
function ceiling(effort: string): number {
  return effort === "high" ? 8000 : effort === "low" ? 1500 : 4000;
}

/* ----------------------------------------------------------------- call  */

export interface ChatOpts {
  provider: Provider;
  apiKey: string;
  base: string;
  model: string;
  system: string;
  turns: Turn[];
  tools: ToolSpec[];
  effort: string;
  /** Milliseconds. A model that has not answered by now is a failed answer. */
  timeoutMs?: number;
}

export async function chat(o: ChatOpts): Promise<Reply> {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 90_000);
  if (o.provider === "openai" || o.provider === "openrouter") return openai(o, timeout);
  if (o.provider === "gemini") return gemini(o, timeout);
  return anthropic(o, timeout);
}

async function post(
  provider: Provider, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    const why = e instanceof Error && e.name === "TimeoutError"
      ? "took too long to answer"
      : e instanceof Error ? e.message : "could not be reached";
    throw new AiError(provider, 504, `The model ${why}.`);
  }
  const text = await res.text();
  if (!res.ok) {
    /* The provider's own words, trimmed. They are the useful part when a key
       is wrong or a model name has been retired. */
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { error?: { message?: string } | string };
      const m = typeof j.error === "string" ? j.error : j.error?.message;
      if (m) detail = m;
    } catch { /* keep the raw text */ }
    throw new AiError(provider, res.status, detail);
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new AiError(provider, 502, "The model sent something that was not JSON.");
  }
}

/* ------------------------------------------------------------- anthropic */

async function anthropic(o: ChatOpts, signal: AbortSignal): Promise<Reply> {
  const messages: unknown[] = [];
  for (const t of o.turns) {
    if (t.role === "user") messages.push({ role: "user", content: t.text });
    else if (t.role === "assistant") {
      const content: unknown[] = [];
      if (t.text) content.push({ type: "text", text: t.text });
      for (const c of t.calls) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
      messages.push({ role: "assistant", content });
    } else {
      /* Anthropic wants every tool result on a user turn. Consecutive results
         are merged by the caller building them in order. */
      const last = messages[messages.length - 1] as { role: string; content: unknown[] } | undefined;
      const block = { type: "tool_result", tool_use_id: t.callId, content: t.result };
      if (last && last.role === "user" && Array.isArray(last.content)) last.content.push(block);
      else messages.push({ role: "user", content: [block] });
    }
  }

  const body = await post("anthropic", `${o.base.replace(/\/$/, "")}/v1/messages`, {
    "x-api-key": o.apiKey,
    "anthropic-version": "2023-06-01",
  }, {
    model: o.model,
    max_tokens: ceiling(o.effort),
    system: o.system,
    messages,
    tools: o.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
  }, signal);

  const content = (body.content ?? []) as Array<Record<string, unknown>>;
  const usage = (body.usage ?? {}) as Record<string, number>;
  const stop = String(body.stop_reason ?? "");
  return {
    text: content.filter((c) => c.type === "text").map((c) => String(c.text ?? "")).join("\n").trim(),
    calls: content.filter((c) => c.type === "tool_use").map((c) => ({
      id: String(c.id), name: String(c.name), args: (c.input ?? {}) as Record<string, unknown>,
    })),
    tokensIn: Number(usage.input_tokens ?? 0),
    tokensOut: Number(usage.output_tokens ?? 0),
    model: String(body.model ?? o.model),
    stopped: stop === "tool_use" ? "tools" : stop === "max_tokens" ? "length" : "end",
  };
}

/* ---------------------------------------------------------------- openai */

async function openai(o: ChatOpts, signal: AbortSignal): Promise<Reply> {
  const messages: unknown[] = [{ role: "system", content: o.system }];
  for (const t of o.turns) {
    if (t.role === "user") messages.push({ role: "user", content: t.text });
    else if (t.role === "assistant") {
      messages.push({
        role: "assistant",
        content: t.text || null,
        tool_calls: t.calls.length === 0 ? undefined : t.calls.map((c) => ({
          id: c.id, type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
      });
    } else {
      messages.push({ role: "tool", tool_call_id: t.callId, content: t.result });
    }
  }

  /* No max_tokens on purpose: the newer models renamed it, and the default
     ceiling is already larger than anything this assistant writes. */
  const body = await post("openai", `${o.base.replace(/\/$/, "")}/v1/chat/completions`, {
    authorization: `Bearer ${o.apiKey}`,
  }, {
    model: o.model,
    messages,
    tools: o.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    })),
  }, signal);

  const choice = ((body.choices ?? []) as Array<Record<string, unknown>>)[0] ?? {};
  const msg = (choice.message ?? {}) as Record<string, unknown>;
  const usage = (body.usage ?? {}) as Record<string, number>;
  const rawCalls = (msg.tool_calls ?? []) as Array<Record<string, unknown>>;
  return {
    text: String(msg.content ?? "").trim(),
    calls: rawCalls.map((c) => {
      const fn = (c.function ?? {}) as Record<string, unknown>;
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(String(fn.arguments ?? "{}")) as Record<string, unknown>; } catch { /* no args */ }
      return { id: String(c.id), name: String(fn.name), args };
    }),
    tokensIn: Number(usage.prompt_tokens ?? 0),
    tokensOut: Number(usage.completion_tokens ?? 0),
    model: String(body.model ?? o.model),
    stopped: rawCalls.length > 0 ? "tools" : choice.finish_reason === "length" ? "length" : "end",
  };
}

/* ---------------------------------------------------------------- gemini */

async function gemini(o: ChatOpts, signal: AbortSignal): Promise<Reply> {
  const contents: unknown[] = [];
  for (const t of o.turns) {
    if (t.role === "user") contents.push({ role: "user", parts: [{ text: t.text }] });
    else if (t.role === "assistant") {
      const parts: unknown[] = [];
      if (t.text) parts.push({ text: t.text });
      for (const c of t.calls) parts.push({ functionCall: { name: c.name, args: c.args } });
      contents.push({ role: "model", parts });
    } else {
      const part = { functionResponse: { name: t.name, response: { result: t.result } } };
      const last = contents[contents.length - 1] as { role: string; parts: unknown[] } | undefined;
      if (last && last.role === "user" && Array.isArray(last.parts)) last.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
    }
  }

  /* The key goes in a header, never the URL: a URL ends up in logs. */
  const body = await post(
    "gemini",
    `${o.base.replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(o.model)}:generateContent`,
    { "x-goog-api-key": o.apiKey },
    {
      systemInstruction: { parts: [{ text: o.system }] },
      contents,
      tools: [{
        functionDeclarations: o.tools.map((t) => ({
          name: t.name, description: t.description, parameters: t.parameters,
        })),
      }],
      generationConfig: { maxOutputTokens: ceiling(o.effort) },
    },
    signal,
  );

  const cand = ((body.candidates ?? []) as Array<Record<string, unknown>>)[0] ?? {};
  const parts = (((cand.content ?? {}) as Record<string, unknown>).parts ?? []) as Array<Record<string, unknown>>;
  const usage = (body.usageMetadata ?? {}) as Record<string, number>;
  const calls = parts.filter((p) => p.functionCall).map((p, i) => {
    const fc = p.functionCall as Record<string, unknown>;
    /* Gemini does not give a call an id, so make one that is stable within
       this reply — the loop only ever needs to pair a result to its call. */
    return { id: `g${i}_${String(fc.name)}`, name: String(fc.name), args: (fc.args ?? {}) as Record<string, unknown> };
  });
  return {
    text: parts.filter((p) => typeof p.text === "string").map((p) => String(p.text)).join("\n").trim(),
    calls,
    tokensIn: Number(usage.promptTokenCount ?? 0),
    tokensOut: Number(usage.candidatesTokenCount ?? 0),
    model: String(body.modelVersion ?? o.model),
    stopped: calls.length > 0 ? "tools" : cand.finishReason === "MAX_TOKENS" ? "length" : "end",
  };
}
