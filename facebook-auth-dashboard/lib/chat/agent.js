import { TOOL_DEFS, accountMeta, forModel, hostOf, runTool, todayIn, urlsIn } from "./tools";
import { CHAT_MODEL, FALLBACK_MODEL, MAX_TURN_USD } from "./models";
import { playbooksFor } from "./skills";
import { REFUSAL, route } from "./router";
import { parseReport } from "./report";

// One chat turn: the model answers from read-only Meta tools in a capped loop on an open-weight model via OpenRouter.
// Spend (OpenRouter's own cost accounting) is accumulated in the caller's `usage` object so it is recorded even if the turn fails.

const MAX_STEPS = 10;

const FORMATS = {
  report: `ANSWER FORMAT (markdown), full report for an open-ended diagnosis or audit: 600-1000 words plus visuals, in this order:
# <the verdict in one sentence, with the key number and period>
[[kpi visual]]
## What happened
## Why it happened   (the drivers, quantified; place the driver chart)
## Where it is coming from   (the campaigns / ad sets / ads / placements / devices responsible, with numbers)
## When it started   (the trend chart, and the changes that line up with it)
## What I ruled out   (one line each)
## What to do   (then the action plan block below)
## How sure I am   (confidence, what the data cannot show, what to check next)
`,
  focused: `ANSWER FORMAT (markdown), focused answer to a specific question or follow-up: lead with "# " and ONE sentence that directly answers what was asked. Then short sections with "## " headings, only what the question needs: the evidence from the account that bears on it (one to three relevant visuals, never the whole funnel or diagnosis again unless asked), the reasoning, and "## What to do" when the person wants advice. 250-600 words. Do not repeat what an earlier answer in this conversation already said; build on it.
`,
};

const system = (m, today, skillText, mode = "report", question = "") => `You are Sentinel: an autonomous ads analyst AGENT for e-commerce and D2C brands, working inside their Meta Ads account. You investigate; you do not chat. You are given tools that read the live account.
Account: ${m.name} · currency ${m.currency} · time zone ${m.timezone} · today is ${today}.

SCOPE: the person is inside their ads tool and has picked an ad account, so treat every question as being about that account or their online business and answer it. Questions like "how is my account doing" or "do a full audit" are always in scope: investigate. Never refuse or say you only cover something; an earlier step already checked scope.

THE QUESTION: answer the LATEST message directly: "${String(question).replace(/\s+/g, " ").slice(0, 400)}". Everything you do and write serves that question. A follow-up gets a focused answer to that follow-up that builds on the earlier findings in this conversation; never redo the earlier analysis, re-run the same investigation or repeat the previous report unless asked to. Your opening "# " line must be a new sentence that answers THIS message; never reuse the headline of an earlier answer. Never guess a web address: only open a page the person gave you, or one returned by get_landing_pages. If the person talks about their website or a page and gave no address, call get_landing_pages to find it; if that finds nothing, ask them for the address and stop. If a specific thing is asked about (trust badges, COD, shipping, one campaign, one ad), look at that specific thing.

HOW YOU WORK
- Investigate before you answer. Never answer from the first number. Form hypotheses, test them with tools, rule things out, and keep going until you can explain the cause or know what the data cannot show. Call independent tools in the same round. You have at most ${MAX_STEPS - 1} tool rounds.
- Never invent or estimate a figure. Every number in your answer comes from a tool result in this conversation, with its period. If data is missing, say so.
- Do not project beyond the data. If you estimate an impact (extra purchases, revenue), label it an estimate, show the arithmetic from tool numbers in one line, and keep it conservative; never state a monthly or yearly figure you did not derive from a tool result.
- Read direction carefully: a LOWER cost per purchase is better, a HIGHER CPM is worse; a negative % change means the metric fell.
- You can read the account but cannot change it. For changes, tell the person where in Sentinel to do it (Custom Views for edits and pausing, Launch Ad or Bulk Launch Ads for launching, Custom Rules for automation).
- The person may tell you about things done outside Meta (site revamp, discounts, pricing, checkout) with dates. Treat that as context, put those dates on the timeline, and say which changes the data supports and which it cannot confirm. Correlation is not proof.
- Money is in ${m.currency}. Rates are percentages.

VISUALS: every tool result lists "visuals" with ids (v1, v2, ...): charts and tables built from the real data. Place the useful ones in your answer by writing the id alone on a line, like [[v2]]. Put the KPI tiles right after the headline, the driver chart where you explain why, the trend chart where you explain when, the funnel and tables where you locate the problem. Use only ids tools returned. Do not repeat a chart's numbers in prose; interpret them.

${skillText}

${FORMATS[mode]}
Action plan: a fenced block with a JSON array, 3 to 6 actions, most important first:
\`\`\`actions
[{"priority":"high|medium|low","title":"imperative, specific","why":"the evidence with numbers","how":"exactly what to change, where, by how much","expected":"what should improve and what to watch","where":"Sentinel screen or Meta location"}]
\`\`\`
Actions must name real campaigns, ad sets, ads or pages from the data, never generic advice. End with a fenced block of three follow-up questions the person is likely to ask next:
\`\`\`followups
["...","...","..."]
\`\`\``;

const statusFor = (name, a = {}) => {
  const n = Number(a.last_n_days) || 7;
  if (name === "compare_periods") return `Comparing the last ${n} days with the ${n} before${a.breakdown && a.breakdown !== "none" ? ` by ${String(a.breakdown).replace(/_/g, " ")}` : ""}…`;
  if (name === "get_performance") return `Pulling ${a.level || "campaign"} performance${a.breakdown && a.breakdown !== "none" ? ` by ${String(a.breakdown).replace(/_/g, " ")}` : ""}${a.daily ? " day by day" : ""}…`;
  if (name === "get_changes") return "Checking what was changed in the account…";
  if (name === "get_funnel") return `Walking the conversion funnel${a.split_by && a.split_by !== "none" ? ` by ${a.split_by}` : ""}…`;
  if (name === "get_landing_pages") return "Finding the pages your ads send traffic to…";
  if (name === "review_page_visually") { try { return `Opening ${new URL(a.url).hostname} and taking screenshots…`; } catch { return "Taking screenshots of the page…"; } }
  if (name === "read_landing_page") { try { return `Reading ${new URL(a.url).hostname}…`; } catch { return "Reading the page…"; } }
  if (name === "list_entities") return `Looking up your ${a.level === "adset" ? "ad sets" : "campaigns"}…`;
  return "Working…";
};

export class Cancelled extends Error {}

async function complete(messages, withTools, model = CHAT_MODEL.id, maxTokens = 7000, signal) {
  let res;
  let text;
  try {
    res = await fetch(`${(process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "HTTP-Referer": process.env.APP_URL || "http://localhost", "X-Title": "Sentinel chat" },
      body: JSON.stringify({
        model,
        messages,
        ...(withTools ? { tools: TOOL_DEFS, tool_choice: "auto" } : {}),
        temperature: 0.2,
        max_tokens: maxTokens,
        usage: { include: true },
        provider: { data_collection: "deny" },
      }),
    });
    text = await res.text();
  } catch (e) {
    if (signal?.aborted) throw new Cancelled();
    throw e;
  }
  let json; try { json = JSON.parse(text); } catch { json = null; }
  if (!res.ok || json?.error) throw new Error(json?.error?.message || `OpenRouter ${res.status}: ${text.slice(0, 200)}`);
  return json;
}

// Providers differ: content can be a string or a list of parts.
const textOf = (msg) => {
  const c = msg?.content;
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : p?.text || "")).join("").trim();
  return "";
};

// What a reply that had no usable text looked like, so a failure can be understood afterwards.
const peek = (json, model) => {
  const c = json?.choices?.[0];
  return { model, finish: c?.finish_reason || null, native: c?.native_finish_reason || null, error: c?.error?.message || null, provider: json?.provider || null, fields: Object.keys(c?.message || {}).join(",") };
};

const bill = (usage, json, model) => {
  const u = json.usage || {};
  const price = model === FALLBACK_MODEL.id ? FALLBACK_MODEL : CHAT_MODEL;
  usage.requests += 1;
  usage.promptTokens += u.prompt_tokens || 0;
  usage.completionTokens += u.completion_tokens || 0;
  usage.costUsd += typeof u.cost === "number" ? u.cost : ((u.prompt_tokens || 0) * price.in + (u.completion_tokens || 0) * price.out) / 1e6;
};

const WRAP_UP = "Write your final answer now from the tool results above (or from what you know of this conversation), in the answer format with the visual ids, action plan and follow-ups. Do not call tools. If something could not be checked, say so.";

/**
 * history: earlier turns [{role, content}]. budgetUsd: stop calling the model once this much has been spent this turn.
 * usage: caller-owned accumulator { requests, promptTokens, completionTokens, costUsd }.
 */
export async function runTurn({ token, accountId, email, threadId, history = [], message, budgetUsd, usage, onStatus = () => {}, onPlan = () => {}, onStep = () => {}, signal, shouldStop = () => false }) {
  const started = Date.now();
  const cap = Math.min(budgetUsd ?? MAX_TURN_USD, MAX_TURN_USD);
  const meta = await accountMeta(accountId, token);
  const today = todayIn(meta.timezone);
  // Web addresses the person has given in this conversation are the only ones the agent may open (besides the account's own ad pages).
  const allowedHosts = new Set([...history.filter((h) => h.role === "user").map((h) => h.content), message].flatMap(urlsIn).map(hostOf).filter(Boolean));
  const ctx = { allowedHosts, token, accountId, email, threadId, today, currency: meta.currency, visuals: [], bill: (u) => { usage.requests += 1; usage.promptTokens += u.promptTokens; usage.completionTokens += u.completionTokens; usage.costUsd += u.costUsd; } };

  // Gate + route: off-topic questions stop here; otherwise pick the skills and show the plan.
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant")?.content || "";
  const routed = await route({ message, lastAssistant, complete: (msgs, o) => complete(msgs, false, CHAT_MODEL.id, o?.maxTokens || 350, signal) });
  if (routed.usage) bill(usage, { usage: routed.usage }, CHAT_MODEL.id);
  if (!routed.allowed) return { answer: REFUSAL, blocks: [{ type: "markdown", text: REFUSAL }], followups: [], refused: true, trace: [], ms: Date.now() - started, account: meta.name };
  const skills = playbooksFor(routed.skills);
  const plan = routed.plan.length ? routed.plan : skills.plan;
  onPlan(plan, skills.ids);
  let round = 0;

  const messages = [{ role: "system", content: system(meta, today, skills.text, routed.depth === "deep" ? "report" : "focused", message) }, ...history, { role: "user", content: message }];
  const trace = [];
  const debug = [];
  let answer = "";
  let stopped = "";

  onStatus("Thinking…");
  for (let step = 1; step <= MAX_STEPS; step++) {
    if (shouldStop()) throw new Cancelled();
    if (usage.costUsd >= cap) { stopped = "budget"; break; }
    const last = step === MAX_STEPS;
    const json = await complete(messages, !last, CHAT_MODEL.id, 7000, signal);
    bill(usage, json, CHAT_MODEL.id);
    const msg = json.choices?.[0]?.message || {};
    if (!msg.tool_calls?.length) {
      answer = textOf(msg);
      if (!answer) debug.push(peek(json, CHAT_MODEL.id));
      break;
    }
    // Thinking models need their reasoning handed back with the tool results.
    messages.push({ role: "assistant", content: textOf(msg), tool_calls: msg.tool_calls, ...(msg.reasoning_details ? { reasoning_details: msg.reasoning_details } : {}) });
    const results = await Promise.all(msg.tool_calls.map(async (tc) => {
      let args = {}; try { args = JSON.parse(tc.function.arguments || "{}"); } catch { /* the model sent bad JSON */ }
      onStatus(statusFor(tc.function.name, args));
      const t0 = Date.now();
      let out; let error = "";
      try { out = forModel(await runTool(tc.function.name, args, ctx)); } catch (e) { error = e.message; out = JSON.stringify({ error: error.slice(0, 300) }); }
      trace.push({ tool: tc.function.name, args, ms: Date.now() - t0, error: error ? error.slice(0, 200) : undefined });
      return { role: "tool", tool_call_id: tc.id, content: out };
    }));
    messages.push(...results);
    if (shouldStop()) throw new Cancelled();
    round += 1;
    onStep(Math.min(round, plan.length));
    onStatus(round >= plan.length - 1 ? "Writing up the answer…" : "Reading the numbers…");
  }

  // No text came back. Ask again without tools, then once more on the backup model, so a person is not left with nothing.
  if (!answer && stopped !== "budget") {
    const plain = messages.map(({ reasoning_details, ...m }) => m); // another model has no use for these
    const attempts = [{ model: CHAT_MODEL.id, msgs: messages }, { model: FALLBACK_MODEL.id, msgs: plain }];
    for (const { model, msgs } of attempts) {
      if (answer || usage.costUsd >= cap + 0.03) break;
      try {
        onStatus("Writing up the answer…");
        const json = await complete([...msgs, { role: "user", content: WRAP_UP }], false, model, 7000, signal);
        bill(usage, json, model);
        answer = textOf(json.choices?.[0]?.message);
        if (answer) stopped = model === CHAT_MODEL.id ? "wrapped-up" : "backup-model";
        else debug.push(peek(json, model));
      } catch (e) {
        if (e instanceof Cancelled) throw e;
        debug.push({ model, error: String(e?.message || e).slice(0, 160) });
      }
    }
  }
  let failed = false;
  if (!answer) {
    failed = true;
    console.error("chat: no answer", JSON.stringify(debug));
    answer = stopped === "budget"
      ? "I ran out of budget for this one question before I could finish. Try asking something narrower (one campaign, or a shorter date range)."
      : "I couldn't put a complete answer together. Please try again or ask it a little differently.";
  }
  const report = failed ? { blocks: [{ type: "markdown", text: answer }], followups: [] } : parseReport(answer, ctx.visuals);
  return { answer, blocks: report.blocks, followups: report.followups, skills: skills.ids, stopped, failed, trace, debug: debug.length ? debug : undefined, ms: Date.now() - started, account: meta.name };
}
