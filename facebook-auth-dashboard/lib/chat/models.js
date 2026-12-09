// The model behind the chat is OUR choice, never the user's. USD per 1M tokens, used only if OpenRouter returns no cost.
// Override with env CHAT_MODEL_ID (any OpenRouter id that supports tool calls) without a deploy of code changes.
export const CHAT_MODEL = {
  id: process.env.CHAT_MODEL_ID || "qwen/qwen3-235b-a22b-2507",
  in: 0.14,
  out: 0.8,
};

// Writes the final answer from the evidence (one narrow call). Open-weight only. Defaults to the main model; env CHAT_WRITER_MODEL_ID
// lets a different open model be tried without code changes.
// Default DeepSeek V4.1 Flash: the first live runs showed Qwen3-235B needing over two minutes to write a long answer from the evidence.
export const WRITER_MODEL = {
  id: process.env.CHAT_WRITER_MODEL_ID || "deepseek/deepseek-v4.1-flash",
  in: Number(process.env.CHAT_WRITER_IN_PER_M) || 0.05,
  out: Number(process.env.CHAT_WRITER_OUT_PER_M) || 0.48,
};

// Reads the question into an intent and slots (one short JSON reply). Speed matters more than depth here: the big model took 3-6 s for it. Env CHAT_UNDERSTAND_MODEL_ID overrides.
export const UNDERSTAND_MODEL = {
  id: process.env.CHAT_UNDERSTAND_MODEL_ID || "deepseek/deepseek-v4.1-flash",
  in: 0.05,
  out: 0.48,
};

// Used only when the main model comes back with no text. Override with env CHAT_FALLBACK_MODEL_ID.
export const FALLBACK_MODEL = {
  id: process.env.CHAT_FALLBACK_MODEL_ID || "deepseek/deepseek-v4.1-flash",
  in: 0.05,
  out: 0.48,
};

// What one person may spend (OpenRouter cost, USD) in a rolling window. Env overrides are for tuning, not users.
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
export const LIMITS = {
  fiveHour: { label: "5 hours", ms: 5 * 3600 * 1000, usd: num(process.env.CHAT_LIMIT_5H_USD, 1) },
  week: { label: "7 days", ms: 7 * 24 * 3600 * 1000, usd: num(process.env.CHAT_LIMIT_WEEK_USD, 15) },
};
// Most one answer may cost, whatever is left of the allowance. A deep investigation is about 2-4 cents.
export const MAX_TURN_USD = 0.35;
