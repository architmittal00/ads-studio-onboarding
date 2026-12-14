import { CHAT_MODEL, FALLBACK_MODEL } from "./models";

// One thin client for OpenRouter chat completions (open-weight models only; our choice, never the user's).
export class Cancelled extends Error {}

export const textOf = (msg) => {
  const c = msg?.content;
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : p?.text || "")).join("").trim();
  return "";
};

// Test seam: lib/chat/testkit replaces the model with a deterministic stand-in so whole conversations run offline. Never set in production.
export const testHooks = {};

// A provider that fails the call ("Provider returned error", overloaded, a timeout: it can be deterministic for one particular conversation) must not end in an error screen: the same call is made once on the backup model.
const PROVIDER_FAILURE = /provider returned error|overloaded|temporarily|timed? ?out|upstream|no endpoints|capacity|rate limit/i;
export async function chat(opts) {
  try {
    return await chatOnce(opts);
  } catch (e) {
    if (e instanceof Cancelled || opts.signal?.aborted || testHooks.chat) throw e;
    const model = opts.model || CHAT_MODEL.id;
    if (model === FALLBACK_MODEL.id || !PROVIDER_FAILURE.test(String(e?.message || e))) throw e;
    console.error("chat provider failed, retrying on the backup model:", model, String(e?.message || e).slice(0, 120));
    return chatOnce({ ...opts, model: FALLBACK_MODEL.id });
  }
}

async function chatOnce({ messages, model = CHAT_MODEL.id, maxTokens = 2000, temperature = 0.2, signal, timeoutMs = 90000, fast = false, reasoning = "auto", tools = null }) {
  if (testHooks.chat) return testHooks.chat({ messages, model, maxTokens, temperature, fast, tools });
  let res; let text;
  // Quick calls (understanding, planning, writing from evidence) do not need hidden reasoning, which made a write take anywhere from 2 to 70 seconds.
  // CHAT_REASONING=on turns it back on; a provider that rejects the setting is retried without it.
  const send = async (withReasoning) => {
    const r = await fetch(`${(process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "HTTP-Referer": process.env.APP_URL || "http://localhost", "X-Title": "Sentinel chat" },
      body: JSON.stringify({ model, messages, ...(tools ? { tools, tool_choice: "auto" } : {}), temperature, max_tokens: maxTokens, usage: { include: true }, provider: { data_collection: "deny", ...(fast && !tools ? { sort: "throughput" } : {}) }, ...(withReasoning ? {} : { reasoning: { enabled: false } }) }),
    });
    return { r, t: await r.text() };
  };
  try {
    const noReasoning = fast && reasoning !== "default" && process.env.CHAT_REASONING !== "on";
    let got = await send(!noReasoning);
    if (noReasoning && !got.r.ok && /reasoning/i.test(got.t)) got = await send(true);
    // A busy provider (429 / 502 / 503 / 504) is tried once more after a short pause instead of failing the whole answer.
    if (!got.r.ok && [429, 502, 503, 504].includes(got.r.status)) { await new Promise((r) => setTimeout(r, 1200)); got = await send(!noReasoning); }
    res = got.r; text = got.t;
  } catch (e) {
    if (signal?.aborted) throw new Cancelled();
    throw e;
  }
  let json; try { json = JSON.parse(text); } catch { json = null; }
  if (!res.ok || json?.error) throw new Error(json?.error?.message || `OpenRouter ${res.status}: ${text.slice(0, 200)}`);
  return json;
}

/**
 * A structured reply: the first JSON object in the model's answer. A quick call occasionally comes back empty or without JSON (a busy provider, a
 * reply used up by hidden reasoning), which used to silently become "no intent / no queries": it is tried once more with default routing and
 * reasoning left alone, and both replies are billed. -> { json, obj } (obj null only when both attempts had no JSON).
 */
export async function chatJson(opts, bill) {
  let json = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    json = await chat(attempt === 0 ? opts : { ...opts, fast: false, reasoning: "default", maxTokens: Math.max(opts.maxTokens || 0, 900) });
    bill?.(json);
    const obj = parseJson(textOf(json.choices?.[0]?.message));
    if (obj) return { json, obj };
  }
  return { json, obj: null };
}

/** Adds one reply's cost to the caller's accumulator. */
export function bill(usage, json, price = CHAT_MODEL) {
  const u = json?.usage || {};
  usage.requests += 1;
  usage.promptTokens += u.prompt_tokens || 0;
  usage.completionTokens += u.completion_tokens || 0;
  usage.costUsd += typeof u.cost === "number" ? u.cost : ((u.prompt_tokens || 0) * price.in + (u.completion_tokens || 0) * price.out) / 1e6;
}

/** The first {...} object in a reply, parsed; null when there is none. */
export function parseJson(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
