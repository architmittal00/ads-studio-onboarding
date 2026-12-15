import { runTurn } from "../agent";
import { Cancelled, bill, chat, parseJson, textOf } from "../llm";
import { CHAT_MODEL, WRITER_MODEL } from "../models";
import { REFUSAL, ON_TOPIC } from "../router";
import { accountMeta, hostOf, todayIn, urlsIn } from "../tools";
import { cleanFactValue, FACT_KEYS } from "../accountContext";
import { saveFact } from "../chatDb";
import { headlineOf, stripUngrounded, ungroundedQuotes } from "../grounding";
import { parseReport } from "../report";
import { SPECS, specFor } from "../skillspec";
import { pickCandidate, quoteKnownNames, resolveEntity } from "../catalog";
import { cleanDo, executeAction, proposeFromChat, resolveActions } from "../actions";
import { audienceMention, launchFromText, recallMention, setupMention } from "../launchChat";
import { runOperator } from "../operator";
import { logChatAction } from "../chatDb";
import { runTool } from "../tools";
import { buildGist } from "./gist";
import { bindFacts } from "./facts";
import { buildProvenance, periodsOf } from "./provenance";
import { routeEntityQuestion } from "./entityRoute";
import { rankOrderOf, resolveReference, updateMemory } from "./memory";
import { DETAIL_Q, answerSize, shrinkAnswer } from "./size";
import { skillMatches } from "./matchers";
import { runOrchestrated } from "../orchestrator";
import { SPLIT_Q, FORMAT_Q, confidentRoute, datesFromText, actionFromText, recallFrameFromText, trendFrameFromText, whyFrameFromText, breakdownFrameFromText, plainRankingFrame, patchFrame, accountScalarFrame, metaQuestion, countFrameFromText, landingFrameFromText, contextShift, shapeOnly, unboundNumbers, claimIssues, claimsFromText, contractIssues, DECIDE_Q, draftTalk, mentionsFromText, PAUSE_Q, periodFromText, rankFrameFromText, removeDraftTalk, stripMarkdownTables, entitiesFromResults, frameOf, inheritFrame, refersBack, routeOverride, softenClaims, strongRefersBack } from "./guards";
import { understand } from "./understand";
import { WORKFLOWS, fillGaps } from "./workflows";
import { write } from "./writer";

// A turn, end to end:  understand → (coded workflow → one narrow write → checks)  |  ask for a missing input  |  explore (the old free agent).
// The model is only ever asked a narrow question: classify this message / write this answer from this evidence / does it answer the question.

const DRAWS_OWN = new Set(SPECS.map((x) => x.intent)); // skills that draw their own charts and quote facts
/** True for a message that is a whole new question (so it is not the reply to a clarification we asked). */
const newQuestionNotReply = (m) => { const q = String(m || "").trim(); const words = q.split(/\s+/).length; if (/^(compare|show|list|rank|pause|resume|raise|cut|reduce|increase)\b/i.test(q)) return true; if (words <= 3 || /^\s*(\d+|first|second|third|fourth|fifth|1st|2nd|3rd)\b/i.test(q)) return false; return /\?\s*$/.test(q) || /^(what|which|how|why|show|list|compare|top|best|worst|who|when|where|back to|should|is|are|can|do|does|and|also)\b/i.test(q); };
const RELEVANCE_ON = new Set(["explore", "why_changed", "account_health", "budget_advice", "creative_review", "funnel_diagnosis", "site_audit", "delivery_check", "lifecycle", "what_if", "explain_concept", "segment_trend", "breakdown_analysis"]);
const PERIOD_INTENTS = new Set(["performance_lookup", "account_metrics", "entity_metrics", "entity_compare", "entity_decision", "ranked_scope", "entity_followup", "count_items", "landing_pages", "breakdown_analysis", "why_changed", "metric_trend", "funnel_diagnosis", "segment_trend", "delivery_check", "lifecycle", "creative_review", "account_health", "budget_advice", "decide_pause_or_scale", "rank_in_scope", "top_n_lookup"]);
const INTENT_LABEL = { audience_split: "a retargeting vs prospecting split", format_breakdown: "a creative-format comparison", take_action: "a request to change something", site_audit: "a website audit", entity_followup: "a question about what I just showed", lifecycle: "a question about launches and changes", delivery_check: "a delivery and frequency question", why_changed: "a root-cause question", account_health: "an account review", funnel_diagnosis: "a funnel question", performance_lookup: "a ranking question", breakdown_analysis: "a breakdown by segment", segment_trend: "a trend over time", creative_review: "a creative review", budget_advice: "a budget question", what_if: "a what-if calculation", explain_concept: "a question about a concept", save_context: "a fact to remember", explore: "an open question" };

const REWRITE_ON = new Set(["site_audit", "explore", "performance_lookup", "breakdown_analysis", "segment_trend", "funnel_diagnosis", "creative_review"]);

const DEFAULT_FOLLOWUPS = {
  site_audit: ["Which of these changes should I test first?", "How does the cart page compare?", "What is my mobile checkout rate?"],
  entity_followup: ["How are they performing now?", "Which of them should I scale?", "When were they launched?"],
  lifecycle: ["Who made those changes?", "Did performance change after the newest launch?", "Which of the new ones are working?"],
  delivery_check: ["Which campaigns have the highest frequency now?", "Did this change ROAS or cost per purchase?", "Which ads are tiring?"],
  why_changed: ["Which campaigns drove this the most?", "What should I do about it first?", "When exactly did it start?"],
  account_health: ["What should I scale this week?", "Which campaigns should I pause?", "Where is my funnel leaking most?"],
  funnel_diagnosis: ["Is it worse on mobile?", "Which campaign leaks the most?", "What should I test first?"],
  performance_lookup: ["How does that compare with the previous period?", "Which of these should I scale?", "Why is the top one performing best?"],
  creative_review: ["Which ads should I pause now?", "What should I test next?", "Which ad has the best ROAS?"],
  budget_advice: ["How much should I raise the budget by?", "What should I pause?", "How long should I wait before judging?"],
  explain_concept: ["What is it for my account right now?", "How can I improve it?", "How do I compare with a good benchmark?"],
  explore: ["How is my account doing this week?", "Where is my funnel leaking most?", "Audit my website"],
};

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, " ");

/** Facts and dated events the person STATED are saved to the shared account context, only when their own words back them up. */
async function saveStated({ u, message, ctx, accountFacts, email, accountId }) {
  const saved = [];
  const said = norm(message);
  const candidates = [
    ...u.facts.map((f) => ({ key: f?.key, value: f?.value, evidence: f?.evidence, date: f?.event_date })),
    ...u.events.map((e) => ({ key: "site_change", value: e.text, evidence: e.text, date: e.date, loose: true })),
  ];
  for (const f of candidates) {
    if (!FACT_KEYS[f.key]) continue;
    const c = cleanFactValue(f.key, f.value);
    if (!c.ok) continue;
    const quote = norm(f.evidence || "");
    const words = c.value.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
    const backed = f.loose ? words.some((w) => said.includes(w)) : quote.length >= 3 && said.includes(quote);
    if (!backed) continue;
    if (f.key === "website" && !urlsIn(message).map(hostOf).includes(hostOf(c.value))) continue;
    if (accountFacts.some((x) => x.key === f.key && norm(x.value) === norm(c.value) && (x.eventDate || null) === (f.date || null))) continue;
    try {
      const fact = await saveFact(accountId, email, { key: f.key, value: c.value, eventDate: f.date });
      accountFacts.push(fact); saved.push(`${f.key}: ${fact.value}`);
      if (f.key === "website") (ctx.allowedHosts ||= new Set()).add(hostOf(fact.value));
    } catch (e) { console.error("chat save fact failed:", e?.message); }
  }
  return saved;
}

const metaIsOn = (u) => u.intent === "explain_previous";

export async function runChatTurn(params) {
  const { app = null, token, accountId, email, threadId, accountFacts = [], history = [], pending: pendingIn = null, lastEntities = null, lastFrame = null, lastProvenance = null, lastMemory = null, message: rawMessage, usage, onStatus = () => {}, onPlan = () => {}, onStep = () => {}, onAction = () => {}, signal, shouldStop = () => false } = params;
  // A pending "which one did you mean?" is answered only by a REPLY ("2", "the second", part of a name), never by a new full question: that question is simply asked, and the old clarification is dropped.
  const opState = pendingIn?.intent === "operator" ? pendingIn : null; // the last answer was the operator's: the next message is read by it first
  const pending = opState ? null : pendingIn?.ask === "which_entity" && newQuestionNotReply(rawMessage) ? null : pendingIn;
  // "Show the numbers behind this" after a short answer: the same question again, at full size.
  const detail = DETAIL_Q.test(String(rawMessage || "")) && lastProvenance?.size && lastProvenance.size !== "full" && lastProvenance.question ? lastProvenance : null;
  // "ok what was my spend yesterday?": a filler word in front is not part of the question
  let message = (detail ? detail.question : String(rawMessage || "").replace(/^\s*(?:ok(?:ay)?|so|well|hey|hi|please|alright|right|cool|great|thanks|thank you)[,.!:\s]+(?=\S)/i, ""));
  const started = Date.now();
  const stopCheck = () => { if (shouldStop()) throw new Cancelled(); };
  // The live activity log: every step that really runs is announced with what it does, and finished with how long it took.
  const act = (e) => { onAction(e); if (e.state === "running") onStatus(`${e.label}…`); };
  const meta = await accountMeta(accountId, token);
  const today = todayIn(meta.timezone);
  const allowedHosts = new Set([...history.filter((h) => h.role === "user").map((h) => h.content), message].flatMap(urlsIn).map(hostOf).filter(Boolean));
  for (const f of accountFacts) if (f.key === "website") { const h = hostOf(f.value); if (h) allowedHosts.add(h); }
  const userText = [...history.filter((h) => h.role === "user").map((h) => h.content), message].join("\n");
  const ctx = { app, userText, allowedHosts, token, accountId, email, threadId, today, currency: meta.currency, visuals: [], seen: "", bill: (u) => { usage.requests += 1; usage.promptTokens += u.promptTokens; usage.completionTokens += u.completionTokens; usage.costUsd += u.costUsd; } };
  const reply = (text, extra = {}) => ({ answer: text, blocks: [{ type: "markdown", text }], followups: [], trace: [], ms: Date.now() - started, account: meta.name, ...extra });

  // Anything that looks at or changes how the account is set up (audiences, ad sets, launching, editing) is read by the operator: a model with tools, not keyword rules.
  const operate = async () => {
    onStatus("Looking at the account…");
    const out = await runOperator({ message, history, state: opState, ctx, currency: meta.currency, today, signal, bill: (json) => bill(usage, json, CHAT_MODEL), email });
    stopCheck();
    if (!out) return null;
    const blocks = [{ type: "markdown", text: out.text }, ...(out.choices?.length ? [{ type: "choices", groups: out.choices }] : []), ...(out.item ? [{ type: "actions", items: [out.item] }] : [])];
    return { ...reply(out.text, { intent: "operator", ...(out.pending ? { pending: out.pending } : {}), ...(out.memo ? { memo: out.memo } : {}), ...(out.trace?.length ? { trace: out.trace.map((t) => `${t.tool}(${t.args}) -> ${t.result}`) } : {}) }), blocks };
  };
  // The orchestrator is the default: a model decides which skills the question needs (lib/chat/orchestrator.js) and nothing is matched on wording. The older rule-based flow below runs only when the request asks for it (engine: "legacy"), when the deployment sets CHAT_ORCHESTRATOR=0, or as the automatic fallback when the orchestrator fails quickly.
  if (params.engine !== "legacy" && process.env.CHAT_ORCHESTRATOR !== "0") {
    const tOrch = Date.now();
    try {
      if (opState && (opState.ask || opState.open || opState.plan)) { const waiting = await operate(); stopCheck(); if (waiting) return waiting; }
      const orchestrated = await runOrchestrated({ ...params, message }, { operate });
      stopCheck();
      // A question answered by the analysis agent in the middle of a launch must not end the launch: the operator's state (plan, open question) is carried to the next turn, for a few turns at most.
      const carry = opState && (opState.plan || opState.open) && !orchestrated.pending && (opState.carriedSide || 0) < 4 ? { pending: { ...opState, carriedSide: (opState.carriedSide || 0) + 1 } } : {};
      return { ...orchestrated, ...carry, account: orchestrated.account || meta.name };
    } catch (e) {
      if (e instanceof Cancelled || e?.name === "Cancelled" || shouldStop() || Date.now() - tOrch > 70000) throw e;
      console.error("orchestrator failed, using the rule-based flow:", String(e?.message || e).slice(0, 200));
    }
  }
  // A plain numbers question ("which of them had the best CTR?") after an operator answer that left nothing open is a reporting question: the reporting engine reads it, not the operator.
  const metricAsk = /\b(roas|cpa|cpm|ctr|cvr|aov|spend|spent|purchases?|revenue|cost per|impressions?|reach|frequency|clicks?)\b/i.test(message) && !/\b(pause|activate|turn on|rename|change|set|update|edit|budget|duplicate|copy|launch|create|add|remove|exclude|preview|audience)\b/i.test(message);
  const opLive = opState && (opState.ask || opState.open || opState.plan || !metricAsk);
  if (opLive || launchFromText(message) || audienceMention(message) || setupMention(message) || recallMention(message)) { const out = await operate(); if (out) return out; }

  onStatus("Understanding your question…");
  const tail = history.slice(-4).map((h) => `${h.role}: ${h.content.slice(0, 300)}`).join("\n");
  let mark = Date.now();
  // Code first: when the words alone give a certain route, the understanding model is not called (it costs seconds and adds nothing the code does not already know).
  const sure = confidentRoute(message, { today, lastFrame, lastMemory, lastProvenance, pending });
  // Names typed without the word campaign / ad set ("Compare Combos_ AOV Push and Red Sandalwood") are found in the account's list and put in quotes, so every route reads them as names.
  if (!sure && !pending?.ask) message = await quoteKnownNames(ctx, message).catch(() => message);
  const u = sure ? { offTopic: false, intent: "explore", slots: {}, events: [], facts: [], codeRoute: sure } : await understand({ message, today, tail, pending, signal, bill: (json) => bill(usage, json, CHAT_MODEL) });
  stopCheck();
  const tUnderstand = Date.now() - mark;
  if (u.offTopic && !ON_TOPIC.test(message)) return reply(REFUSAL, { refused: true });
  // a split by audience type or by creative format has its own workflow: a model left to choose tools answers it with name filters or a ranking of campaigns
  if ((SPLIT_Q.test(message) || FORMAT_Q.test(message)) && ["performance_lookup", "breakdown_analysis", "explore", "ranked_scope", "account_health", "budget_advice", "operate"].includes(u.intent)) {
    u.intent = SPLIT_Q.test(message) ? "audience_split" : "format_breakdown";
    u.slots = { last_n_days: periodFromText(message, today) || null };
  }
  if (u.intent === "operate") { const out = await operate(); if (out) return out; u.intent = "explore"; }
  u.intent = routeOverride(message, u.intent); // a safety net over the model's classification: delivery-only questions are delivery questions
  // "these five ad sets" with nothing remembered to point at: ask which ones, never guess.
  if (history.length && !lastEntities?.items?.length && strongRefersBack(message) && !["site_audit", "explain_concept", "explain_previous", "save_context", "take_action"].includes(u.intent)) {
    return reply("I do not have a list from my previous answer to match that to. Tell me which ad sets, campaigns or ads you mean (or ask for a ranking first, for example the top 5 ad sets by spend) and I will look them up.", { intent: u.intent });
  }
  // Does this question continue the last topic or switch to another? Earlier context (items, level, metric, period, cut) is carried only into a continuation.
  const ctxShift = contextShift(message, { lastFrame, lastEntities });
  // "What period did you consider?", "what is the gap?", "I didn't get it": a question about the PREVIOUS answer is answered from the record of how it was built, never with new data.
  if (metaQuestion(message, !!lastProvenance && !pending?.ask)) { u.intent = "explain_previous"; u.slots = { provenance: lastProvenance }; }
  // "these five ad sets": the question points at what the last answer showed, so it is about exactly those (never a fresh ranking).
  if (lastEntities?.items?.length && u.intent !== "explain_previous" && ctxShift.carry && refersBack(message) && !["site_audit", "explain_concept", "explain_previous", "save_context", "what_if", "take_action"].includes(u.intent)) {
    u.intent = "entity_followup";
    u.slots = { ...u.slots, refs: lastEntities, last_n_days: u.slots?.last_n_days || 14 };
  }
  // "and last week?", "what about CTR?": a follow-up that does not state its own period, metric, level or cut keeps the last answer's.
  // "Which campaign has the best ROAS?": a plain ranking is read from the words (level, metric, which end, how many, period); the model's slots never override it.
  const ranking = !pending?.ask && !metaIsOn(u) && !["site_audit", "explain_concept", "save_context", "take_action", "entity_followup"].includes(u.intent) ? plainRankingFrame(message, today, lastFrame) : null;
  if (ranking) { u.intent = "performance_lookup"; u.slots = { ...u.slots, ...ranking }; }
  // "and for ads?", "same for last month", "what about by ROAS?", "and campaigns?": the previous question with one thing changed, re-asked without the model.
  const patch = !pending?.ask && !ranking && u.intent !== "explain_previous" && u.intent !== "take_action" ? patchFrame(message, lastFrame, today) : null;
  if (patch) { u.intent = patch.intent; u.slots = { ...u.slots, ...patch.slots }; }
  const carried = inheritFrame(message, u, ctxShift.mode === "continue" ? lastFrame : ctxShift.mode === "switch" && ctxShift.shape ? shapeOnly(lastFrame) : null);
  u.slots = carried.slots;
  // "What is the account-level blended cost per purchase and ROAS for 1-7 Dec?": the account's own number(s), not a ranking of campaigns.
  const acctFrame = !pending?.ask && !patch && !["site_audit", "explain_concept", "explain_previous", "save_context", "take_action", "entity_followup"].includes(u.intent) ? accountScalarFrame(message, today, lastFrame) : null;
  if (acctFrame) { u.intent = "account_metrics"; u.slots = { ...u.slots, ...acctFrame }; }
  // "Where do my ads land?": the PAGES the ads send people to (not the placements they appear in).
  const landing = !pending?.ask && !patch && !acctFrame && !["site_audit", "explain_concept", "explain_previous", "save_context", "take_action", "entity_followup"].includes(u.intent) ? landingFrameFromText(message, today, lastFrame) : null;
  if (landing) { u.intent = "landing_pages"; u.slots = { ...u.slots, ...landing }; }
  // "How many ads were live this day?": a COUNT (never the length of a capped ranking).
  const counting = !pending?.ask && !patch && !acctFrame && !landing && !["site_audit", "explain_concept", "explain_previous", "save_context", "take_action", "entity_followup"].includes(u.intent) ? countFrameFromText(message, today, lastFrame) : null;
  if (counting) { u.intent = "count_items"; u.slots = { ...u.slots, ...counting }; }
  // "what was the ROAS again?", "how has ROAS trended?", "why did ROAS drop?", "ROAS by placement": read from the words when the model sent them elsewhere.
  const free = !pending?.ask && !patch && !["site_audit", "explain_concept", "explain_previous", "save_context", "take_action", "entity_followup"].includes(u.intent);
  const recalled = free ? recallFrameFromText(message, lastMemory) : null;
  const trending = free && !recalled && !mentionsFromText(message).length ? trendFrameFromText(message, today) : null;
  const whying = free && !recalled && !trending && !mentionsFromText(message).length && u.intent !== "why_changed" ? whyFrameFromText(message, today) : null;
  const breaking = free && !recalled && !trending && !whying && u.intent !== "breakdown_analysis" ? breakdownFrameFromText(message, today) : null;
  if (recalled) { u.intent = "recall"; u.slots = { frame: recalled, memory: lastMemory }; }
  else if (trending) { u.intent = "metric_trend"; u.slots = { ...trending }; }
  else if (whying) { u.intent = "why_changed"; u.slots = { ...u.slots, ...whying }; }
  else if (breaking) { u.intent = "breakdown_analysis"; u.slots = { ...u.slots, ...breaking }; }
  // "pause the third one", "raise its budget by 15%": an action read from the words, aimed at a named item or at one the conversation points to (never guessed).
  const doing = !pending?.ask ? actionFromText(message) : null;
  if (doing) {
    const ref = doing.name ? null : resolveReference(message, lastMemory, lastEntities);
    const target = ref?.entity || null;
    u.intent = "take_action";
    u.slots = { ...u.slots, action: doing.action, pct: doing.pct, name: doing.name || target?.name || "", level: doing.level || target?.level || null, confirm: false, cancel: false };
  }
  act({ id: "understood", label: `Understood this as ${INTENT_LABEL[u.intent] || specFor(u.intent)?.label || "a question"}`, state: "done", ms: tUnderstand });

  const savedNow = await saveStated({ u, message, ctx, accountFacts, email, accountId });

  if (u.intent === "save_context") {
    const text = savedNow.length
      ? `Saved to your account context, shared with your team:\n\n${savedNow.map((s) => `- ${s}`).join("\n")}\n\nI will use it in every answer from now on. What would you like to look at?`
      : "I could not save that as a business fact. Tell me things like your website address, what you sell, your target ROAS, an offer or a change you made to the site (with its date), and I will remember it for your team.";
    return reply(text, { intent: u.intent, memo: savedNow.length ? `saved to the account context: ${savedNow.join("; ")}` : undefined });
  }

  // A question about ONE named or referred-to item (a decision, a ranking inside it, its numbers, two items against each other): find it at ANY level, ask when it is missing or not
  // unique, and continue the original question from the reply. "it", "the third one", "that campaign" come from the conversation's memory.
  let qframe = null;
  const routed = await routeEntityQuestion({ message, u, ctx, pending, today, memory: lastMemory, lastEntities, lastFrame, periodCarry: ctxShift.mode === "continue" ? lastFrame?.slots : null }).catch((e) => { if (e instanceof Cancelled) throw e; console.error("entity route failed:", e?.message); return null; });
  if (routed?.reply) {
    // a reply that located an item ("it is in the campaign X") leaves that item (and where it sits) as the focus, so "that campaign" / "how is it doing?" follow
    const mem = routed.reply.focus ? updateMemory(lastMemory, { question: message, intent: "entity_followup", slots: {}, answer: routed.reply.text, entities: { level: routed.reply.focus.level, items: [{ id: routed.reply.focus.id, name: routed.reply.focus.name }] }, parents: routed.reply.parents, facts: [], periods: [] }) : lastMemory;
    return { ...reply(routed.reply.text, { intent: routed.reply.intent, pending: routed.reply.pending, memo: routed.reply.memo }), capture: null, memory: mem };
  }
  if (routed?.apply) { u.intent = routed.apply.intent; u.slots = routed.apply.slots; qframe = routed.apply.qframe; }

  if (u.intent === "take_action") {
    // Changes in the account: always previewed first and run only after a Confirm (the card's button or a typed yes). Never from a model's say-so alone.
    if (u.slots.cancel) return reply("Cancelled. Nothing was changed.", { intent: u.intent });
    if (u.slots.confirm && pending?.spec) {
      const spec = cleanDo(pending.spec);
      const out = spec ? await executeAction({ token, accountId, email, spec, currency: meta.currency, log: (entry) => logChatAction(email, accountId, entry).catch(() => null) }) : { ok: false, error: "That request is no longer valid." };
      return reply(out.ok ? `${out.done}\n\n${out.change.text} You can undo it from the Ask Sentinel history of changes, or by asking me to turn it back.` : out.error, { intent: u.intent, memo: out.ok ? `changed in the account at the person's confirmation: ${out.done}` : undefined });
    }
    // names are found by their WORDS (the person types spaces where the account has underscores), at the level asked
    const search = async (level, text) => { const r = await resolveEntity(ctx, text, level).catch(() => null); return (r?.candidates || []).map((x) => ({ id: x.id, name: x.name, status: x.status })); };
    const p = await proposeFromChat({ token, accountId, userText: message, slots: u.slots, currency: meta.currency, search });
    const blocks = [{ type: "markdown", text: p.text }, ...(p.item ? [{ type: "actions", items: [p.item] }] : [])];
    return { ...reply(p.text, { intent: u.intent, ...(p.spec ? { pending: { intent: "take_action", ask: "confirm", spec: p.spec } } : {}), memo: p.spec ? `proposed to ${p.spec.kind} ${p.spec.name}; waiting for the person to confirm` : undefined }), blocks };
  }

  // A period the person stated stays the period of the conversation until they state another one: "last 14 days", then "which ad sets have the highest cost per purchase?"
  // is still the last 14 days, whatever the new question is about. (Only a question that states its own period, or has no data period at all, escapes this.)
  const statedNow = datesFromText(message, today) ? { ...datesFromText(message, today), last_n_days: null } : periodFromText(message, today) ? { since: null, until: null, last_n_days: periodFromText(message, today) } : null;
  // Dates the person WROTE are the window, whatever the model or an earlier turn said.
  if (statedNow?.since && PERIOD_INTENTS.has(u.intent) && !patch) u.slots = { ...u.slots, since: statedNow.since, until: statedNow.until, last_n_days: null };
  let keptPeriod = null;
  if (!statedNow && (!(u.slots?.since || u.slots?.last_n_days) || u.slots?.period_defaulted) && lastMemory?.period && !pending?.ask && PERIOD_INTENTS.has(u.intent)) {
    const p = lastMemory.period;
    u.slots = { ...u.slots, since: p.since || undefined, until: p.until || undefined, last_n_days: p.last_n_days || undefined };
    keptPeriod = p.since ? `${p.since}${p.until ? ` to ${p.until}` : " onwards"}` : `the last ${p.last_n_days} days`;
  }
  const wf = WORKFLOWS[u.intent];
  const size = detail ? "full" : answerSize({ intent: u.intent, slots: u.slots, message });
  const run = { size, results: [], ledger: [], act, seq: 0, question: message, tail, signal, billJson: (json) => bill(usage, json, CHAT_MODEL), ctx, trace: [], items: [], computed: {}, defaults: [], gaps: [], notes: [...(carried.inherited.length ? [`Carried over from the previous question because this one did not state its own: ${carried.inherited.join(", ")}. The period is already named in the answer, so do NOT add a sentence about carrying anything over (never write "same window as before" or "carried over"); mention it only if the person asks.`] : []), ...(ctxShift.mode === "switch" ? [`This question moves to a different scope than the previous answer (${ctxShift.switched.join(", ")}). Do not reuse the earlier items or their numbers.`] : [])], facts: accountFacts, slots: u.slots, events: u.events };
  if (keptPeriod) run.notes.push(`The period is ${keptPeriod}, because the person stated it earlier in this conversation and this question does not state another.`);
  const emit = () => stopCheck();
  mark = Date.now();
  const res = await wf.run(run, { emit });
  const tWorkflow = Date.now() - mark;
  stopCheck();
  if (res?.fallback) {
    // The planner could not turn this into data queries: the original free agent takes it.
    onStatus("Looking into it…");
    const out = await runTurn(params);
    return { ...out, intent: "explore" };
  }

  if (res?.ask) {
    const pend = { intent: u.intent, ask: res.ask.slot, suggestion: res.ask.suggestion || null };
    return reply(res.ask.question, { intent: u.intent, pending: pend, trace: run.trace, memo: [ctx.found?.length ? `pages the ads send traffic to: ${ctx.found.join("; ")}` : "", `asked the person for ${res.ask.slot} to continue ${u.intent}${res.ask.suggestion ? ` (suggested ${res.ask.suggestion})` : ""}`].filter(Boolean).join(" | ") });
  }

  // If the question needs a source this workflow did not read (when / who: the launch and edit history), fetch it now rather than answering "I cannot".
  if (!["site_audit", "explain_concept", "what_if", "lifecycle", "delivery_check", "why_changed", "save_context"].includes(u.intent)) { await fillGaps(run); stopCheck(); }

  // Nothing at all came back and every failure is Meta's own temporary trouble: say that plainly. A model asked to write an answer from no data invents advice ("retry the pull, then check ROAS").
  if (!(run.results || []).length && run.gaps?.length && run.gaps.every((g) => /temporarily unavailable|intermittent error|\bcode 2\b|failed after \d+ attempts|service error|took longer than|request limit|too many calls/i.test(g))) {
    return reply("Meta's ads service did not return your numbers: it is having a temporary problem on its side (it answered \"service temporarily unavailable\"). Nothing is wrong with your account or with this question.\n\nTry the same question again in a minute or two. If it keeps happening, ask for a shorter period (for example the last 3 days) and I will read less data.", { intent: u.intent, trace: run.trace, memo: "Meta's service was temporarily unavailable, nothing was read; no figures were given" });
  }
  act({ id: "write", label: "Writing the answer from what was found", state: "running" });
  const known = () => `${ctx.seen}\n${userText}\n${accountFacts.map((f) => f.value).join("\n")}`;
  const rewriteOnce = (feedback) => writeOnce(feedback, 9000); // a repair gets a short fuse: a slow one costs the person more than it fixes
  const writeOnce = (feedback, timeoutMs) => write({ meta, today, facts: accountFacts, question: message, intent: u.intent, slots: u.slots, run, history, signal, feedback, timeoutMs, bill: (json, model) => bill(usage, json, model || WRITER_MODEL) });
  mark = Date.now();
  let w = await writeOnce();
  const tWrite = Date.now() - mark;
  onAction({ id: "write", label: "Wrote the answer", state: "done", ms: tWrite });
  stopCheck();
  act({ id: "check", label: "Checking the answer against your question", state: "running" });
  mark = Date.now();
  let answer = w.text;
  let failed = false;
  // A rewrite doubles the wait. Once the answer is already slow (over 12 s), the checks repair in code instead of asking the model again.
  const late = () => Date.now() - started > 12000;
  const checks = [];

  // Check 1: does it answer the question that was asked? (a tiny yes/no call; one rewrite if not)
  // It costs a model call of 2-3 s on every answer, so it runs only where a wrong angle is plausible: open-ended questions. A one-line or short answer, and a skill whose figures are all bound
  // from the data (and whose card is checked in code), cannot wander.
  if (answer && size === "full" && RELEVANCE_ON.has(u.intent)) {
    try {
      const json = await chat({ model: CHAT_MODEL.id, maxTokens: 150, signal, timeoutMs: 30000, messages: [
        { role: "system", content: 'You check whether an answer addresses a question. Reply with JSON only: {"addresses": true|false, "reason": "one short sentence"}. "addresses" is false when the answer is mainly about something else than what was asked (for example a funnel report when a website review was asked).' },
        { role: "user", content: `Question: ${message}\nKind of question: ${u.intent}\n\nStart of the answer:\n${answer.slice(0, 900)}` },
      ] });
      bill(usage, json, CHAT_MODEL);
      const verdict = parseJson(textOf(json.choices?.[0]?.message));
      if (verdict && verdict.addresses === false) {
        checks.push({ check: "relevance", reason: String(verdict.reason || "").slice(0, 160) });
        // A rewrite doubles the time of the answer, so only the kinds of question where a wrong angle is likely get one. For comparison questions the
        // headline card is already checked in code (the question contract), which is what the relevance check was guarding.
        if (REWRITE_ON.has(u.intent) && !late()) {
          const w2 = await writeOnce(String(verdict.reason || "it did not address the question"), 9000);
          if (w2.text) answer = w2.text;
        }
      }
    } catch (e) { if (e instanceof Cancelled) throw e; }
  }
  // Check 1b: a claim that something did NOT happen needs coverage that supports it (one rewrite; then the sentence is softened in code).
  if (answer) {
    let issues = claimIssues(answer, run.ledger);
    if (issues.length) {
      checks.push({ check: "coverage", reason: issues[0].reason });
      try {
        const w3 = late() ? { text: null } : await rewriteOnce(`it says "${issues[0].sentence.slice(0, 160)}" but ${issues[0].reason}. Never say that something did not happen unless the coverage shows it was checked; say what was and was not checked.`);
        if (w3.text) { answer = w3.text; issues = claimIssues(answer, run.ledger); }
      } catch (e) { if (e instanceof Cancelled) throw e; }
      if (issues.length) answer = softenClaims(answer, issues);
    }
  }
  if (!answer) {
    failed = true;
    answer = "I couldn't put a complete answer together. Please try again or ask it a little differently.";
  }

  // Figures: {F#} placeholders become the exact values from the data. A figure typed by hand that matches nothing in the evidence gets one rewrite; what still does not match is recorded.
  if (!failed && run.facts?.length) {
    const bound = bindFacts(answer, run.facts);
    answer = bound.text;
    const evidence = () => [run.results.map((r) => r.data), run.computed, run.facts.map((f) => f.text)];
    let ub = unboundNumbers(answer, evidence());
    if (ub.length >= 3 && !late()) {
      try { const w5 = await rewriteOnce(`these figures are not in the data: ${ub.join(", ")}. Quote figures only as the {F#} ids from facts_you_may_quote and do not type any figure yourself.`); if (w5.text) { const b2 = bindFacts(w5.text, run.facts); if (unboundNumbers(b2.text, evidence()).length < ub.length) answer = b2.text; } } catch (e) { if (e instanceof Cancelled) throw e; }
      ub = unboundNumbers(answer, evidence());
    }
    if (ub.length >= 2) checks.push({ check: "unbound_numbers", reason: ub.join(", ") });
    if (bound.unknown.length) checks.push({ check: "unknown_fact_ids", reason: bound.unknown.join(", ") });
  }
  // A heading mark on the FIRST line ("# The five biggest...") turns the opening sentence into a banner: it is plain text. Section headings further down stay.
  if (!failed) answer = answer.replace(/^\s*#{1,6}\s+/, "");
  // Tables and charts come from the data: for the skills that draw their own, a hand-typed table is removed (it can be sorted or labelled wrongly).
  if (!failed && DRAWS_OWN.has(u.intent)) answer = stripMarkdownTables(answer);
  // Thinking aloud in the answer ("Wait, I need to correct...") is never shown: one rewrite asking for the final answer only, then the paragraph is cut.
  if (!failed && draftTalk(answer)) {
    checks.push({ check: "draft_talk", reason: draftTalk(answer) });
    try { const w4 = late() ? { text: null } : await rewriteOnce("it contains a sentence that corrects itself (\"Wait...\", \"let me re-rank\"). Write the final answer only: no corrections and no drafts in the text."); if (w4.text && !draftTalk(w4.text)) answer = w4.text; } catch (e) { if (e instanceof Cancelled) throw e; }
    if (draftTalk(answer)) answer = removeDraftTalk(answer) || answer;
  }

  // Check 2: names quoted in the opening line must exist in the evidence or the conversation.
  if (!failed) {
    const line = headlineOf(answer);
    const bad = line ? ungroundedQuotes(line, known()) : [];
    if (bad.length) answer = answer.replace(line, stripUngrounded(line, bad));
  }

  if (!failed) { const dt = draftTalk(answer); if (dt) checks.push({ check: "draft_talk", reason: dt }); }
  onAction({ id: "check", label: "Checked the answer", state: "done", ms: Date.now() - mark });
  // A one-line (or short) answer is just its text: no card, no chart, no action list; the bigger view is offered as a follow-up.
  const direct = !failed && size !== "full";
  if (direct) answer = shrinkAnswer(answer, size);
  const report = failed ? { blocks: [{ type: "markdown", text: answer }], followups: [] } : direct ? { blocks: [{ type: "markdown", text: answer }], followups: [...(size === "one_line" ? ["Show the numbers behind this"] : []), ...(specFor(u.intent)?.answer.followups || DEFAULT_FOLLOWUPS[u.intent] || DEFAULT_FOLLOWUPS.explore)].slice(0, 4) } : parseReport(answer, ctx.visuals);
  // "Do it" buttons: an action item the writer tied to a named campaign / ad set / ad becomes runnable only when that item is found by id in the evidence.
  if (!failed && !direct) {
    const byName = async (level, name) => { const r = await runTool("list_entities", { level, names: [name] }, ctx); const hit = (r?.items || []).filter((x) => String(x.name).toLowerCase() === String(name).toLowerCase()); return hit.length === 1 ? hit[0].id : null; };
    for (const b of report.blocks) if (b.type === "actions") b.items = await resolveActions(b.items, run.results, byName);
  }
  // The at-a-glance layer goes on top; the written answer stays below it, without the headline (the card has it) and without repeating the charts already shown.
  let gistOut = null;
  if (!failed && !direct) {
    const headline = (String(answer).match(/^#\s+(.+)$/m) || [])[1] || "";
    const build = () => buildGist({ intent: u.intent, headline: headline.replace(/\*\*/g, ""), run, visuals: ctx.visuals, account: meta.name, currency: meta.currency });
    let gist = build();
    // The contract: does the headline card answer the metric and period that were asked? If not, say so on the card (it lowers the confidence).
    const broken = contractIssues({ question: message, intent: u.intent, slots: u.slots, stat: gist.verdict.stat, results: run.results, ledger: run.ledger });
    if (broken.length) { for (const b of broken) { run.gaps.push(`Headline check: ${b.text}`); checks.push({ check: "contract", reason: b.text }); } gist = build(); }
    const shown = new Set(gist.items.map((v) => v.id));
    const body = report.blocks.filter((b) => !(b.type === "visual" && shown.has(b.visual.id))).map((b, i) => (i === 0 && b.type === "markdown" ? { ...b, text: b.text.replace(/^#\s+.+\n?/m, "").trim() } : b)).filter((b) => b.type !== "markdown" || b.text);
    report.blocks = [{ type: "gist", verdict: gist.verdict, items: gist.items }, ...body];
    gistOut = gist;
  }
  // Follow-up suggestions are part of every answer: if the writer left them out, one tiny call (or a per-intent default) supplies them.
  if (!failed && report.followups.length < 2) {
    try {
      const json = await chat({ model: CHAT_MODEL.id, maxTokens: 220, signal, timeoutMs: 25000, fast: true, messages: [
        { role: "system", content: 'You suggest what a marketer will ask next. Reply with JSON only: {"followups": ["q1", "q2", "q3"]}. Three short questions (under 14 words each), specific to the answer below, each answerable from their Meta ad account or their website. Never repeat the question they just asked.' },
        { role: "user", content: `They asked: ${message}\nKind of question: ${u.intent}\nStart of our answer:\n${answer.slice(0, 700)}` },
      ] });
      bill(usage, json, CHAT_MODEL);
      const list = parseJson(textOf(json.choices?.[0]?.message))?.followups;
      if (Array.isArray(list)) report.followups = list.map((q) => String(q).trim().slice(0, 120)).filter((q) => q.length > 8).slice(0, 4);
    } catch (e) { if (e instanceof Cancelled) throw e; }
    if (report.followups.length < 2) report.followups = DEFAULT_FOLLOWUPS[u.intent] || specFor(u.intent)?.answer.followups || DEFAULT_FOLLOWUPS.explore;
  }
  const memo = [ctx.found?.length ? `pages the ads send traffic to: ${ctx.found.join("; ")}` : "", ctx.reviewed?.length ? `pages reviewed with screenshots: ${[...new Set(ctx.reviewed)].join(", ")}` : "", run.notes.find((n) => n.startsWith("Website under review")) || "", savedNow.length ? `saved to the account context: ${savedNow.join("; ")}` : ""].filter(Boolean).join(" | ");
  // What this answer showed, remembered for the next question ("these five", "the first one"). A follow-up about them keeps the same set.
  const entities = u.intent === "entity_followup" ? run.slots.refs : entitiesFromResults(run.results);
  // What this answer was built from, kept for replay (lib/chat/replay.js): never sent to the browser.
  const dropViz = (d) => { if (!d || typeof d !== "object" || Array.isArray(d)) return d; const { visuals, ...rest } = d; void visuals; return rest; };
  const capture = failed ? null : { v: 1, question: message, today, account: meta.name, currency: meta.currency, intent: u.intent, slots: u.slots, results: run.results.map((r) => ({ name: r.name, args: r.args, data: dropViz(r.data) })), visuals: ctx.visuals, items: run.items, gaps: run.gaps, notes: run.notes, computed: run.computed, ledger: run.ledger, answer, verdict: gistOut?.verdict || null, widgets: (gistOut?.items || []).map((v) => ({ type: v.type, title: v.title || "" })), checks, qframe, context: ctxShift, route: skillMatches(message, today, lastFrame).map((m) => m.id) };
  const memory = updateMemory(lastMemory, { statedPeriod: statedNow, question: message, intent: u.intent, slots: u.slots, answer, entities, facts: run.facts, periods: periodsOf(run.results) });
  return { memory, provenance: u.intent === "explain_previous" ? lastProvenance : failed ? null : buildProvenance({ question: message, intent: u.intent, slots: u.slots, results: run.results, gaps: run.gaps, facts: run.facts, notes: run.notes, defaults: run.defaults, size }), capture, memo, entities, frame: u.intent === "entity_followup" ? undefined : frameOf(u), answer: answer.replace(/\[\[v\d+\]\]\s*/g, ""), blocks: report.blocks, followups: report.followups, intent: u.intent, trace: run.trace, failed, stopped: w.model !== WRITER_MODEL.id ? "backup-model" : undefined, checks: checks.length ? checks : undefined, timings: { writerTokens: w.usage ? { completion: w.usage.completion_tokens, reasoning: w.usage.completion_tokens_details?.reasoning_tokens ?? null } : undefined, understand: tUnderstand, workflow: tWorkflow, write: tWrite, check: Date.now() - mark, total: Date.now() - started, model_skipped: u.codeRoute || null }, ms: Date.now() - started, account: meta.name, skills: [u.intent] };
}
