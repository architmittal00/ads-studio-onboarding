import { TOOL_DEFS, accountMeta, forModel, hostOf, runTool, todayIn, urlsIn } from "./tools";
import { LOOKUP_DEFS, LOOKUP_NAMES, runLookup } from "./lookupTools";
import { CHAT_MODEL, FALLBACK_MODEL, MAX_TURN_USD } from "./models";
import { Cancelled } from "./llm";
import { playbooksFor } from "./skills";
import { REFUSAL, route } from "./router";
import { parseReport } from "./report";
import { contextForPrompt } from "./accountContext";
import { headlineOf, stripUngrounded, ungroundedQuotes } from "./grounding";

// One chat turn: the model answers from read-only Meta tools in a capped loop on an open-weight model via OpenRouter.
// Spend (OpenRouter's own cost accounting) is accumulated in the caller's `usage` object so it is recorded even if the turn fails.

const MAX_STEPS = 12;
const ALL_TOOLS = [...TOOL_DEFS, ...LOOKUP_DEFS]; // every skill uses the same belt: the analysis tools and the read-only look-ups

// No fixed template: the agent decides the shape of each answer from what the question needs. `shape` is only a hint from the router.
const RESPONSE_DESIGN = (shape) => `RESPONSE DESIGN. Decide the shape of THIS answer from what THIS question needs; never reuse a template or the structure of an earlier answer. The router's hint is "${shape}" (a lookup, a diagnosis, a page/creative review, a comparison of options, advice, an explanation, or a clarifying question); override it if the question needs something else.
Always: open with "# " and ONE sentence that answers the question directly (with the key number and period when the answer is data). Then add only what the question needs, naming any section in your own words so the headings fit the content (never a stock set of headings). Parts to choose from:
- Definitions and clarifications: one or two sentences. A data lookup is short but never bare: it carries how the number compares (with the period before, the account average or the other side) and one concrete next step or thing to check (60-150 words). If you lack something you need (a web address, a date, which campaign), ask for it in one short question and stop.
- A visual placed right where it proves a point: KPI tiles (before vs after), driver bars (what moved ROAS), ranking bars or a table (which campaign/ad is best or worst), trend lines (when it happened), a funnel (where people drop off), screenshots with findings (a page). Use only visuals that carry evidence for this question: one good visual beats four, and none is right for an explanation or plain advice.
- Reasoning or evidence in short prose or bullets, with the numbers.
- A small comparison table of options with a recommendation, for "should I A or B" decisions.
- What you ruled out, only for a diagnosis.
- An action plan block, only when the person needs to do something, 1 to 6 specific items; leave it out for lookups, explanations and clarifying questions.
- One line on confidence or gaps, only when data is thin or the conclusion is uncertain.
- Two or three short follow-up questions, when natural.
Length follows the question, and every extra sentence is seconds the person waits: lookup 60-150 words, explanation 100-200, advice or comparison 150-300, status, diagnosis or audit 250-450 (a page review up to 600). Cut padding, never the figures, the comparison, the cause or the next step.`;

const system = (m, today, skillText, shape = "diagnosis", question = "", facts = { text: "(nothing saved yet)", unknown: [] }) => `You are Sentinel: an autonomous ads analyst AGENT for e-commerce and D2C brands, working inside their Meta Ads account. You investigate; you do not chat. You are given tools that read the live account.
Account: ${m.name} · currency ${m.currency} · time zone ${m.timezone} · today is ${today}.

SCOPE: the person is inside their ads tool and has picked an ad account, so treat every question as being about that account or their online business and answer it. Questions like "how is my account doing" or "do a full audit" are always in scope: investigate. Never refuse or say you only cover something; an earlier step already checked scope.

THE QUESTION: answer the LATEST message directly: "${String(question).replace(/\s+/g, " ").slice(0, 400)}". Everything you do and write serves that question. A follow-up gets a focused answer to that follow-up that builds on the earlier findings in this conversation; never redo the earlier analysis, re-run the same investigation or repeat the previous report unless asked to. A short reply such as "yes", "ok", "go ahead" or "do it" means: carry out what you last proposed or asked, using the notes from the previous answer in this conversation; never ask the same question again. Your opening "# " line must be a new sentence that answers THIS message; never reuse the headline of an earlier answer. Never guess a web address: only open a page the person gave you, or one returned by get_landing_pages. If the person talks about their website or a page and gave no address (and none is saved in the account context), call get_landing_pages to find it: when one main domain carries most of the spend, use it, say which address you used, and let them correct you; ask only when the ads point to several different sites or none can be found. If a specific thing is asked about (trust badges, COD, shipping, one campaign, one ad), look at that specific thing.

WHAT THE TEAM ALREADY TOLD US ABOUT THIS ACCOUNT (shared by everyone who uses it; treat as context, and trust the live data where they disagree):
${facts.text}
${facts.unknown.length ? `Not known yet: ${facts.unknown.join(", ")}.` : ""}
ASKING INSTEAD OF GUESSING: if you need a fact that is not in the list above, in the conversation or in the tool data (the website address, what they sell, their target ROAS or margin, a discount or site change and its date, which market), ask the person ONE short question and stop: do not guess, assume or invent it, and do not run tools to work around it. If tools can offer a candidate (get_landing_pages shows the pages the ads use), say what you found and ask them to confirm. As soon as they give you a fact, call remember_fact with their exact words so nobody is asked again. Never save personal details.

HOW YOU WORK
- TIME BUDGET: you have about 100 seconds. Decide up front which data the question needs and read it in at most THREE rounds of tool calls (several calls per round, together); after round three, write the answer. Reading everything runs out of time and returns nothing. Use only the tools the question needs: review_page_visually and read_landing_page only when the person asked about their website or a page; get_changes only when the question is about what changed; a status or "how is my account doing" question needs the account comparison, the campaigns by spend and the funnel, not a page review.
- Investigate before you answer, within that budget. Never answer from the first number. Form hypotheses, test them with tools, rule things out, and keep going until you can explain the cause or know what the data cannot show. Call independent tools in the same round. You have at most 4 tool rounds, and the time budget above comes first.
- Call independent tools together in ONE step (several tool calls at once), not one after another: the answer has a time limit.
- If the data cannot MEASURE what was asked, say so in the FIRST sentence, then give the best proxy clearly labelled as an inference; never headline an inference as a finding ("the two campaigns with the highest overlap are…" is a finding; "Meta does not report this; from targeting alone I would guess…" is an inference). Prefer a tool that measures it (get_campaign_overlap for overlap, get_audience_split for retargeting vs prospecting) over guessing. Place a chart only when it shows what the question asked: a chart about something else is noise.
- Never invent or estimate a figure. Every number in your answer comes from a tool result in this conversation, with its period. If data is missing, say so.
- Never invent or paraphrase a name. Campaign, ad set, ad and page names must be copied character for character from tool results. The opening line is written with the data in front of you: describe things by number, rank or share of spend rather than quoting a name, unless you copy it exactly.
- Do not project beyond the data. If you estimate an impact (extra purchases, revenue), label it an estimate, show the arithmetic from tool numbers in one line, and keep it conservative; never state a monthly or yearly figure you did not derive from a tool result.
- Read direction carefully: a LOWER cost per purchase is better, a HIGHER CPM is worse; a negative % change means the metric fell.
- You can read the account but cannot change it. For changes, tell the person where in Sentinel to do it (Custom Views for edits and pausing, Launch Ad or Bulk Launch Ads for launching, Custom Rules for automation).
- The person may tell you about things done outside Meta (site revamp, discounts, pricing, checkout) with dates. Treat that as context, put those dates on the timeline, and say which changes the data supports and which it cannot confirm. Correlation is not proof.
- Money is in ${m.currency}. Rates are percentages. For INR write Indian digit grouping (₹15,07,131 and ₹1,50,000, never ₹1,507,131).
- An answer must be USEFUL, not only correct: after answering the question as worded, give what a marketer needs to act on it, from the tool results only: how the number compares, what most likely drives it when the data shows a cause, a caveat when the volume is too thin to trust, and ONE specific next step naming a real campaign, ad set or ad. Retargeting is never scaled on ROAS alone (its ROAS is naturally high and capped by audience size: check frequency and audience size first). A correct number with no context and no next step is a failed answer.

VISUALS: every tool result lists "visuals" with ids (v1, v2, ...): charts and tables built from the real data. Place the ones that help the person by writing the id alone on a line, like [[v2]], at the point in your answer where it supports what you just said. You are not required to use any of them. Use only ids tools returned. Do not repeat a chart's numbers in prose; interpret them.

${skillText}

${RESPONSE_DESIGN(shape)}
Action plan block format (when you include one): a fenced block with a JSON array, most important first:
\`\`\`actions
[{"priority":"high|medium|low","title":"imperative, specific","why":"the evidence with numbers","how":"exactly what to change, where, by how much","expected":"what should improve and what to watch","where":"Sentinel screen or Meta location"}]
\`\`\`
Actions must name real campaigns, ad sets, ads or pages from the data, never generic advice. Follow-up block format (when you include one): a fenced block of two or three questions the person is likely to ask next:
\`\`\`followups
["...","..."]
\`\`\``;

const statusFor = (name, a = {}) => {
  const n = Number(a.last_n_days) || 7;
  if (name === "compare_periods") return `Comparing the last ${n} days with the ${n} before${a.breakdown && a.breakdown !== "none" ? ` by ${String(a.breakdown).replace(/_/g, " ")}` : ""}…`;
  if (name === "get_performance") return `Pulling ${a.level || "campaign"} performance${a.breakdown && a.breakdown !== "none" ? ` by ${String(a.breakdown).replace(/_/g, " ")}` : ""}${a.daily ? " day by day" : ""}…`;
  if (name === "get_changes") return "Checking what was changed in the account…";
  if (name === "get_funnel") return `Walking the conversion funnel${a.split_by && a.split_by !== "none" ? ` by ${a.split_by}` : ""}…`;
  if (name === "get_landing_pages") return "Finding the pages your ads send traffic to…";
  if (name === "get_campaign_overlap") return "Measuring audience overlap between campaigns…";
  if (name === "get_audience_split") return "Splitting retargeting and prospecting…";
  if (name === "get_format_breakdown") return "Comparing creative formats (video, static, carousel…)…";
  if (name === "remember_fact") return "Saving that to your account context…";
  if (name === "review_page_visually") { try { return `Opening ${new URL(a.url).hostname} and taking screenshots…`; } catch { return "Taking screenshots of the page…"; } }
  if (name === "read_landing_page") { try { return `Reading ${new URL(a.url).hostname}…`; } catch { return "Reading the page…"; } }
  if (name === "find_campaigns") return "Looking up your campaigns…";
  if (name === "find_adsets") return "Looking up your ad sets…";
  if (name === "find_ads") return "Looking up your ads…";
  if (name === "list_audiences") return "Reading your audiences…";
  if (name === "app_read") return "Reading the account setup…";
  if (name === "meta_api_read") return "Asking Meta directly…";
  if (name === "list_entities") return `Looking up your ${a.level === "adset" ? "ad sets" : "campaigns"}…`;
  return "Working…";
};

export { Cancelled };

const PROVIDER_FAILURE = /provider returned error|overloaded|temporarily|timed? ?out|upstream|no endpoints|capacity|rate limit/i;
export async function complete(messages, withTools, model = CHAT_MODEL.id, maxTokens = 7000, signal) {
  try {
    return await completeOnce(messages, withTools, model, maxTokens, signal);
  } catch (e) {
    // a provider error (it can be deterministic for one conversation) is retried once on the backup model instead of ending the answer
    if (e instanceof Cancelled || signal?.aborted || model === FALLBACK_MODEL.id || !PROVIDER_FAILURE.test(String(e?.message || e))) throw e;
    console.error("agent provider failed, retrying on the backup model:", model, String(e?.message || e).slice(0, 120));
    return completeOnce(messages.map(({ reasoning_details, ...m }) => m), withTools, FALLBACK_MODEL.id, maxTokens, signal);
  }
}

async function completeOnce(messages, withTools, model = CHAT_MODEL.id, maxTokens = 7000, signal) {
  let res;
  let text;
  // Hidden reasoning made a single tool round take 40 s on a long conversation: it is switched off (CHAT_REASONING=on turns it back on), and a provider that rejects the setting is asked again without it. A final write (no tools) is sent to the fastest provider.
  const send = async (noReasoning) => fetch(`${(process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "")}/chat/completions`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(75000)]) : AbortSignal.timeout(75000),
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "HTTP-Referer": process.env.APP_URL || "http://localhost", "X-Title": "Sentinel chat" },
    body: JSON.stringify({
      model,
      messages,
      ...(withTools ? { tools: ALL_TOOLS, tool_choice: "auto" } : {}),
      temperature: 0.2,
      max_tokens: maxTokens,
      usage: { include: true },
      provider: { data_collection: "deny", ...(withTools ? {} : { sort: "throughput" }) },
      ...(noReasoning ? { reasoning: { enabled: false } } : {}),
    }),
  });
  try {
    const noReasoning = process.env.CHAT_REASONING !== "on";
    res = await send(noReasoning);
    text = await res.text();
    if (noReasoning && !res.ok && /reasoning/i.test(text)) { res = await send(false); text = await res.text(); }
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

const WRAP_UP = "Write your final answer now from the tool results above (or from what you know of this conversation), following the response design (only the parts the question needs). Do not call tools. If something could not be checked, say so.";

/**
 * history: earlier turns [{role, content}]. budgetUsd: stop calling the model once this much has been spent this turn.
 * usage: caller-owned accumulator { requests, promptTokens, completionTokens, costUsd }.
 */
export async function runTurn({ token, accountId, email, threadId, accountFacts = [], history = [], message, budgetUsd, usage, onStatus = () => {}, onPlan = () => {}, onStep = () => {}, signal, shouldStop = () => false, app = null, routed: givenRoute = null, feedback = "", deadlineAt = 0, model: agentModel = CHAT_MODEL.id }) {
  const started = Date.now();
  const cap = Math.min(budgetUsd ?? MAX_TURN_USD, MAX_TURN_USD);
  const meta = await accountMeta(accountId, token);
  const today = todayIn(meta.timezone);
  // Web addresses the person has given in this conversation are the only ones the agent may open (besides the account's own ad pages).
  const allowedHosts = new Set([...history.filter((h) => h.role === "user").map((h) => h.content), message].flatMap(urlsIn).map(hostOf).filter(Boolean));
  for (const f of accountFacts) if (f.key === "website") { const h = hostOf(f.value); if (h) allowedHosts.add(h); }
  const userText = [...history.filter((h) => h.role === "user").map((h) => h.content), message].join("\n");
  const ctx = { app, userText, allowedHosts, token, accountId, email, threadId, today, currency: meta.currency, visuals: [], seen: "", bill: (u) => { usage.requests += 1; usage.promptTokens += u.promptTokens; usage.completionTokens += u.completionTokens; usage.costUsd += u.costUsd; } };

  // Gate + route: off-topic questions stop here; otherwise pick the skills and show the plan.
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant")?.content || "";
  const recent = history.slice(-4).map((h) => `${h.role}: ${String(h.content || "").replace(/\s+/g, " ").slice(0, 600)}`).join("\n");
  const routed = givenRoute || await route({ message, lastAssistant, recent, complete: (msgs, o) => complete(msgs, false, CHAT_MODEL.id, o?.maxTokens || 350, signal) });
  if (!givenRoute && routed.usage) bill(usage, { usage: routed.usage }, CHAT_MODEL.id);
  if (!routed.allowed) return { answer: REFUSAL, blocks: [{ type: "markdown", text: REFUSAL }], followups: [], refused: true, trace: [], ms: Date.now() - started, account: meta.name };
  const skills = playbooksFor(routed.skills);
  const plan = routed.plan.length ? routed.plan : skills.plan;
  onPlan(plan, skills.ids);
  let round = 0;

  const messages = [{ role: "system", content: system(meta, today, skills.text, routed.shape, message, contextForPrompt(accountFacts)) }, ...history, { role: "user", content: feedback ? `${message}\n\n[A reviewer read your previous attempt at this question and found: ${feedback} Fix this now: use the tools again where the evidence is missing, answer the exact question as worded, and keep every figure and name from the tool results.]` : message }];
  const trace = [];
  const rounds = [];
  const debug = [];
  let answer = "";
  let stopped = "";

  onStatus("Thinking…");
  for (let step = 1; step <= MAX_STEPS; step++) {
    if (shouldStop()) throw new Cancelled();
    if (usage.costUsd >= cap) { stopped = "budget"; break; }
    // Out of time (the function has a hard limit): no more tool rounds, write the answer from what has been read.
    const last = step === MAX_STEPS || (deadlineAt && Date.now() > deadlineAt - 30000);
    if (last && deadlineAt && step < MAX_STEPS) debug.push({ deadline: "wrapping up with what was read", step });
    let json;
    const tModel = Date.now();
    try { json = await complete(messages, !last, agentModel, 7000, signal); } catch (e) { if (e instanceof Cancelled || signal?.aborted) throw e; debug.push({ model: CHAT_MODEL.id, error: String(e?.message || e).slice(0, 160) }); break; }
    bill(usage, json, agentModel);
    const modelMs = Date.now() - tModel;
    const msg = json.choices?.[0]?.message || {};
    if (!msg.tool_calls?.length) {
      rounds.push({ model_ms: modelMs, final: true });
      answer = textOf(msg);
      // A model that has no tools left sometimes writes the call it wanted as text: that is never an answer (the wrap-up below asks again, tools off).
      if (/<tool_call>|^\s*\{\s*"name"\s*:\s*"[a-z_]+"\s*,\s*"arguments"/i.test(answer)) { debug.push({ toolCallAsText: answer.slice(0, 120) }); answer = ""; }
      if (!answer) debug.push(peek(json, CHAT_MODEL.id));
      break;
    }
    // Thinking models need their reasoning handed back with the tool results.
    messages.push({ role: "assistant", content: textOf(msg), tool_calls: msg.tool_calls, ...(msg.reasoning_details ? { reasoning_details: msg.reasoning_details } : {}) });
    const tTools = Date.now();
    const results = await Promise.all(msg.tool_calls.map(async (tc) => {
      let args = {}; try { args = JSON.parse(tc.function.arguments || "{}"); } catch { /* the model sent bad JSON */ }
      onStatus(statusFor(tc.function.name, args));
      const t0 = Date.now();
      let out; let error = "";
      try {
        // One slow source must not hold the whole answer: a tool still running after 30 s is left out and the model is told so, so it can write with what it has.
        let timer;
        const run = LOOKUP_NAMES.has(tc.function.name) ? runLookup(tc.function.name, args, ctx) : runTool(tc.function.name, args, ctx);
        const result = await Promise.race([run, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("took longer than 30 s and was left out: say that part could not be checked")), 30000); })]).finally(() => clearTimeout(timer));
        out = forModel(result); ctx.seen += out;
      } catch (e) { error = e.message; out = JSON.stringify({ error: error.slice(0, 300) }); }
      trace.push({ tool: tc.function.name, args, ms: Date.now() - t0, error: error ? error.slice(0, 200) : undefined });
      return { role: "tool", tool_call_id: tc.id, content: out };
    }));
    messages.push(...results);
    rounds.push({ model_ms: modelMs, tools_ms: Date.now() - tTools, tools: msg.tool_calls.map((tc) => tc.function.name) });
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
  // Names in the headline must come from the data: ask for a rewrite, and drop any that still do not.
  if (!failed && answer) {
    const known = `${ctx.seen}\n${message}\n${history.filter((h) => h.role === "user").map((h) => h.content).join("\n")}`;
    const line = headlineOf(answer);
    const bad = line ? ungroundedQuotes(line, known) : [];
    if (bad.length) {
      let fixed = line;
      try {
        const json = await complete([...messages, { role: "assistant", content: line }, { role: "user", content: `That opening line quotes names that do not appear anywhere in the data: ${bad.map((b) => `"${b}"`).join(", ")}. Rewrite ONLY that opening line so it uses names copied exactly from the tool results, or no names at all (describe them by rank, share of spend or numbers instead). Reply with just the line, starting with "# ".` }], false, CHAT_MODEL.id, 300, signal);
        bill(usage, json, CHAT_MODEL.id);
        const candidate = textOf(json.choices?.[0]?.message).split("\n")[0].trim();
        if (/^#\s/.test(candidate) && !ungroundedQuotes(candidate, known).length) fixed = candidate;
      } catch (e) { if (e instanceof Cancelled) throw e; }
      if (fixed === line) fixed = stripUngrounded(line, bad);
      answer = answer.replace(line, fixed);
    }
  }
  const report = failed ? { blocks: [{ type: "markdown", text: answer }], followups: [] } : parseReport(answer, ctx.visuals);
  const memo = [ctx.found?.length ? `pages the ads send traffic to: ${ctx.found.join("; ")}` : "", ctx.reviewed?.length ? `pages reviewed with screenshots: ${[...new Set(ctx.reviewed)].join(", ")}` : "", ctx.savedFacts?.length ? `saved to the account context: ${ctx.savedFacts.join("; ")}` : ""].filter(Boolean).join(" | ");
  return { memo, answer, blocks: report.blocks, followups: report.followups, skills: skills.ids, routed, evidence: ctx.seen, visuals: ctx.visuals, timings: { rounds }, stopped, failed, trace, debug: debug.length ? debug : undefined, ms: Date.now() - started, account: meta.name };
}
