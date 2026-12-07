import { TOOL_DEFS, accountMeta, forModel, runTool, todayIn } from "./tools";

// TEMPORARY spike (to be removed): one RCA question -> a tool-using loop on an open-weight model via OpenRouter.
// Records every request's tokens and cost (OpenRouter's own usage accounting) so the whole flow's price is known.

import { MODELS } from "./models";

const MAX_STEPS = 8;
const MAX_COST_USD = 0.15;

const system = (m, today) => `You are an expert Meta Ads analyst doing root-cause analysis (RCA) for a D2C brand's ad account.
Account: ${m.name} · currency ${m.currency} · time zone ${m.timezone} · today is ${today}.

How to work:
- Use the tools to get real numbers; never invent or estimate a figure. Every number in your answer must come from a tool result.
- For "why did X change" questions: start with compare_periods (it compares the last N days with the N before and does the maths), then drill into the biggest movers or a breakdown (placement, age_gender, region), and check get_changes for edits that explain it.
- Decompose before concluding: ROAS = AOV x purchase conversion; look at CPM and CTR (traffic cost and quality), the funnel (landing page views -> add to cart -> checkout -> purchase) and average order value.
- Rates are percentages. Money is in ${m.currency}. Be careful to say which period a number belongs to.
- If the data cannot answer the question, say so plainly. Use at most ${MAX_STEPS - 1} tool rounds; call independent tools in the same round.

Answer format (under 250 words): **Finding** (one sentence) · **Evidence** (3-5 bullets, with numbers and periods) · **Likely cause** · **What to do** (2-3 concrete actions). No preamble.`;

async function chat(messages, withTools, model) {
  const res = await fetch(`${(process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "HTTP-Referer": process.env.APP_URL || "http://localhost", "X-Title": "RCA spike" },
    body: JSON.stringify({
      model,
      messages,
      ...(withTools ? { tools: TOOL_DEFS, tool_choice: "auto" } : {}),
      temperature: 0.2,
      max_tokens: 1800,
      usage: { include: true },
      provider: { data_collection: "deny" },
    }),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  if (!res.ok || json?.error) throw new Error(json?.error?.message || `OpenRouter ${res.status}: ${text.slice(0, 200)}`);
  return json;
}

export async function runRca({ token, accountId, question, model: wanted }) {
  const started = Date.now();
  const picked = MODELS.find((m) => m.id === wanted) || MODELS[0];
  const PRICE = { in: picked.in, out: picked.out }; // only used if OpenRouter returns no cost
  const meta = await accountMeta(accountId, token);
  const today = todayIn(meta.timezone);
  const ctx = { token, accountId, today };
  const messages = [{ role: "system", content: system(meta, today) }, { role: "user", content: question }];
  const trace = [];
  const usage = { requests: 0, promptTokens: 0, completionTokens: 0, costUsd: 0, provider: "" };
  let answer = "";
  let stopped = "";

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (usage.costUsd > MAX_COST_USD) { stopped = "cost cap reached"; break; }
    const last = step === MAX_STEPS;
    const json = await chat(messages, !last, picked.id);
    const u = json.usage || {};
    usage.requests += 1;
    usage.promptTokens += u.prompt_tokens || 0;
    usage.completionTokens += u.completion_tokens || 0;
    usage.costUsd += typeof u.cost === "number" ? u.cost : ((u.prompt_tokens || 0) * PRICE.in + (u.completion_tokens || 0) * PRICE.out) / 1e6;
    usage.provider = json.provider || usage.provider;
    const msg = json.choices?.[0]?.message || {};
    if (!msg.tool_calls?.length) { answer = (msg.content || "").trim(); break; }
    // Thinking models need their reasoning handed back with the tool results.
    messages.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls, ...(msg.reasoning_details ? { reasoning_details: msg.reasoning_details } : {}) });
    const results = await Promise.all(msg.tool_calls.map(async (tc) => {
      let args = {}; try { args = JSON.parse(tc.function.arguments || "{}"); } catch { /* the model sent bad JSON */ }
      const t0 = Date.now();
      let out; let error = "";
      try { out = forModel(await runTool(tc.function.name, args, ctx)); } catch (e) { error = e.message; out = JSON.stringify({ error: error.slice(0, 300) }); }
      trace.push({ step, tool: tc.function.name, args, ms: Date.now() - t0, resultChars: out.length, approxTokens: Math.round(out.length / 3.6), error: error || undefined });
      return { role: "tool", tool_call_id: tc.id, content: out };
    }));
    messages.push(...results);
  }
  if (!answer && !stopped) stopped = "no final answer";
  return { question, answer, stopped, trace, usage: { ...usage, costUsd: Math.round(usage.costUsd * 1e6) / 1e6 }, ms: Date.now() - started, account: meta.name, model: picked.id };
}
