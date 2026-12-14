import { RANK_METRICS, canonicalMetric, metricById, ASK_PATTERNS, BREAKDOWN_METRICS, CART_LEAK_RE, DELIVERY_METRICS, LOOKUP_METRICS, STAT_SPEC, TREND_METRICS, WHY_METRICS } from "../metrics";

// Guards that apply to EVERY answer, whatever the question type: what each data step really covered (the coverage ledger), shortening evidence
// without hiding its ends, checking the answer's claims of absence against that coverage, and checking that the headline answers the metric and
// period the person asked about. Pure functions (no model, no network), so lib/chat/checks.js can test them with the real failures.

// ── questions about WHEN or BY WHOM something happened (launched, created, paused, edited) need dates and events, not performance numbers ──
export const EVENT_Q = /\b(when|what date|launch(ed|es|ing)?|created?|set up|started|turned (it )?(off|on)|switched (it )?(off|on)|edited|(was|were|been|got) changed|what (has )?changed|who (made|did|changed|paused|edited|created|launched|turned))\b/i;
const EVENT_EXEMPT = new Set(["site_audit", "explain_concept", "what_if", "lifecycle", "delivery_check", "why_changed", "save_context", "entity_decision", "entity_followup", "ranked_scope", "account_metrics", "landing_pages", "count_items"]);
/** Entities (ad sets, campaigns, ads) created inside a window of dates, newest first. Each needs `created` as YYYY-MM-DD. */
export function createdIn(items, since, until) {
  return items.filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(String(e.created || "")) && (!since || e.created >= since) && (!until || e.created <= until)).sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

// ── follow-ups that point at what the last answer showed ("which campaigns are these five ad sets in?") ──
export const REFERS_BACK = /\b(these|those|them|they|their|the same (ones?|five|three|four|ad sets?|campaigns?|ads?)|the (above|previous (answer|list|ones?|results?|campaigns?|ad ?sets?|ads)|top (\d+|five|three|four|ten))|each of (them|these|those)|of the (five|four|three|ten|\d+)|the (five|four|three|ten) (campaigns|ad ?sets|ads)|(first|second|third|top|last) one|that (ad set|campaign|ad)|this (ad set|campaign|ad))\b/i;
const NOT_ENTITY = /\b(these|those)\s+(numbers|figures|metrics|results|stats|statistics|data|terms|words|things|changes|days|weeks)\b/i;
/** An unmistakable pointer at the last answer's list ("these five ad sets", "the first one"): with no list to point at, ask instead of guessing. */
export const strongRefersBack = (q) => /\b(these|those|the same)\s+(\w+\s+)?(ad ?sets?|campaigns?|ads|ones)\b|\bthe (first|second|third|top) one\b/i.test(String(q || ""));
/** Does the question point at what the last answer listed? ("these numbers" does not.) */
// a question that says it is about the ACCOUNT ("blended", "account-level", "overall") has left the items of the last answer behind, unless it points at them by name ("these five campaigns")
const OWN_SCOPE = /\b(since|created|launched|from|between|last \d+|past \d+|this (week|month)|last (week|month)|yesterday|today)\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)/i;
const ONLY_A_COUNT = (q) => !/\b(these|those|them|they|their|the same|above|previous|first one|second one|third one|top one|that (ad set|campaign|ad)|this (ad set|campaign|ad)|each of)\b/i.test(q);
export const refersBack = (q) => REFERS_BACK.test(String(q || "")) && !(OWN_SCOPE.test(String(q || "")) && ONLY_A_COUNT(String(q || ""))) && !NOT_ENTITY.test(String(q || "")) && !(ACCOUNT_WORDS.test(String(q || "")) && !strongRefersBack(q));
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
/** "these three ad sets" -> the first 3 of what the last answer listed. */
export function takeCount(question, items) {
  const m = String(question || "").match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:of\s+)?(?:these\s+|those\s+|the\s+)?(?:top\s+)?(?:ad ?sets?|campaigns?|ads|ones)\b/i) || String(question || "").match(/\b(?:these|those)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  const n = m ? (NUM_WORDS[m[1].toLowerCase()] || Number(m[1])) : 0;
  return n > 0 && n < items.length ? items.slice(0, n) : items;
}
/** The named things the answer showed, with their ids when the data had them: { level, items: [{ id?, name }] } or null. Remembered for the next question. */
export function entitiesFromResults(results, { max = 12, top = null } = {}) {
  for (const r of results) {
    // a ranking (inside a scope or across the account): the ranked items, by id
    if (r.name === "rank_entities" && ["campaign", "adset", "ad"].includes(r.data?.level) && r.data.ranked?.length) return { level: r.data.level, rankOrder: (((metricById(r.data.metric)?.dir ?? 1) >= 0 && r.data.order === "desc") || ((metricById(r.data.metric)?.dir ?? 1) < 0 && r.data.order === "asc")) ? "best_first" : "worst_first", items: r.data.ranked.slice(0, top || max).map((x) => ({ ...(x.id ? { id: String(x.id) } : {}), name: x.name })) };
  }
  for (const r of results) {
    const d = r.data || {};
    if (r.name === "get_performance" && !r.args?.daily && (!r.args?.breakdown || r.args.breakdown === "none") && ["campaign", "adset", "ad"].includes(r.args?.level) && d.rows?.length) {
      return { level: r.args.level, items: d.rows.slice(0, top || max).map((x) => ({ ...(x.id ? { id: String(x.id) } : {}), name: x.name })) };
    }
  }
  for (const r of results) {
    const d = r.data || {};
    if (r.name === "list_entities" && d.items?.length) return { level: d.level, items: d.items.slice(0, d.created_window ? 60 : max).map((x) => ({ id: String(x.id), name: x.name })) };
    if (r.name === "compare_periods" && d.biggest_movers?.length && ["campaign", "adset", "ad"].includes(d.level) && d.breakdown === "none") return { level: d.level, items: d.biggest_movers.slice(0, max).map((x) => ({ name: x.name })) };
    if (r.name === "query_insights" && d.mode === "rows" && d.rows?.length && d.spec?.level && d.spec.level !== "account" && d.spec.breakdown === "none") return { level: d.spec.level, items: d.rows.slice(0, max).map((x) => ({ name: x.name })) };
  }
  return null;
}
/** Each remembered entity paired with its record from a list (by id; by name only when it has no id), in the order it was shown. */
export function matchEntities(refs, list) {
  const byId = new Map(list.map((e) => [String(e.id), e]));
  const byName = new Map();
  for (const e of list) { const k = String(e.name).toLowerCase(); if (!byName.has(k)) byName.set(k, e); }
  return refs.map((r, i) => ({ n: i + 1, ref: r, found: (r.id && byId.get(String(r.id))) || (!r.id && byName.get(String(r.name).toLowerCase())) || null }));
}

// ── follow-ups that continue the last question ("and last week?", "what about CTR?", "break that down by device") keep what it was about ──
const CONTINUES = /^\s*(and|also|what about|how about|same|now|then|ok(ay)?|compare|break (it|that|this) down|split (it|that|this))\b|\b(that|it|same|this(?! (week|month|year|quarter|day|time|period)\b)|there|instead|too|as well)\b/i;
const PERIOD_NAMED = /\b(last|past|previous|this|next)\s+(\d+\s+)?(day|week|month|year)s?\b|\b\d+\s*(day|week|month)s?\b|\b(today|yesterday|since|after|before|between|until|till)\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b|\bq[1-4]\b/i;
const LEVEL_NAMED = /\b(campaigns?|ad ?sets?|ads)\b/i;
const DIMENSION_NAMED = /\b(device|iphone|android|ipad|desktop|mobile|age|gender|placement|region|country|state)s?\b/i;
const FRAME_INTENTS = new Set(["delivery_check", "lifecycle", "why_changed", "account_health", "funnel_diagnosis", "performance_lookup", "breakdown_analysis", "segment_trend", "creative_review", "budget_advice", "explore", "account_metrics", "ranked_scope", "entity_decision", "landing_pages", "count_items", "entity_metrics", "metric_trend", "entity_compare"]);
const METRIC_OK = { why_changed: WHY_METRICS, performance_lookup: LOOKUP_METRICS, breakdown_analysis: BREAKDOWN_METRICS, segment_trend: TREND_METRICS };
const toKey = (m) => (m === "cpa" ? "cost_per_purchase" : m);
/** What this answer was about, remembered for the next question: its intent and the period, metric, level and cut it used. null when it was not a data answer. */
export function frameOf(u) {
  if (!u || !FRAME_INTENTS.has(u.intent)) return null;
  const s = u.slots || {};
  const slots = {};
  for (const k of ["last_n_days", "since", "until", "metric", "level", "dimension", "name_contains", "mode", "order", "top_n", "orderBy", "bucket", "entity", "scope", "rank", "waste"]) if (s[k]) slots[k] = s[k];
  if (s.metrics?.length) slots.metric = s.metrics[0];
  if (s.dimensions?.length) slots.dimension = s.dimensions[0];
  if (u.intent === "entity_compare" && (s.entities || []).length >= 2) slots.compared = true; // the pair itself lives in the conversation memory
  return Object.keys(slots).length ? { intent: u.intent, slots } : null;
}
/**
 * A follow-up that does not state its own period, metric, level or cut inherits them from the last answer's frame.
 * Only when the wording continues the last question ("and", "what about", "that", "same"...), never for a fresh one.
 * -> { slots, inherited: ["the last 14 days", "ROAS"] } (inherited lists what was carried, so the answer can say so).
 */
export function inheritFrame(message, u, last) {
  const q = String(message || "");
  const none = { slots: u.slots, inherited: [] };
  if (!last?.slots || !FRAME_INTENTS.has(u.intent) || !CONTINUES.test(q)) return none;
  const s = { ...(u.slots || {}) }; const from = last.slots; const inherited = [];
  if (!s.last_n_days && !s.since && !s.until && !PERIOD_NAMED.test(q) && (from.last_n_days || from.since)) {
    if (from.since) { s.since = from.since; if (from.until) s.until = from.until; inherited.push(`${from.since}${from.until ? ` to ${from.until}` : " onwards"}`); }
    else { s.last_n_days = from.last_n_days; inherited.push(`the last ${from.last_n_days} days`); }
  }
  const okM = METRIC_OK[u.intent];
  const fromMetric = from.metric && toKey(from.metric);
  if (okM && fromMetric && okM.includes(fromMetric) && !metricsAsked(q).length) {
    if (u.intent === "segment_trend") { if (!s.metrics?.length) { s.metrics = [fromMetric]; inherited.push(fromMetric.replace(/_/g, " ")); } }
    else { s.metric = fromMetric; inherited.push(fromMetric.replace(/_/g, " ")); }
  }
  if (u.intent === "performance_lookup" && from.order && !RANK_END.test(q)) { s.order = from.order; if (from.waste) s.waste = true; inherited.push(from.order === "bottom" ? "lowest first" : "highest first"); }
  if ((u.intent === "performance_lookup" || u.intent === "lifecycle") && from.level && !LEVEL_NAMED.test(q) && !ACCOUNT_WORDS.test(q)) { s.level = from.level; inherited.push(`${from.level === "adset" ? "ad set" : from.level} level`); }
  if (["breakdown_analysis", "segment_trend"].includes(u.intent) && from.dimension && !DIMENSION_NAMED.test(q)) {
    if (u.intent === "breakdown_analysis") s.dimensions = [from.dimension]; else s.dimension = from.dimension;
    inherited.push(`by ${from.dimension}`);
  }
  if (u.intent === "lifecycle" && from.name_contains && !s.name_contains) { s.name_contains = from.name_contains; inherited.push(`names containing "${from.name_contains}"`); }
  return { slots: s, inherited };
}

// ── "Should I shift budget from A to B?" names both sides but no amount: answer with a standard first step instead of asking for a number ──
export const DEFAULT_SHIFT_PCT = 10;
/** The budget a scenario moves: an amount or percent the person gave, else the standard 10% test step (defaulted: true). null when the source has no spend. */
export function scenarioMove(slots, fromSpend) {
  const spend = Number(fromSpend) || 0;
  if (!(spend > 0)) return null;
  if (slots?.amount > 0) return { moved: Math.min(slots.amount, spend), defaulted: false };
  if (slots?.shift_pct > 0) return { moved: (spend * Math.min(slots.shift_pct, 100)) / 100, defaulted: false };
  return { moved: (spend * DEFAULT_SHIFT_PCT) / 100, defaulted: true };
}

/** A name matches what a person typed when every word of it appears in the name, whatever the separators ("Interest ABO 3 NOV" finds "..._Interest_ABO_3_NOV_2026"). */
const words = (t) => String(t || "").toLowerCase().split(/[^a-z0-9+]+/).filter(Boolean);
export const nameHas = (name, text) => { const w = words(text); if (!w.length) return true; const hay = ` ${words(name).join(" ")} `; return w.every((x) => hay.includes(x)); };

// ── which columns a follow-up about listed items asks for: a table of facts the person did not ask for is noise ──
/** Extra columns (beyond the item's name) the question asks for: campaign (parent), status, launched, spend, roas. Empty: no table, the written answer is enough. */
export function entityColumns(question) {
  const q = String(question || "");
  const cols = [];
  if (/\b(which|what)\s+(campaigns?|ad ?sets?)\b|\b(inside|sit(ting|s)?|belong|part of|parent|under|within)\b/i.test(q) && !/\b(cbo|abo)\b/i.test(q)) cols.push("campaign");
  if (/\b(status|active|paused|live|running|on or off)\b/i.test(q)) cols.push("status");
  if (/\b(launch(ed)?|created|when|date|start(ed)?|how old|age of)\b/i.test(q)) cols.push("launched");
  if (/\b(spen[dt]|spent|cost|budget|perform|roas|return|revenue|purchases?|cpa|ctr|cpm|results?|doing|numbers?)\b/i.test(q)) cols.push("spend", "roas");
  return cols;
}

// ── a decision about one named item ("Should I pause X given its frequency is rising?") ──
export const DECIDE_Q = /\bwhat about (pausing|scaling|cutting|raising|reducing|increasing|decreasing|boosting|keeping|stopping)\b|\bshould i (pause|stop|turn (it )?off|kill|switch (it )?off|scale|increase|raise|cut|reduce|decrease|keep|boost)\b|\b(is it|would it be) (worth|better|wise) (to )?(pausing|scaling|pause|scale|keeping|cutting)\b|\b(pause|scale) (it|this|that)\b.*\?/i;
export const PAUSE_Q = /\b(pause|stop|turn (it )?off|kill|switch (it )?off)\b/i;
const STOP_WORDS = new Set(["the", "my", "this", "that", "our", "campaign", "ad", "adset", "set", "ads", "campaigns"]);
/**
 * The names a question points at, read from its own words: an identifier written as one token with underscores or pipes (prs_Jackets_pre_ces_CAT_cee_3Nov),
 * text in quotes, or "the <words> campaign / ad set / ad". -> [{ text, level|null }]. The understanding step may add more; these never need a model.
 */
export function mentionsFromText(question) {
  const q = String(question || "");
  const out = [];
  const add = (text, level = null) => { const t = text.trim().replace(/[.,;:!?]+$/, ""); if (t.length >= 3 && !out.some((m) => m.text.toLowerCase() === t.toLowerCase())) out.push({ text: t, level }); };
  for (const m of q.matchAll(/["“']([^"”']{4,160})["”']/g)) add(m[1]);
  for (const m of q.matchAll(/\b[A-Za-z0-9+|.-]+(?:_[A-Za-z0-9+|.-]+){2,}\b/g)) add(m[0]);
  for (const m of q.matchAll(/\bthe ([A-Za-z0-9+|/ ._-]{3,80}?) (campaign|ad ?set|ad)\b/gi)) {
    const words = m[1].trim().split(/\s+/).filter((w) => !STOP_WORDS.has(w.toLowerCase()));
    if (words.length) add(words.join(" "), m[2].toLowerCase().replace(/\s/g, "").replace("adset", "adset"));
  }
  // "How is Interest ABO 3 NOV doing?", "tell me about X", "the CPA of X" (a name without the word campaign / ad set)
  const GENERIC = /^(?:my |the |our )?(?:account|campaigns?|ads?|ad ?sets?|business|performance|numbers|stats|it|they|by|cost|cpc|cpp|conversion|cart|click|return|aov|everything|things|spend|(?:first|second|third|fourth|fifth|top|best|worst|last|other|same|next)\b|one\b|ones\b|both|each|all|roas|cpa|ctr|cpm|that|this|them|these|those|last|this|past|week|month|today|yesterday)\b/i;
  const tail = "(?=\\s+(?:for|in|over|during|yesterday|today|last|this|past|vs|versus|against|compared)\\b|[?.!,]|$)";
  const grab = (re) => { for (const m of q.matchAll(re)) { const raw = m[1].replace(/\b(campaign|ad ?set|adset|ad)\s*$/i, "").trim(); if (/^(\d{1,2}\b|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|last\b|past\b|this\b|previous\b|yesterday|today|the (last|past|previous|week|month)|for\b|over\b|during\b|in the\b|scal\w+|paus\w+|cut\w*|rais\w+|increas\w+|reduc\w+|restor\w+|turn\w*|mov\w+|resum\w+)/i.test(raw) || /\b(one|ones) instead\b|\binstead\b/i.test(raw)) continue; const lvl = (m[1].match(/\b(campaign|ad ?set|adset|ad)\s*$/i) || [])[1]; if (raw.length >= 3 && !GENERIC.test(raw)) add(raw, lvl ? lvl.toLowerCase().replace(/\s/g, "").replace("adset", "adset") : null); } };
  grab(/\bhow (?:is|are|was|were|did|has|have|'s)\s+(?:the\s+)?(.{3,80}?)\s+(?:doing|performing|going|done|perform|looking|trending|do|fare|fared)\b/gi);
  grab(new RegExp(`\\b(?:tell me about|what about|how about)\\s+(?:the\\s+)?(.{3,80}?)${tail}`, "gi"));
  grab(new RegExp(`\\b(?:cpa|roas|ctr|cpm|spend|revenue|purchases|frequency|reach|impressions|cost per purchase)\\s+(?:of|for)\\s+(?:the\\s+)?(.{3,80}?)${tail}`, "gi"));
  return out.slice(0, 3);
}

const DIR_RE = /\b(rising|rises?|rose|going up|goes up|increas\w+|higher|growing|climbing|creeping up|up)\b|\b(falling|falls?|fell|dropping|drops?|dropped|going down|goes down|declin\w+|lower|decreas\w+|shrinking|dipping|down)\b/i;
/** The claims a question states about metrics ("its frequency is rising and CTR is falling") -> [{ metric, direction: "up"|"down" }]. They are checked against the data, not assumed. */
export function claimsFromText(question) {
  const q = String(question || "");
  const out = [];
  for (const [id, re] of ASK_PATTERNS) {
    if (id === "cart_to_purchase" || id === "cvr") continue;
    const m = q.match(re);
    if (!m) continue;
    const d = q.slice(m.index + m[0].length, m.index + m[0].length + 45).split(/[.?!]/)[0].match(DIR_RE);
    if (d && !out.some((c) => c.metric === id)) out.push({ metric: id, direction: d[1] ? "up" : "down" });
  }
  return out;
}

// ── the period a question STATES in its own words (the model's slot is not trusted for the data skills: "3 NOV" once became "1 day") ──
const WORD_NUM = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14, thirty: 30 };
/** Days a question names ("last 7 days", "past two weeks", "last week", "last month", "yesterday"), or null. */
/** 1 (Monday) to 7 (Sunday) of an ISO date. */
export const weekdayOf = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
export function periodFromText(question, today = null) {
  const q = String(question || "");
  const m = q.match(/\b(?:last|past|previous)\s+(\d+|a|one|two|three|four|five|six|seven|ten|fourteen|thirty)\s+(day|week|month)s?\b/i);
  if (m) { const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORD_NUM[m[1].toLowerCase()]; return Math.min(n * { day: 1, week: 7, month: 30 }[m[2].toLowerCase()], 90); }
  { const h = q.match(/\bpichle\s+(\d+)\s+din\b/i); if (h) return Math.min(Number(h[1]), 90); }
  if (/\bpichle (hafte|hafta|week)\b|\bpichhle hafte\b/i.test(q)) return 7;
  if (/\bpichle (mahine|mahina|month)\b/i.test(q)) return 30;
  if (/\bkal\b/i.test(q)) return 1;
  if (/\b(?:last|past|previous) fortnight\b|\bpast two weeks\b/i.test(q)) return 14;
  if (/\b(?:last|past|previous) quarter\b/i.test(q)) return 90;
  if (today && /\bthis month\b|\bmonth (so far|to date)\b|\bmtd\b/i.test(q)) { const d = Number(String(today).slice(8, 10)) - 1; return Math.max(d, 1); }
  if (today && /\bthis week\b|\bweek (so far|to date)\b|\bwtd\b/i.test(q)) return Math.max(weekdayOf(today) - 1, 1); // Monday to yesterday
  if (/\b(?:last|past|previous) week\b/i.test(q)) return 7;
  if (/\b(?:last|past|previous) month\b/i.test(q)) return 30;
  if (/\byesterday\b/i.test(q)) return 1;
  return null;
}

// ── a plain number for the account ("What is the account-level blended cost per purchase and ROAS for 1-7 Dec 2026?", "What was my ROAS last week?") ──
const MONTH_NUM = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const monthOf = (w) => MONTH_NUM[String(w).toLowerCase().slice(0, 4) === "sept" ? "sept" : String(w).toLowerCase().slice(0, 3)];
/** A date range written in the question ("1-7 Dec 2026", "1 Dec to 7 Dec", "from 24 Nov until 7 Dec"). Year defaults to the year of `today`. -> { since, until } | null */
export function datesFromText(question, today) {
  const q = String(question || "");
  const year = Number(String(today || "").slice(0, 4)) || new Date().getUTCFullYear();
  const mon = "(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*";
  let m = q.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|to|until|till|through|and)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}\\.?(?:,?\\s+(\\d{4}))?`, "i"));
  if (m) { const mm = monthOf(m[3]); const y = Number(m[4]) || year; return valid(iso(y, mm, m[1]), iso(y, mm, m[2])); }
  m = q.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}\\.?(?:,?\\s+(\\d{4}))?\\s*(?:-|–|—|to|until|till|through|and)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}\\.?(?:,?\\s+(\\d{4}))?`, "i"));
  if (m) { const y2 = Number(m[6]) || year; const y1 = Number(m[3]) || y2; return valid(iso(y1, monthOf(m[2]), m[1]), iso(y2, monthOf(m[5]), m[4])); }
  // "since 10 Nov", "from 10 Nov onwards", "after 10 November": from that day up to today
  m = q.match(new RegExp(`\\b(?:since|from|after|starting|beginning)\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}\\.?(?:,?\\s+(\\d{4}))?`, "i")) || q.match(new RegExp(`\\b(?:since|from|after|starting|beginning)\\s+${mon}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "i"));
  if (m) {
    const dayFirst = /^\d/.test(m[1]);
    const day = dayFirst ? m[1] : m[2]; const monWord = dayFirst ? m[2] : m[1]; const y = Number(m[3]) || year;
    const since = iso(y, monthOf(monWord), day); const until = String(today || "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(until)) return valid(since, until);
  }
  // a whole month by name: "in November", "for December so far", "last November" (the month is the one just gone, or this year's, never one in the future)
  m = q.match(/(?<![\w])(?:(?:in|for|during|of|from|over|throughout)\s+|last\s+|this\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\b(?!\s*\d{1,2}\b)(?:,?\s+(\d{4}))?(\s+(?:so far|to date|till now|until now))?/i);
  if (m && (m[1].toLowerCase() !== "may" || /\b(in|for|during|of|from|over|throughout|last|this)\s+may\b/i.test(q)) && /^\d{4}-\d{2}-\d{2}$/.test(String(today || ""))) {
    const mm = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"].indexOf(m[1].toLowerCase()) + 1;
    const nowM = Number(today.slice(5, 7)); const nowY = Number(today.slice(0, 4));
    const y = Number(m[2]) || (mm > nowM ? nowY - 1 : nowY);
    const last = new Date(Date.UTC(y, mm, 0)).getUTCDate();
    const since = iso(y, mm, 1);
    let until = iso(y, mm, last);
    if (m[3] || until > today) until = today; // this month (or "so far") runs to today
    return valid(since, until);
  }
  return null;
}
const valid = (a, b) => (/^\d{4}-\d{2}-\d{2}$/.test(a) && /^\d{4}-\d{2}-\d{2}$/.test(b) && !Number.isNaN(Date.parse(a)) && !Number.isNaN(Date.parse(b)) && a <= b ? { since: a, until: b } : null);

export const ACCOUNT_WORDS = /\b(account[- ]level|whole account|entire account|overall|blended|in total|total|across (the|my|our) account|for (the|my|our) account|my account|the account)\b/i;
const SCALAR_LEAD = /^\s*(what|how much|how many|show me|tell me|give me|what's|whats)\b/i;
const NOT_SCALAR = /\bbudgets?\b|\b(campaigns?|ad ?sets?|ads|creatives?|top|best|worst|rank\w*|highest|lowest|by (device|age|gender|placement|region|country|hour|day|week|month)|iphone|android|ipad|desktop|mobile|trend|week by week|over time|why|should|compare|vs|versus|mean|means|meaning|explain|definition|stand for|how (do|does|to|should)|which|who|when|good|bad|benchmarks?|normal|typical|healthy|industry|ideal|acceptable|target|pages?|website|site|urls?|links?)\b/i;
/**
 * A question that wants the account's own number(s) for a period, with no ranking, cut, trend, reason or explanation in it.
 * -> { metrics: [ids], since, until, last_n_days } | null. since/until come from dates written in the question, last_n_days from its words.
 */
export function accountScalarFrame(question, today, lastFrame = null) {
  const q = String(question || "");
  // "How did the account do yesterday?": the headline numbers for that day, not an account review
  if (/^\s*(?:how (?:did|is|was|are|has|have)|how's)\s+(?:the |my |our )?(?:account|ads|business|performance|campaigns)\b[^.?!]*\b(?:do|doing|done|perform\w*|go|going|gone|look\w*|fare|fared)\b/i.test(q) && (periodFromText(q, today) || datesFromText(q, today))) {
    const dates = datesFromText(q, today);
    // "How is my account doing over the last 7 days?" asks for a read of the whole account, not two numbers: more than a day or two goes to the account review (spend, revenue, purchases, cost per purchase, funnel, what moved).
    const days = dates ? Math.round((Date.parse(dates.until) - Date.parse(dates.since)) / 86400000) + 1 : periodFromText(q, today);
    if (Number(days) >= 3) return null;
    return { metrics: ["roas", "spend"], context: ["purchases", "cost_per_purchase"], since: dates?.since || null, until: dates?.until || null, last_n_days: dates ? null : periodFromText(q, today) };
  }
  // "how does that compare to the account?": the item the conversation is on, set against the account (the entity numbers skill), not the account's own number
  if (/\b(compare[sd]?|vs\.?|versus|against|relative to)\b[^.?!]*\baccount\b/i.test(q) && /\b(that|it|this|its|them|those|these)\b/i.test(q) && /^\s*(how|what|and|is|are|does|do)\b/i.test(q)) return null;
  // "what is its CPA?", "and that one's reach?": a question about an ITEM the conversation pointed at, never the account's number
  if (/\b(its|it|his|her|their|that one|this one|that (campaign|ad ?set|ad)|this (campaign|ad ?set|ad))\b/i.test(q) && !ACCOUNT_WORDS.test(q) && !/\b(is|was) it\b.*\b(account)\b/i.test(q)) return null;
  if (NOT_SCALAR.test(q) && !ACCOUNT_WORDS.test(q)) return null;
  if (/\b(top|best|worst|rank\w*|highest|lowest|by (device|age|gender|placement|region|country)|iphone|android|ipad|desktop|mobile|trend|week by week|over time|why|should|mean|means|explain|definition|which|who|when|good|bad|benchmarks?|normal|typical|healthy|industry|ideal|acceptable|target|pages?|website|site|urls?|links?)\b/i.test(q)) return null;
  if (!ACCOUNT_WORDS.test(q) && !SCALAR_LEAD.test(q) && !/\b(kya|kitna|kitne|batao|bataiye)\b/i.test(q) && !(q.split(/\s+/).length <= 10 && isMetricPhrase(q))) return null;
  let metrics = metricsAsked(q).filter((k) => STAT_SPEC[k] || k === "cart_to_purchase");
  // "and for the whole account?": the metric of the last question carries over
  const lastMetric = lastFrame?.slots?.metric ? canonicalMetric(lastFrame.slots.metric) : null;
  if (!metrics.length && lastMetric && STAT_SPEC[lastMetric] && continuesLast(q)) metrics = [lastMetric];
  if (!metrics.length) return null;
  if (/\b(campaigns?|ad ?sets?|ads|creatives?)\b/i.test(q) && !ACCOUNT_WORDS.test(q)) return null;
  const d = datesFromText(q, today);
  const words = d ? null : periodFromText(q, today);
  const carry = !d && !words && continuesLast(q) ? lastFrame?.slots : null;
  // one number alone is a thin answer: the figures that explain it ride along as context (they feed the sentence, not extra tiles)
  const CONTEXT = { roas: ["spend", "purchases", "cost_per_purchase"], spend: ["purchases", "roas"], purchases: ["spend", "cost_per_purchase", "roas"], cost_per_purchase: ["spend", "purchases", "roas"], revenue: ["spend", "roas", "purchases"] };
  const context = metrics.length === 1 ? (CONTEXT[metrics[0]] || []).filter((m) => STAT_SPEC[m]) : [];
  return { metrics: metrics.slice(0, 4), ...(context.length ? { context } : {}), since: d?.since || carry?.since || null, until: d?.until || carry?.until || null, last_n_days: d ? null : words || (carry && !carry.since ? carry.last_n_days || null : null) };
}

// ── a ranking inside a named scope ("Which creatives inside the LAL CBO 21 October campaign have the worst cart-to-purchase rate?") ──
// "inside it", "in the first one", "its ads", "which of its ads": the scope is something the conversation already pointed at
const REF_SCOPE = /\b(?:inside|within|in|under|of)\s+(?:it(?!\s+(?:last|this))|that(?!\s+(?:period|week|month|day|time|window|range|year|quarter|date))|this(?!\s+(?:period|week|month|day|time|window|range|year|quarter|date))|there|(?:the\s+)?(?:first|second|third|fourth|fifth|last|best|worst)\s+one|that\s+(?:campaign|ad ?set)|this\s+(?:campaign|ad ?set))\b|\b(?:its|their)\s+(?:ads|ad ?sets|creatives)\b/i;
const RANK_WORD = /\b(worst|best|top|highest|lowest|biggest|largest|most|least|bottom|rank(ed|ing)?|weakest|strongest)\b/i;
const LEVEL_PARENT = { ad: ["campaign", "adset"], adset: ["campaign"] };
/**
 * The ranking a question asks for, read from its words: what to rank (creatives / ads -> ad, ad sets), by which metric (any ranking metric, including the derived
 * cart-to-purchase rate), which end, how many, and the scope mention ("inside the LAL CBO 21 October campaign"). null unless all of level, metric, rank word and scope are there.
 * -> { level, metric, order: "asc"|"desc", top_n, last_n_days, scope: { text, level } }
 */
export function rankFrameFromText(question) {
  const q = String(question || "");
  const refScope = REF_SCOPE.test(q);
  if (!RANK_WORD.test(q) && !refScope) return null;
  const head = q.split(/\b(?:inside|within|under|in)\b/i)[0] || q;
  const level = /\bad ?sets?\b/i.test(head) ? "adset" : /\b(creatives?|ads?)\b/i.test(head) ? "ad" : null;
  if (!level) return null;
  const metric = metricsAsked(q).find((k) => RANK_METRICS.includes(k)) || (refScope ? "spend" : null);
  if (!metric) return null;
  const named = mentionsFromText(q).find((m) => m.level && LEVEL_PARENT[level].includes(m.level));
  const scope = named || (refScope ? { text: null, level: null, ref: true } : null);
  if (!scope) return null;
  const def = metricById(metric);
  const worst = /\b(worst|lowest|least|bottom|weakest|smallest)\b/i.test(q);
  // "highest / most / biggest" is the biggest VALUE and "lowest / least / smallest" the smallest, whatever the metric; only "best" / "worst" depend on which direction is good
  const literal = /\b(highest|most|biggest|largest)\b/i.test(q) ? 1 : /\b(lowest|least|smallest|fewest|cheapest)\b/i.test(q) ? -1 : 0;
  const dir = literal ? literal : def.dir === 0 ? (worst ? -1 : 1) : (worst ? -def.dir : def.dir); // 1 = highest value first
  const n = q.match(/\b(?:top|best|worst|bottom|lowest|highest)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  const days = q.match(/\b(?:last|past)\s+(\d+)\s+days?\b/i);
  return { level, metric, order: dir === 1 ? "desc" : "asc", top_n: n ? (NUM_WORDS[n[1].toLowerCase()] || Number(n[1])) : null, last_n_days: periodFromText(q), scope };
}

/** Markdown tables in a written answer: the tables and charts come from the data, so a hand-typed one is removed (it can be mis-sorted or mis-labelled). */
export function stripMarkdownTables(text) {
  const lines = String(text || "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || "")) { while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) i++; i--; continue; }
    out.push(lines[i]);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** The answer without the paragraph that thinks aloud ("Wait, I need to correct..."). */
export function removeDraftTalk(text) {
  return String(text || "").split(/\n{2,}/).filter((p) => !draftTalk(p)).join("\n\n");
}

// ── number binding: every figure in the prose should come from the evidence ──
const nums = (text) => { const out = []; for (const m of String(text).matchAll(/\d[\d,]*\.?\d*/g)) { const v = Number(m[0].replace(/,/g, "").replace(/\.$/, "")); if (Number.isFinite(v)) out.push(v); } return out; };
/**
 * Figures in an answer's prose that match nothing in its evidence (within 1%, or a percent / x100 of one). Dates, years, fenced blocks and small whole numbers
 * (counts like "5 ads") are not checked. -> [string]. A figure the writer worked out itself (a sum, a difference) shows up here too: it is a signal to look, not a verdict.
 */
export function unboundNumbers(text, evidence) {
  const have = nums(typeof evidence === "string" ? evidence : JSON.stringify(evidence)).map(Math.abs);
  const prose = String(text || "").replace(/```[\s\S]*?```/g, "").replace(/\d{4}-\d{2}-\d{2}/g, "").replace(/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*( \d{4})?/gi, "").replace(/\b(19|20)\d{2}\b/g, "");
  const near = (v, w) => Math.abs(v - w) <= Math.max(0.06, Math.abs(w) * 0.01);
  const bad = [];
  for (const m of prose.matchAll(/\d[\d,]*\.?\d*/g)) {
    const raw = m[0].replace(/\.$/, "");
    const v = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(v) || (Number.isInteger(v) && v < 100 && !raw.includes(","))) continue;
    if (!have.some((w) => near(v, w) || near(v, w * 100) || near(v * 100, w) || near(v, w / 1000) || near(v, w * 1000))) bad.push(raw);
  }
  return [...new Set(bad)].slice(0, 8);
}

// ── draft talk: the writer thinking aloud inside the answer ("Wait, I need to correct the framing") is never part of an answer ──
const DRAFT_RE = /(^|\n|[.!?]\s+)(wait\b|hold on\b|let me (re-?rank|re-?do|redo|correct|recalculate|recompute|fix)|i need to (correct|redo|fix|re-?rank)|oops\b|actually,? (the|i|that|this)\b|scratch that)[^\n]{0,120}/i;
/** The first sentence that reads like the writer correcting itself, or null. */
export function draftTalk(answer) { const m = String(answer || "").match(DRAFT_RE); return m ? m[0].replace(/^[.!?\s]+/, "").slice(0, 140) : null; }

// ── carts that do not become purchases: the metric is the cart-to-purchase rate across cohorts, never the number of carts ──
export const CART_LEAK_Q = CART_LEAK_RE;
/**
 * Cohorts (a device, an age group, a campaign, an ad set...) ranked by how many carts they lose against the ACCOUNT's own cart-to-purchase rate.
 * cohorts: [{ kind, name, carts, purchases }]; account: { carts, purchases }. Eligible = enough carts to read a rate from.
 * excess_abandoned = purchases the cohort would have had at the account's rate, minus what it had (positive = it leaks).
 * -> { account_rate_pct, ranked (worst first), small_left_out }
 */
export function rankCartCohorts(cohorts, account, { minCarts = 30, minShare = 0.02 } = {}) {
  const carts = Number(account?.carts) || 0;
  const rate = carts > 0 ? (Number(account.purchases) || 0) / carts : null;
  if (rate === null) return { account_rate_pct: null, ranked: [], small_left_out: cohorts.length };
  const floor = Math.max(minCarts, carts * minShare);
  const withRate = cohorts.filter((c) => c.carts > 0).map((c) => ({ ...c, rate_pct: Math.round((c.purchases / c.carts) * 1000) / 10, gap_pp: Math.round((c.purchases / c.carts - rate) * 1000) / 10, excess_abandoned: Math.round(c.carts * rate - c.purchases), carts_per_purchase: c.purchases > 0 ? Math.round((c.carts / c.purchases) * 10) / 10 : null }));
  const eligible = withRate.filter((c) => c.carts >= floor);
  return { account_rate_pct: Math.round(rate * 1000) / 10, ranked: eligible.sort((a, b) => b.excess_abandoned - a.excess_abandoned), small_left_out: withRate.length - eligible.length };
}

/** The tool arguments for the period a skill works on: the dates it was given (written, or carried from the last answer) or its number of days. */
export function periodArgs(slots, dflt = 7) {
  if (slots?.since && /^\d{4}-\d{2}-\d{2}$/.test(String(slots.since))) {
    const until = /^\d{4}-\d{2}-\d{2}$/.test(String(slots.until || "")) && slots.until >= slots.since ? slots.until : null;
    if (until) return { since: slots.since, until };
  }
  return { last_n_days: slots?.last_n_days || dflt };
}

// ── "Where do my ads land?": the pages (URLs) the ads send people to, not the placements they show in ──
const LAND_RE = /\bland(s|ed|ing)?\b|\burls?\b|\b(point|points|pointing|link|links|linking|linked) to\b|\bwhere (does|do) (most of )?(my |the )?(ad |ads )?traffic (go|land|end)\b|\b(collection|product|home) ?pages?\b[^.?!]{0,40}\b(ads?|spend)\b|\b(ads?|spend)\b[^.?!]{0,40}\b(collection|product|home) ?pages?\b|\bwhich (links|pages)\b[^.?!]{0,30}\bads?\b|\blanding ?pages?\b|\bdestination (urls?|pages?)\b|\b(send|sends|sending|drive|drives|driving|take|takes|taking|lead|leads|leading) (people|traffic|visitors|clicks|users|them) to\b|\bwhich (pages?|urls?|links?) (do |does )?(my |the )?ads\b|\bwhere (do|does) (my |the )?(most |top )?(ads?|campaigns?) (go|lead|point|link|send)\b/i;
const PLACEMENT_RE = /\b(placements?|reels|stories|feed|instagram|facebook|whatsapp|audience network|threads|messenger|show up|shown|appear|served)\b/i;
/**
 * A question about the PAGES the ads send traffic to. null for placement questions ("where do my ads show"), website audits and explanations.
 * -> { orderBy: "spend" | "ads" | "purchases" | "roas", last_n_days, since, until }
 */
export function landingFrameFromText(question, today, lastFrame = null) {
  const q = String(question || "");
  // after a landing-pages answer, "which page converts best?", "the top page", "the second best page" are about those pages
  if (lastFrame?.intent === "landing_pages" && /\bpages?\b|\burls?\b/i.test(q) && !/\b(why|should|audit|review|improve|fix|speed|slow|mean|explain)\b/i.test(q)) {
    const dd = datesFromText(q, today);
    const ob = /\b(roas|converts?|converting|conversion|return)\b/i.test(q) ? "roas" : /\b(purchases?|sales|orders)\b/i.test(q) ? "purchases" : lastFrame.slots?.orderBy || "spend";
    return { orderBy: ob, since: dd?.since || lastFrame.slots?.since || null, until: dd?.until || lastFrame.slots?.until || null, last_n_days: dd ? null : periodFromText(q, today) || lastFrame.slots?.last_n_days || null };
  }
  if (!LAND_RE.test(q)) return null;
  if (!/\b(ads?|campaigns?|creatives?|traffic)\b/i.test(q) && !/\blanding ?pages?\b|\burls?\b|\bdestination\b/i.test(q)) return null;
  if (/\b(why|should|mean|means|explain|audit|review|improve|optimi[sz]e|fix|redesign|practices?|tips?|guide|how to|checklist|ideas?|examples? of|conversion rate|bounce|page speed|load(ing)? time|speed)\b/i.test(q)) return null;
  if (PLACEMENT_RE.test(q) && !/\blanding ?pages?\b|\burls?\b|\bdestination\b/i.test(q)) return null;
  const orderBy = /\b(most ads|number of ads|how many ads|most of my ads|majority of (my )?ads|most campaigns)\b/i.test(q) ? "ads" : /\b(roas|return on|best (return|converting)|convert(s|ing)? (best|most))\b/i.test(q) ? "roas" : /\b(purchases?|sales|orders)\b/i.test(q) ? "purchases" : "spend";
  const d = datesFromText(q, today);
  return { orderBy, since: d?.since || null, until: d?.until || null, last_n_days: d ? null : periodFromText(q, today) };
}

// ── "How many ads were live on 8 Dec?" / "How many campaigns are active?": a COUNT of items, never the length of a ranked list ──
/**
 * -> { level, mode: "delivered" | "active_now", since, until, last_n_days } | null.
 * delivered: items that had spend in the period (past tense, a date or a period); active_now: items whose status is ACTIVE at this moment.
 */
export function countFrameFromText(question, today, lastFrame = null) {
  let q = String(question || "");
  // "ads kitne chal rahe hain" = how many ads are running
  if (/\bkitn[ei]\b/i.test(q) && /\b(chal|active|live|running)\b/i.test(q)) q = `how many ${(q.match(/\b(campaigns?|ad ?sets?|ads|creatives?)\b/i) || ["ads"])[0]} are running`;
  if (!/\bhow many\b|\bnumber of\b|\bcount of\b/i.test(q)) return null;
  if (/\b(launch(ed)?|created?|started|paused|turned off|edited|changed|purchases?|orders?|clicks?|impressions?|leads?)\b/i.test(q)) return null;
  const level = /\bad ?sets?\b/i.test(q) ? "adset" : /\bcampaigns?\b/i.test(q) ? "campaign" : /\b(ads|creatives?)\b/i.test(q) ? "ad" : null;
  if (!level) return null;
  if (!/\b(live|active|running|delivering|delivered|ran|spending|spent|had (spend|delivery|impressions)|are there|were there|do i have|have i got|in total|total|on)\b/i.test(q) && !/\bhow many (campaigns|ad ?sets|adsets|ads|creatives)\s*\??\s*$/i.test(q)) return null;
  const d = datesFromText(q, today);
  const words = d ? null : periodFromText(q, today);
  const carry = !d && !words && /\b(this|that|the same) (day|date|week|period)\b/i.test(q) ? lastFrame?.slots : null;
  const past = /\b(were|was|had|ran|did)\b/i.test(q) || !!d || !!words || !!carry || /\byesterday\b/i.test(q);
  return { level, mode: past ? "delivered" : "active_now", since: d?.since || carry?.since || null, until: d?.until || carry?.until || null, last_n_days: d ? null : words || (carry && !carry.since ? carry.last_n_days || null : null) };
}

// ── a question ABOUT the previous answer ("what period did you consider?", "what is the gap?", "I didn't get it") ──
const META_RE = /\bwhy (that|this|the|those) (period|window|date range|dates?|week|timeframe|time frame|days)\b|\bwhy (did you|are you) (use|using|pick|choose|show|take)\b[^.?!]{0,30}\b(period|window|dates?|week|days)\b|\b(what|which)\b[^.?!]{0,30}\b(period|date range|dates?|window|time ?frame|days)\b[^.?!]{0,40}\b(did you|have you|you (used|considered|took|looked|picked|chose)|is this|was this|are you (using|showing)|was (used|considered))\b|\bwhat (is|was) the (period|date range|window|time ?frame)\b|\bhow did you (calculate|count|compute|get|arrive|measure|work (it )?out|come up)\b|\bhow (is|was|are|were) (that|this|these|those|it|they) (calculated|computed|counted|measured)\b|\bwhat('?s| is| was) the (gap|difference|discrepancy|mismatch)\b|\b(isn'?t|doesn'?t|does not|do not|don'?t|not) (even )?(add|sum|match|tally|reconcile)\b|\bsum[^.?!]{0,40}\b(isn'?t|is not|not) (even )?\d+\b|\b(can|could|would) you (please )?(?:(?:explain|clarify|simplify)\s+(?:that|this|it|again|simply|more|further|(?:the|your) (?:gap|difference|answer|result|numbers?|calculation|count|logic|method)|how you|why you|what you)|break (?:it|that|this) down)\b|\bi (didn'?t|did not|don'?t|do not|still don'?t) (get|understand|follow)\b|\bexplain (that|this|it|again|simply|simpler|in (plain|simple))\b|\bwhat do you mean\b|\bwhy (only|just) \d+\b|\bwhich (ads|campaigns|ad sets|data|items) did you (consider|use|include|look at|count)\b|\bwhat did you (consider|use|count|include)\b/i;
/** True when the question is about how the PREVIOUS answer was built, and there is a previous answer to explain. */
export function metaQuestion(question, hasPrevious) {
  const q = String(question || "");
  if (!hasPrevious || q.length > 400) return false;
  if (!META_RE.test(q)) return false;
  // "explain CPM" / "can you explain ROAS" is a concept question, not about the last answer
  if (/\b(explain|clarify|simplify)\b/i.test(q) && metricsAsked(q).length && !/\b(that|this|it|again|answer|gap|difference|result)\b/i.test(q)) return false;
  return true;
}

// ── a plain ranking written as a question, whatever the model made of it ("Which campaign has the best ROAS?", "Which ad set drove the most reach?", "top 5 ad sets by spend") ──
const RANK_END = /\b(best|worst|top|highest|lowest|most|least|biggest|largest|bottom|cheapest|weakest|strongest|smallest)\b/i;
const SINGULAR_LEAD = /\b(which|what)\s+(?:is\s+|was\s+)?(?:the\s+)?(campaign|ad ?set|ad|creative)\b(?!s)[^.?!]*?\b(has|had|have|drove|got|gets|spent|made|generated|returned|is|was)\b/i;
const PLURAL_RANK = /\b(top|best|worst|highest|lowest|biggest|largest|most|least|bottom|cheapest|weakest|strongest)\b[^.?!]{0,30}\b(campaigns|ad ?sets|adsets|ads|creatives)\b|\b(which|what)\s+(campaigns|ad ?sets|adsets|ads|creatives)\b[^.?!]*?\b(have|had|spent|drove|got|made|generated|returned|has)\b|\b(campaigns|ad ?sets|adsets|ads|creatives)\b[^.?!]{0,30}\bby (spend|roas|cpm|ctr|purchases|reach|frequency|impressions|revenue|cost per purchase)\b/i;
/**
 * A plain ranking of campaigns / ad sets / ads over the whole account, read from the question's words (level, metric, which end, how many, period).
 * null when it names a scope (a ranking inside a campaign), a cut, a trend, a reason, a decision or the account itself. The model's own slots never override this.
 */
/** "Which ad sets wasted money?", "what is burning my budget?": spend that bought little. Judged by cost per purchase (the worst first) against the account's own. */
const WASTE_Q = /\b(wast(?:ed|e|es|ing)|burn(?:ed|ing|s|t)?|bleed(?:ing|s)?|losing money|lost money|inefficient|overspen(?:d|ding|t)|not converting|no purchases|dead spend|money (?:down the drain|drain))\b/i;
// "video, static or carousel?", "which creative format works best": a question about FORMATS, not a ranking of ads (the format breakdown tool answers it)
export const FORMAT_Q = /\b(video|static|carousel|catalog|image)s?\b[^.?!]*\b(or|vs\.?|versus)\b[^.?!]*\b(video|static|carousel|catalog|image)s?\b|\b(creative|ad) (format|type)s?\b|\bformats?\b[^.?!]*\b(work|perform|best|win)/i;
// "how much of my revenue is retargeting vs prospecting", "cold vs warm", "new vs existing customers": a SPLIT of the account by audience type, never a ranking of campaigns
export const SPLIT_Q = /\b(list|show|which|what|give|name|share)\b[^.?!]*\b(retargeting|re-?targeting|remarketing|prospecting)\b[^.?!]*\b(campaigns?|ad ?sets?|audiences?)\b|\b(retargeting|re-?targeting|prospecting|remarketing|cold|warm|new customers?|existing customers?)\b[^.?!]*\b(vs\.?|versus|or|and|compared|against|split)\b[^.?!]*\b(retargeting|re-?targeting|prospecting|remarketing|cold|warm|new|existing)\b|\b(retargeting|prospecting|remarketing)\b[^.?!]*\b(revenue|spend|share|split|how much|percent(age)?|%)\b|\b(revenue|spend|share|split|how much|percent(age)?)\b[^.?!]*\b(retargeting|prospecting|remarketing)\b/i;
export function plainRankingFrame(question, today, lastFrame = null) {
  const q = String(question || "");
  if (FORMAT_Q.test(q) || SPLIT_Q.test(q)) return null;
  if (WASTE_Q.test(q) && !DECIDE_Q.test(q) && !dimensionsNamed(q).length && !/\b(why|explain|mean|means|how (do|can) i)\b/i.test(q)) {
    const lvl = /\bad ?sets?\b|\badsets?\b/i.test(q) ? "adset" : /\bcampaigns?\b/i.test(q) ? "campaign" : /\b(ads?|creatives?)\b/i.test(q) ? "ad" : "adset";
    const dates = datesFromText(q, today);
    return { level: lvl, metric: "cost_per_purchase", order: "top", top_n: 5, ...(dates ? { since: dates.since, until: dates.until, last_n_days: null } : { last_n_days: periodFromText(q, today) }), breakdown: "none", waste: true };
  }
  if (rankFrameFromText(q) || DECIDE_Q.test(q) || (ACCOUNT_WORDS.test(q) && !/\b(which|what)\s+(\w+\s+){0,2}(campaigns|ad ?sets|adsets|ads)\b/i.test(q)) || CART_LEAK_RE.test(q)) return null;
  if (/\b(why|should|compare|vs|versus|trend|over time|week by week|landing|urls?|links?|pages?|audit|review|explain|mean|means)\b|\bby (device|age|gender|placement|region|country|hour|day|week|month)\b|\b(iphone|android|ipad|desktop|mobile)\b/i.test(q)) return null;
  const singular = SINGULAR_LEAD.test(q);
  const onesOfLast = /\b(which|what)\s+(ones|of them)\b[^.?!]*\b(have|had|has)\b/i.test(q) && lastFrame?.slots?.level;
  if (!singular && !PLURAL_RANK.test(q) && !onesOfLast) return null;
  if (!RANK_END.test(q) && !/\bby (spend|roas|cpm|ctr|purchases|reach|frequency|impressions|revenue|cost per purchase)\b/i.test(q)) return null;
  const level = /\bad ?sets?\b|\badsets?\b/i.test(q) ? "adset" : /\bcampaigns?\b/i.test(q) ? "campaign" : /\b(ads?|creatives?)\b/i.test(q) ? "ad" : onesOfLast || null;
  if (!level) return null;
  let metric = metricsAsked(q).find((k) => LOOKUP_METRICS.includes(k));
  if (!metric && /\b(spent|spend|spending)\b/i.test(q)) metric = "spend";
  // "which campaign has the best one that week?": the metric of the last question
  if (!metric && lastFrame?.slots?.metric && /\b(one|that|it|same)\b/i.test(q)) metric = canonicalMetric(lastFrame.slots.metric);
  if (!metric && /\b(best|worst)\b/i.test(q) && !/\b(for me|recommend|suggest|advice)\b/i.test(q)) metric = "roas";
  if (!metric) return null;
  const dir = metricById(metric)?.dir ?? 1;
  const worstWord = /\b(lowest|least|smallest|fewest|cheapest|bottom)\b/i.test(q) ? true : /\b(highest|most|biggest|largest|top)\b/i.test(q) ? false : /\bbest\b/i.test(q) ? dir === -1 : /\b(worst|weakest)\b/i.test(q) ? dir !== -1 : false;
  const nWord = q.match(/\b(?:top|best|worst|bottom|lowest|highest)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  const top_n = nWord ? (NUM_WORDS[nWord[1].toLowerCase()] || Number(nWord[1])) : singular ? 1 : 5;
  const dates = datesFromText(q, today);
  return { level, metric, order: worstWord ? "bottom" : "top", top_n, ...(dates ? { since: dates.since, until: dates.until, last_n_days: null } : { last_n_days: periodFromText(q, today) }), breakdown: "none" };
}

// ── a period named by a shift from the last one ("the day before", "the 7 days before that", "the previous week") ──
const addDaysIso = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const spanDays = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000) + 1;
/** The window a question shifts to ("the day before", "the 7 days before that", "the previous week"), from the last answer's slots. -> { since, until } | null */
export function shiftedPeriod(question, lastSlots, today) {
  const q = String(question || "");
  const m = q.match(/\b(?:the )?(?:(\d+|a|one|two|three) (day|week|month)s?|(day|week|month)) before( that| it| then)?\b|\b(?:the )?previous (period|day|week|month)\b|\bthe (day|week|month) prior\b/i);
  if (!m || !lastSlots) return null;
  const lastUntil = lastSlots.until || addDaysIso(today, -1);
  const lastSince = lastSlots.since || addDaysIso(today, -((lastSlots.last_n_days || 7)));
  const len = spanDays(lastSince, lastUntil);
  const unit = (m[2] || m[3] || m[5] || m[6] || "").toLowerCase();
  const num = m[1] ? ({ a: 1, one: 1, two: 2, three: 3 }[String(m[1]).toLowerCase()] || Number(m[1])) : 1;
  const unitDays = { day: 1, week: 7, month: 30 }[unit];
  const shift = m[4] === "period" || !unitDays ? len : num * unitDays;
  const width = m[1] && unitDays ? num * unitDays : len;
  return { since: addDaysIso(lastSince, -shift), until: addDaysIso(addDaysIso(lastSince, -shift), width - 1) };
}

// ── a follow-up that is the PREVIOUS question with one thing changed ("and for ads?", "same for last month", "what about by ROAS?", "and campaigns?") ──
const ELLIPTICAL_LEAD = /^\s*(and|also|what about|how about|same|now|then|for|by|instead|just|only|but)\b/i;
/** A short message that is not a question of its own: it only names what changes. */
export function isElliptical(question) {
  const q = String(question || "").trim();
  const words = q.split(/\s+/).filter(Boolean).length;
  if (!q || words > 10) return false;
  if (/^\s*(which|what)\s+(campaigns?|ad ?sets?|adsets?|ads|creatives?)\s*\??\s*$/i.test(q)) return true; // "which campaigns?" after a ranking
  if (/^\s*(which|who|when|why|how many|how much|should|show me|list|give me|tell me)\b/i.test(q)) return false;
  // a message that is only a period ("last 14 days?", "last 30?", "the whole week?") or only a metric ("CTR?", "frequency?") names what changes
  if (/^\s*(?:the )?(?:whole |entire )?(?:last|past)?\s*(?:\d+\s*(?:days?|weeks?|months?)?|week|month|day)\s*\??\s*$/i.test(q) || /^\s*(?:this (?:week|month)|yesterday|today|last (?:week|month)|the (?:last|past) (?:week|month))\s*\??\s*$/i.test(q) || (words <= 3 && metricsAsked(q).length && !/\b(what|why|how|which|should)\b/i.test(q))) return true;
  return ELLIPTICAL_LEAD.test(q) || (continuesLast(q) && words <= 6);
}
const FRAME_PATCHABLE = new Set(["performance_lookup", "account_metrics", "count_items", "metric_trend", "breakdown_analysis", "landing_pages", "why_changed", "ranked_scope", "account_health", "entity_metrics"]);
/**
 * Applies the change a short follow-up names (period, metric, level, which end, how many, delivered / active now) to the last answer's frame.
 * -> { intent, slots, changed: [what] } | null when the message names nothing to change, or the last answer cannot be re-asked this way.
 */
export function patchFrame(question, lastFrame, today) {
  const q = String(question || "");
  // "how does that compare to the previous 7 days?": the same numbers again (they already carry the period before)
  if (lastFrame?.slots && ["account_metrics", "entity_metrics"].includes(lastFrame.intent) && /\b(compare[sd]?|vs\.?|versus|against|relative to)\b[^.?!]*\b(previous|prior|preceding|earlier|before|last)\b[^.?!]*\b(period|week|days?|month)\b/i.test(q) && !/\baccount\b/i.test(q)) return { intent: lastFrame.intent, slots: { ...lastFrame.slots }, changed: ["compare"] };
  if (!lastFrame?.slots || !FRAME_PATCHABLE.has(lastFrame.intent) || !isElliptical(q) || ACCOUNT_WORDS.test(q) || /\baccount\b/i.test(q) || /^\s*(whats|what's|my)\b|\bmy (ctr|cpm|roas|cpa|spend|frequency|reach)\b/i.test(q) || refersBack(q)) return null;
  const slots = { ...lastFrame.slots };
  const changed = [];
  const dates = datesFromText(q, today);
  const shifted = dates ? null : shiftedPeriod(q, lastFrame.slots, today);
  const bareDays = dates || shifted ? null : (q.match(/^\s*(?:the )?(?:whole |entire )?(?:last |past )?(\d+)\??\s*$/i) ? Number(q.match(/(\d+)/)[1]) : /\b(?:whole|entire) week\b/i.test(q) ? 7 : /\b(?:whole|entire) month\b/i.test(q) ? 30 : null);
  const days = dates || shifted ? null : bareDays || periodFromText(q, today);
  if (dates) { slots.since = dates.since; slots.until = dates.until; delete slots.last_n_days; changed.push("period"); }
  else if (shifted) { slots.since = shifted.since; slots.until = shifted.until; delete slots.last_n_days; changed.push("period"); }
  else if (days) { slots.last_n_days = days; delete slots.since; delete slots.until; changed.push("period"); }
  const metric = metricsAsked(q).find((k) => LOOKUP_METRICS.includes(k) || STAT_SPEC[k]);
  if (metric) { slots.metric = metric; changed.push("metric"); }
  const level = levelsNamed(q)[0];
  if (level) { slots.level = level; changed.push("level"); }
  const dir = metricById(slots.metric)?.dir ?? 1;
  const order = /\b(lowest|least|smallest|fewest|cheapest|bottom)\b/i.test(q) ? "bottom" : /\b(highest|most|biggest|largest|top)\b/i.test(q) ? "top" : /\bbest\b/i.test(q) ? (dir === -1 ? "bottom" : "top") : /\bworst\b/i.test(q) ? (dir === -1 ? "top" : "bottom") : null;
  if (order) { slots.order = order; changed.push("order"); }
  const n = q.match(/\btop (\d+)\b|\b(\d+) (?:campaigns|ad ?sets|ads)\b/i);
  if (n) { slots.top_n = Number(n[1] || n[2]); changed.push("how many"); }
  if (lastFrame.intent === "count_items") {
    if (/\b(right now|currently|active now|are active|are running|running now)\b/i.test(q)) { slots.mode = "active_now"; changed.push("mode"); }
    else if (/\b(yesterday|were live|ran|delivered)\b/i.test(q)) { slots.mode = "delivered"; changed.push("mode"); }
  }
  if (lastFrame.intent === "metric_trend" && !level) {
    const keep = changed.filter((c) => c === "metric" || c === "period");
    if (!keep.length) return null;
    return { intent: "metric_trend", slots: { metric: canonicalMetric(slots.metric), ...(lastFrame.slots.entity ? { entity: lastFrame.slots.entity } : {}), ...(lastFrame.slots.bucket ? { bucket: lastFrame.slots.bucket } : {}), ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }) }, changed: keep };
  }
  // "and the best?", "and the worst?", "what about CTR?" inside the same scope: the same ranking inside the same item, one thing changed
  if (lastFrame.intent === "ranked_scope" && lastFrame.slots.scope && lastFrame.slots.rank) {
    const r0 = lastFrame.slots.rank;
    const metric2 = slots.metric ? canonicalMetric(slots.metric) : r0.metric;
    const def2 = metricById(metric2);
    const worst2 = /\b(worst|lowest|least|bottom|weakest|smallest)\b/i.test(q); const best2 = /\b(best|highest|most|top|biggest|largest|strongest)\b/i.test(q);
    let order2 = r0.order;
    if (worst2 || best2) { const lit = /\b(highest|most|biggest|largest)\b/i.test(q) ? 1 : /\b(lowest|least|smallest|fewest|cheapest)\b/i.test(q) ? -1 : 0; const d = lit || (def2.dir === 0 ? (worst2 ? -1 : 1) : (worst2 ? -def2.dir : def2.dir)); order2 = d === 1 ? "desc" : "asc"; }
    const keepR = changed.filter((c) => c === "metric" || c === "order" || c === "period" || c === "how many");
    if (!keepR.length || level) return null;
    return { intent: "ranked_scope", slots: { scope: lastFrame.slots.scope, rank: { ...r0, metric: metric2, order: order2, ...(slots.top_n ? { top_n: slots.top_n } : {}) }, ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || lastFrame.slots.last_n_days || null }) }, changed: keepR };
  }
  // after an account review, "and the last 7 days?" is the account's headline numbers for that period
  if (lastFrame.intent === "account_health" && !level) {
    const keepA = changed.filter((c) => c === "period" || c === "metric");
    if (!keepA.length) return null;
    return { intent: "account_metrics", slots: { metrics: slots.metric ? [canonicalMetric(slots.metric)] : ["roas", "spend"], ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }) }, changed: keepA };
  }
  if (lastFrame.intent === "landing_pages" || lastFrame.intent === "why_changed") {
    const keep = changed.filter((c) => c === "period" || (lastFrame.intent === "why_changed" && c === "metric"));
    if (!keep.length || level) return null;
    return { intent: lastFrame.intent, slots: { ...lastFrame.slots, ...(slots.metric && lastFrame.intent === "why_changed" ? { metric: canonicalMetric(slots.metric) } : {}), ...(slots.since ? { since: slots.since, until: slots.until, last_n_days: null } : { last_n_days: slots.last_n_days || null, since: null, until: null }) }, changed: keep };
  }
  if (lastFrame.intent === "breakdown_analysis") {
    const dims = dimensionsNamed(q);
    if (dims.length) { slots.dimensions = dims.slice(0, 2); changed.push("breakdown"); }
    const keep = changed.filter((c) => c === "metric" || c === "period" || c === "breakdown");
    if (!keep.length) return null;
    return { intent: "breakdown_analysis", slots: { metric: slots.metric ? canonicalMetric(slots.metric) : lastFrame.slots.metric, dimensions: slots.dimensions || lastFrame.slots.dimensions || (lastFrame.slots.dimension ? [lastFrame.slots.dimension] : ["device"]), ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }) }, changed: keep };
  }
  if (!changed.length) return null;
  // "and for ads?" after a plain number is a ranking of ads by that number's metric
  if (lastFrame.intent === "account_metrics" && level) return { intent: "performance_lookup", slots: { level, metric: slots.metric, order: slots.order || "top", top_n: slots.top_n || 5, ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }), breakdown: "none" }, changed };
  if (lastFrame.intent === "account_metrics") return { intent: "account_metrics", slots: { metrics: slots.metric ? [canonicalMetric(slots.metric)] : [], ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }) }, changed };
  if (lastFrame.intent === "count_items") return { intent: "count_items", slots: { level: slots.level || "ad", mode: slots.mode || "delivered", ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }) }, changed };
  return { intent: "performance_lookup", slots: { ...(lastFrame.slots.waste ? { waste: true } : {}), level: slots.level || "campaign", metric: slots.metric || "spend", order: slots.order || "top", top_n: slots.top_n || 5, ...(slots.since ? { since: slots.since, until: slots.until } : { last_n_days: slots.last_n_days || null }), breakdown: "none" }, changed };
}

// ── short phrases that are only a metric and a period ("CTR?", "Spend yesterday?", "ROAS for 1-7 Dec", "cpa yesterday") ──
const FILLER = /\b(yesterday|today|so|far|last|past|this|week|weeks|month|months|day|days|the|my|our|for|of|and|also|in|on|what'?s|whats|what|is|was|were|show|me|give|tell|please|total|overall|account|blended|from|to|until|till|through|between|dates?|nov|dec|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|rn|now|right|currently|just|then|a|an|how|much|did|do|i|we|get|got|spend|spent)\b/g;
/** True when the message is nothing but metric words, period words and filler. */
export function isMetricPhrase(question) {
  let t = String(question || "").toLowerCase();
  if (!metricsAsked(t).length) return false;
  for (const [, re] of ASK_PATTERNS) t = t.replace(new RegExp(re.source, "gi"), " ");
  t = t.replace(/\b(pichle|pichhle|pichla|din|hafte|hafta|mahine|mahina|kal|aaj|ka|ki|ke|is|ye|yeh|kya|tha|hai|hain|kitna|kitne|batao|bataiye|aur|mera|meri|mere)\b/g, " ").replace(/\d+(st|nd|rd|th)?/g, " ").replace(FILLER, " ").replace(/[^a-z]+/g, " ").trim();
  return t.split(" ").filter(Boolean).length === 0;
}

// ── actions ("pause the third one", "raise the budget of X by 15%", "turn it back on") read from the words ──
/** -> { action: pause | resume | raise_budget | cut_budget, name, level, pct } | null */
export function actionFromText(question) {
  const q = String(question || "");
  const m = q.match(/^\s*(?:please\s+|can you\s+|could you\s+)?(pause|stop|turn off|switch off|resume|turn on|turn back on|switch on|increase|raise|cut|reduce|decrease|lower)\b\s*(.*)$/i);
  if (!m) return null;
  const verb = m[1].toLowerCase(); const rest = m[2];
  const budget = /\bbudget\b/i.test(rest);
  // "raise the budget of the X campaign by 15%": the name is what follows "budget of", never the words before it
  const named = mentionsFromText(rest.replace(/^\s*(?:the\s+)?(?:daily\s+|lifetime\s+)?budget\s+(?:of|for|on)\s+/i, "").replace(/\s+by\s+\d.*$/i, ""))[0] || null;
  if (!named && !/\b(campaign|ad ?set|ad|it|one|them|this|that|first|second|third|fourth|fifth|worst|best|worse|better)\b/i.test(rest)) return null;
  if (/^(increase|raise|cut|reduce|decrease|lower)$/.test(verb) && !budget) return null;
  const action = /^(pause|stop|turn off|switch off)$/.test(verb) ? "pause" : /^(resume|turn on|turn back on|switch on)$/.test(verb) ? "resume" : /^(increase|raise)$/.test(verb) ? "raise_budget" : "cut_budget";
  const pct = Number((q.match(/(\d+(?:\.\d+)?)\s*%/) || [])[1]) || null;
  return { action, name: named?.text || "", level: named?.level || null, pct };
}

// ── "why did my CPA go up?" ──
export function whyFrameFromText(question, today) {
  const q = String(question || "");
  if (!/\bwhy\b/i.test(q) || !/\b(up|down|drop|dropped|fall|fell|falling|rise|rose|rising|increase|increased|decrease|decreased|change|changed|worse|better|spike|spiked|jump|jumped|dip|dipped|higher|lower|high|low|bad|off)\b/i.test(q)) return null;
  if (DECIDE_Q.test(q)) return null;
  const metric = metricsAsked(q).find((k) => WHY_METRICS.includes(k) || k === "cost_per_purchase");
  if (!metric) return null;
  const dates = datesFromText(q, today);
  return { metric, since: dates?.since || null, until: dates?.until || null, last_n_days: dates ? null : periodFromText(q, today) };
}

// ── "ROAS by device", "which placement has the best ROAS?" ──
const DIM_WORDS = [["placement", /\bplac?e?me?nts?\b/i], ["device", /\b(?:devices?|divice)\b/i], ["age", /\bage( group| bracket)?s?\b/i], ["gender", /\bgender\b/i], ["region", /\bregions?\b|\bstates?\b/i], ["country", /\bcountry|countries\b/i]];
export const dimensionsNamed = (q) => DIM_WORDS.filter(([, re]) => re.test(q)).map(([d]) => d);
export function breakdownFrameFromText(question, today) {
  const q = String(question || "");
  const dims = dimensionsNamed(q);
  if (!dims.length) return null;
  if (!/\bby (device|placement|age|gender|region|country)s?|\b(which|what|best|worst|highest|lowest)\b[^.?!]*\b(placements?|devices?|ages?|age groups?|genders?|regions?|countr(?:y|ies))\b|\b(placements?|devices?|ages?|genders?|regions?|countr(?:y|ies))\b[^.?!]*\b(best|worst|highest|lowest|performs?|performing|waste\w*|burn\w*)\b/i.test(q)) return null;
  if (/\b(campaigns?|ad ?sets?|ads|creatives?)\b|\b(trend|week by week|over time|why|should)\b/i.test(q)) return null;
  const metric = metricsAsked(q).find((k) => BREAKDOWN_METRICS.includes(k)) || (WASTE_Q.test(q) ? "cost_per_purchase" : /\b(best|worst|highest|lowest|which)\b/i.test(q) ? "roas" : null);
  if (!metric) return null;
  const dates = datesFromText(q, today);
  return { metric, dimensions: dims.slice(0, 2), since: dates?.since || null, until: dates?.until || null, last_n_days: dates ? null : periodFromText(q, today) };
}

// ── "How has my ROAS trended over the last 30 days?", "Show CTR day by day for the X campaign" ──
export function trendFrameFromText(question, today) {
  const q = String(question || "");
  if (!/\b(trend(ed|ing|s)?|day by day|week by week|over time|daily|weekly|history|has .*\b(changed|moved|evolved|gone))\b/i.test(q)) return null;
  if (/\b(why|should|compare|vs|versus)\b|\b(iphone|android|ipad|desktop|mobile)\b|\bby (device|placement|age|gender|region|country)\b/i.test(q)) return null;
  const metric = metricsAsked(q).find((k) => TREND_METRICS.includes(k) || k === "frequency" || k === "reach" || k === "impressions");
  if (!metric) return null;
  const dates = datesFromText(q, today);
  const days = dates ? null : periodFromText(q, today);
  return { metric, since: dates?.since || null, until: dates?.until || null, last_n_days: days, bucket: /\b(day by day|daily)\b/i.test(q) ? "day" : /\b(week by week|weekly)\b/i.test(q) ? "week" : null };
}

// ── "what was the ROAS again?", "what did I ask first?", "what did you tell me about the LAL campaign earlier?" ──
/** -> { kind: "metric" | "first" | "about" | "all", metric, about } | null (needs a conversation to look back on) */
export function recallFrameFromText(question, memory) {
  const q = String(question || "");
  if (!memory?.recall?.length) return null;
  if (/\bwhat did (i|we) (ask|say|discuss|talk about|look at)\b[^.?!]*\b(first|earlier|before|at the start|so far)\b|\bwhat (have|did) we (discussed|covered|talked about|looked at)\b|\bwhat did i ask\b|\bwhat have i asked\b/i.test(q)) return { kind: /\bfirst|start\b/i.test(q) ? "first" : "all" };
  const about = q.match(/\bwhat did you (?:tell|say|show) me about (?:the )?(.{3,60}?)(?:\s+(?:earlier|before|previously|again|so far))?\s*\??$/i);
  if (about) return { kind: "about", about: about[1].trim() };
  if (/\b(again|earlier|before|previously)\b/i.test(q) && /\bwhat (was|were|is|are)\b/i.test(q)) { const m = metricsAsked(q)[0]; if (m) return { kind: "metric", metric: m }; }
  if (/\bremind me\b/i.test(q)) return { kind: "all" };
  return null;
}

// ── context: does this question CONTINUE the last topic or SWITCH to another? Earlier context is carried only into a continuation. ──
const LEVEL_WORDS = [["campaign", /\bcampaigns?\b/i], ["adset", /\bad ?sets?\b/i], ["ad", /\b(ads|creatives?)\b|\b(the|an?|which|each|every) ad\b/i]];
const levelsNamed = (q) => LEVEL_WORDS.filter(([, re]) => re.test(q)).map(([l]) => l);
/** True when the wording continues the last question ("and", "what about", "same", "that", "it", "compare"...). */
export const continuesLast = (q) => CONTINUES.test(String(q || ""));
/**
 * How this question relates to the previous answer. -> { mode: "continue" | "switch" | "fresh", carry, shape, switched: [why], reason }
 *  continue: it points at the last answer's items or continues its question, and names no different scope: everything is carried (items, level, metric, period, cut).
 *  switch:   it names a different scope than the last answer (the whole account, another level, a named item that was not in it): items, level and cuts are NOT carried;
 *            `shape` is true when it is still a continuation of the question's shape ("and for the whole account?"), so the metric and period are.
 *  fresh:    it stands on its own: nothing is carried.
 */
export function contextShift(message, { lastFrame = null, lastEntities = null } = {}) {
  const q = String(message || "");
  const had = !!(lastFrame?.slots || lastEntities?.items?.length);
  if (!had) return { mode: "fresh", carry: false, shape: false, switched: [], reason: "nothing earlier to carry" };
  const strong = strongRefersBack(q);
  const switched = [];
  if (ACCOUNT_WORDS.test(q) && !strong) switched.push("the whole account");
  const lastLevel = lastEntities?.level || lastFrame?.slots?.level || null;
  const named = levelsNamed(q);
  if (lastLevel && named.length && !named.includes(lastLevel) && !strong) switched.push(`${{ campaign: "campaigns", adset: "ad sets", ad: "ads" }[named[0]]} instead of ${{ campaign: "campaigns", adset: "ad sets", ad: "ads" }[lastLevel]}`);
  const mentions = mentionsFromText(q);
  if (mentions.length && lastEntities?.items?.length && mentions.some((m) => !lastEntities.items.some((i) => nameHas(i.name, m.text)))) switched.push("a different named item");
  const cont = continuesLast(q); const pointer = refersBack(q);
  if (switched.length) return { mode: "switch", carry: false, shape: cont, switched, reason: `names ${switched.join(" and ")}` };
  if (pointer || cont) return { mode: "continue", carry: true, shape: true, switched: [], reason: pointer ? "points at the last answer" : "continues the last question" };
  return { mode: "fresh", carry: false, shape: false, switched: [], reason: "stands on its own" };
}
/** The last frame without its scope (level, cut, name filter): what a scope switch may still carry (metric and period). */
export function shapeOnly(frame) {
  if (!frame?.slots) return null;
  const { metric, last_n_days, since, until } = frame.slots;
  const slots = Object.fromEntries(Object.entries({ metric, last_n_days, since, until }).filter(([, v]) => v));
  return Object.keys(slots).length ? { intent: frame.intent, slots } : null;
}

// ── what metric is being asked about ─────────────────────────────────────────────────────────
const ASK = ASK_PATTERNS;
export const DELIVERY_FAMILY = DELIVERY_METRICS;

/** The metrics a question names, in the order it names them. */
export function metricsAsked(question) {
  const q = String(question || "");
  return ASK.map(([k, re]) => [k, q.search(re)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([k]) => k);
}

// ── a plain ranking ("top 5 ad sets by spend") is a lookup, whatever the model called it ──
const RANKING_Q = /\b(top|best|worst|highest|lowest|biggest|largest|most|least)\s+(\d+\s+|five\s+|three\s+|ten\s+)?(\w+\s+){0,2}(campaigns?|ad ?sets?|ads)\b|\b(campaigns?|ad ?sets?|ads)\b[^.?!]{0,30}\b(ranked|sorted|ordered)?\s*by\s+(spend|roas|purchases|ctr|cpm|reach|frequency|impressions|revenue|cost per purchase)\b/i;
const NOT_PLAIN_RANKING = /\bin the name\b|\bnamed\b|\bcontaining\b|\bweek by week\b|\bday by day\b|\bover time\b|\btrend\b|\bcompare|\bvs\b|\bversus\b|\b(by|per|across|each)\s+(age|gender|device|placement|region|country|hour|day|week|month)\b/i;
/** The slots of a ranking question, read from its words: level, metric, how many, which end, the period. */
export function lookupFromText(question, base = {}) {
  const q = String(question || "");
  const level = /\bad ?sets?\b/i.test(q) ? "adset" : /\bads\b|\bad\b/i.test(q) ? "ad" : "campaign";
  const asked = metricsAsked(q).filter((k) => LOOKUP_METRICS.includes(k));
  const n = q.match(/\b(top|best|worst|highest|lowest|biggest|largest)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  const days = q.match(/\b(?:last|past)\s+(\d+)\s+days?\b/i);
  return { ...base, level, metric: asked[0] || base.metric || "spend", order: /\b(worst|lowest|least|bottom)\b/i.test(q) ? "bottom" : "top", top_n: n ? (NUM_WORDS[n[2].toLowerCase()] || Number(n[2])) : base.top_n, last_n_days: days ? Number(days[1]) : base.last_n_days };
}

/** A safety net on top of the model's classification: a question only about delivery or frequency is a delivery question; a plain ranking is a lookup. */
const LIFECYCLE_Q = /\bwhat (?:has )?changed\b|\bwhat (was|were|got|has been|have been)\s+(launched|created|changed|edited|paused|turned off|switched off|added|updated)\b|\bwhat (changes|edits|launches)\b|\b(which|what|show|list|any)\b[^.?!]*\b(launched|created)\b|\bnew (ad ?sets|campaigns|ads)\b|\bwho (made|changed|edited|created|launched|paused|turned)\b|\bwhen (was|were|did)\b[^.?!]*\b(launch\w*|creat\w*|paus\w*|start\w*|chang\w*|edit\w*)\b/i;
export function routeOverride(question, intent) {
  if (CART_LEAK_RE.test(String(question || "")) && ["explore", "performance_lookup", "breakdown_analysis", "segment_trend", "account_health"].includes(intent)) return "funnel_diagnosis";
  if (intent === "explore" && RANKING_Q.test(question) && !NOT_PLAIN_RANKING.test(question)) return "performance_lookup";
  // "what was launched / changed this week?", "who edited X?", "when was Y paused?": the launch and edit history, not a ranking of numbers
  if (["explore", "performance_lookup", "account_health"].includes(intent) && !metricsAsked(question).length && LIFECYCLE_Q.test(question) && !/\b(best|worst|performing|performance|top|highest|lowest|better|worse)\b/i.test(question)) return "lifecycle";
  const asked = metricsAsked(question);
  if (!asked.length || !asked.every((k) => DELIVERY_FAMILY.has(k))) return intent;
  if (!["why_changed", "account_health", "explore", "segment_trend"].includes(intent)) return intent;
  return /\b(chang|increase|decrease|drop|rose|rise|risen|went|up|down|after|since|before|vs|versus|compared|trend|gone|gotten|getting|too often|high|higher|lower)\b/i.test(question) ? "delivery_check" : intent;
}

export { STAT_SPEC };
/** The metric family a card label stands for ("Cost per purchase" -> cost_per_purchase), or null when it is not a plain metric. */
export function familyOfLabel(label) {
  const l = String(label || "").toLowerCase();
  for (const [k, s] of Object.entries(STAT_SPEC)) if (l === s.label.toLowerCase() || l.startsWith(`${s.label.toLowerCase()} `)) return k;
  return null;
}

// ── the contract: does the headline answer what was asked? ───────────────────────────────────
const span = (since, until) => Math.round((new Date(`${until}T00:00:00Z`) - new Date(`${since}T00:00:00Z`)) / 86400000) + 1;
/** -> [{ type, text }]: problems between the question (metric, period) and what the headline card and the data actually cover. */
export function contractIssues({ question, intent, slots = {}, stat, results = [], ledger = null }) {
  const issues = [];
  // A question about when or who needs the launch or edit history: if none was read the card must not claim to answer it.
  if (ledger && EVENT_Q.test(question) && !EVENT_EXEMPT.has(intent) && !ledger.some((l) => l.tool === "get_changes" || l.tool === "list_entities")) issues.push({ type: "source", text: "The question asks when or by whom something happened, but no launch or change history was read." });
  const asked = metricsAsked(question);
  const slotFamily = { cpa: "cost_per_purchase", cost_per_purchase: "cost_per_purchase", cvr: "cvr" }[slots.metric] || slots.metric;
  // A ranking must be by the metric the question names (the slot default for other intents is not a claim about the question).
  if (intent === "performance_lookup" && asked.length && slotFamily && !asked.includes(slotFamily)) issues.push({ type: "metric", text: `The ranking is by ${STAT_SPEC[slotFamily]?.label || slotFamily} but the question is about ${asked.map((k) => STAT_SPEC[k]?.label || k).join(" / ")}.` });
  if (slotFamily && !asked.includes(slotFamily) && STAT_SPEC[slotFamily]) asked.push(slotFamily);
  if (asked.length && stat) {
    const shown = familyOfLabel(stat.label);
    if (shown && !asked.includes(shown)) issues.push({ type: "metric", text: `The question is about ${asked.map((k) => STAT_SPEC[k]?.label || k).join(" / ")} but the headline number is ${stat.label}.` });
  }
  const periodOf = (r) => r.data?.period_a || r.data?.period;
  const main = results.filter((r) => ["compare_periods", "get_performance", "get_breakdown", "get_funnel"].includes(r.name) && !r.args?.daily).map(periodOf).find((p) => p?.since && p?.until);
  if (main && slots.since && main.since !== slots.since) issues.push({ type: "period", text: `The question names ${slots.since} but the data covers ${main.since} to ${main.until}.` });
  else if (main && !slots.since && slots.last_n_days && span(main.since, main.until) !== slots.last_n_days) issues.push({ type: "period", text: `The question asks for ${slots.last_n_days} days but the data covers ${span(main.since, main.until)}.` });
  return issues;
}

// ── coverage ledger ──────────────────────────────────────────────────────────────────────────
const win = (p) => (p?.since && p?.until ? `${p.since} to ${p.until}` : null);
/** One line per data step: what window it covered and how much of it is in the evidence. */
export function coverageOf(label, name, args, data) {
  const e = { label, tool: name };
  if (name === "get_changes" && data?.coverage) { const c = data.coverage; return { ...e, window: `${c.since} to ${c.until}`, since: c.since, until: c.until, total: c.edits_by_people, listed: c.listed, cut: !!c.cut }; }
  if (name === "list_entities") return { ...e, window: data?.created_window ? `${data.created_window.since} to ${data.created_window.until}` : null, total: data?.total_matching, listed: data?.items?.length };
  if (name === "compare_periods") return { ...e, window: `${win(data?.period_a)} vs ${win(data?.period_b)}`, since: data?.period_a?.since, until: data?.period_a?.until, total: data?.entities_seen, listed: data?.biggest_movers?.length };
  if (name === "get_performance") return { ...e, window: win(data?.period), since: data?.period?.since, until: data?.period?.until, total: data?.rows_in_data, listed: data?.rows?.length };
  const p = data?.period || data?.period_a;
  return { ...e, window: win(p), since: p?.since, until: p?.until };
}

const NOT_SURE = /\b(cannot|can['’]?t|could not|couldn['’]?t|unable|not able|do not know|don['’]?t know|not possible to)\b/i;
const ABSENCE = /\b(no|not any|none|nothing|never|neither)\b[^.\n]{0,80}\b(chang(e|es|ed)|edit(s|ed)?|budget|bid|pause[ds]?|launch(ed)?|update[ds]?|events?|activity|structural)\b|\b(only|just) (records|shows|lists|contains|has|covers)\b|\b(did not|didn['’]t|does not|doesn['’]t|has not|hasn['’]t|was not|wasn['’]t|were not|weren['’]t) (happen|occur|appear|show|report|record|exist|see|find)\b|\b(not|nothing|no) (reported|recorded|logged|found|visible)\b/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function datesIn(sentence, year) {
  const out = [];
  for (const m of sentence.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of sentence.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi)) out.push(`${year}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`);
  return out;
}

/**
 * Sentences that claim something did NOT happen (no change, nothing recorded, "only records X") when the coverage cannot support it:
 * the edit list was cut, no change history was read, or the date mentioned lies outside the window that was read.
 */
export function claimIssues(answer, ledger = []) {
  const changes = ledger.filter((l) => l.tool === "get_changes");
  const year = (changes[0]?.until || new Date().toISOString()).slice(0, 4);
  const issues = [];
  // The machine-readable blocks (actions, followups) are not claims about the account, and only sentences about edits or changes are judged.
  for (const raw of String(answer || "").replace(/```[\s\S]*?```/g, " ").split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.trim();
    if (s.length < 12 || !ABSENCE.test(s) || NOT_SURE.test(s)) continue;
    if (!/\b(chang(e|es|ed)|edit(s|ed)?|change (log|history)|edit history|activity log|recorded|logged)\b/i.test(s)) continue;
    let reason = null;
    if (!changes.length) reason = "no change history was read for this question";
    else if (changes.some((c) => c.cut)) reason = `the edit list was cut (${changes.find((c) => c.cut).listed} of ${changes.find((c) => c.cut).total} edits listed)`;
    else if (changes.some((c) => c.compacted)) reason = "the edit list was shortened to fit";
    else {
      const outside = datesIn(s, year).find((d) => !changes.some((c) => c.since && c.until && d >= c.since && d <= c.until));
      if (outside) reason = `${outside} is outside the window that was read (${changes[0].since} to ${changes[0].until})`;
    }
    if (reason) issues.push({ sentence: s, reason });
  }
  return issues;
}

/** The last resort when a rewrite still carries such a claim: the sentence is replaced by what can honestly be said. */
export function softenClaims(answer, issues) {
  let out = String(answer || "");
  for (const i of issues) out = out.replace(i.sentence, `I cannot rule that out: ${i.reason}.`);
  return out;
}

// ── evidence that fits, with both ends kept ──────────────────────────────────────────────────
/**
 * Shorten an evidence object to `max` characters by dropping the MIDDLE of its longest lists (the head is the ranked or earliest part, the tail the
 * latest), never by cutting the text off at the end. Returns { text, compacted: [{ path, dropped }] }.
 */
export function fitEvidence(obj, max) {
  let text = JSON.stringify(obj);
  if (text.length <= max) return { text, compacted: [] };
  const o = JSON.parse(text);
  const dropped = {};
  const lists = () => {
    const found = [];
    const walk = (node, path, depth) => {
      if (Array.isArray(node)) { found.push({ node, path, size: JSON.stringify(node).length }); if (depth < 2) node.forEach((x, i) => { if (x && typeof x === "object") walk(x, `${path}[${i}]`, depth + 1); }); }
      else if (node && typeof node === "object" && depth < 3) for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, depth + 1);
    };
    walk(o, "", 0);
    return found.filter((f) => f.node.length > 6).sort((a, b) => b.size - a.size);
  };
  for (let guard = 0; guard < 40 && text.length > max; guard++) {
    const target = lists()[0];
    if (!target) break;
    const keepHead = Math.ceil(target.node.length * 0.55); const keepTail = Math.max(2, Math.floor(target.node.length * 0.15));
    const gone = target.node.length - keepHead - keepTail;
    if (gone <= 0) break;
    target.node.splice(keepHead, gone);
    dropped[target.path] = (dropped[target.path] || 0) + gone;
    text = JSON.stringify(o);
  }
  const compacted = Object.entries(dropped).map(([path, n]) => ({ path: path || "(root)", dropped: n }));
  if (compacted.length) { o._shortened_lists = compacted; text = JSON.stringify(o); }
  return { text: text.length > max * 1.15 ? `${text.slice(0, max)}…[cut]` : text, compacted };
}

// ── the code-first router: can the WORDS alone say what this is, so the understanding model need not be called at all? ──
// Only for a plain question about the ad numbers. A message that tells us something (a site change, a target, a launch) goes to the model, which also reads facts and events.
const TELLS_US = /\b(target|goal|revamp\w*|redesign\w*|relaunch\w*|we (launched|changed|updated|started|stopped|added|moved|switched)|i (launched|changed|updated|started|stopped|added|moved|switched)|our (site|website|store|offer|sale)|my (site|website|store|offer|sale|target))\b/i;
/** True when a code route is certain about this question (so the model call is skipped). `frames` are the helpers, passed in to keep this file free of cycles. */
export function confidentRoute(message, { today, lastFrame, lastMemory, lastProvenance, pending }) {
  const q = String(message || "").trim();
  if (!q || q.length > 220 || pending?.ask || TELLS_US.test(q)) return null;
  if (!/\?\s*$|^(show|list|give|tell|compare|rank|what|which|how|why|who|when|where|is|are|was|were|do|does|did|can|should|top|best|worst)\b/i.test(q)) return null;
  if (metaQuestion(q, !!lastProvenance)) return "meta";
  if (SPLIT_Q.test(q) || FORMAT_Q.test(q)) return null; // read by the free agent with its split tools
  if (recallFrameFromText(q, lastMemory)) return "recall";
  if (actionFromText(q)) return "action";
  if (plainRankingFrame(q, today, lastFrame)) return "ranking";
  if (accountScalarFrame(q, today, lastFrame)) return "account";
  if (countFrameFromText(q, today, lastFrame)) return "count";
  if (landingFrameFromText(q, today, lastFrame)) return "landing";
  if (trendFrameFromText(q, today) && !mentionsFromText(q).length) return "trend";
  if (whyFrameFromText(q, today) && !mentionsFromText(q).length) return "why";
  if (breakdownFrameFromText(q, today)) return "breakdown";
  if (patchFrame(q, lastFrame, today)) return "patch";
  return null;
}
