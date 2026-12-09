import { ACCOUNT_WORDS, datesFromText, isElliptical, metricsAsked, mentionsFromText, periodFromText } from "./guards";
import { LOOKUP_METRICS, STAT_SPEC, canonicalMetric, metricById } from "../metrics";

// Conversation memory: what the conversation is ABOUT right now (the focus: the account, or one campaign / ad set / ad), the items recently shown, and a compact record
// of the last answers (for "what was the ROAS again?", "what did you tell me about that campaign?"). It is saved with every answer and read back on the next question.
// Pure functions: no model, no Meta.

const MAX_ITEMS = 24; const MAX_RECALL = 10;
const LEVEL_NOUN = { campaign: "campaign", adset: "ad set", ad: "ad" };

/** The memory after an answer. turn: { question, intent, slots, answer, entities (what the answer listed), results, facts, periods }. */
export function updateMemory(prev, turn) {
  const mem = { focus: prev?.focus || null, compare: prev?.compare || null, items: [...(prev?.items || [])], recall: [...(prev?.recall || [])], period: prev?.period || null, turn: (prev?.turn || 0) + 1 };
  if (turn.statedPeriod) mem.period = turn.statedPeriod; // a period the person STATED stays the conversation's period until they state another
  const s = turn.slots || {};
  const named = (e) => (e?.id && e?.name && e?.level ? { level: e.level, id: String(e.id), name: e.name } : null);
  // the focus follows the skill that resolved ONE item; the account skills put the conversation back on the account
  if (turn.intent === "entity_metrics" || turn.intent === "entity_decision" || turn.intent === "metric_trend") mem.focus = named(s.entity) || (turn.intent === "metric_trend" ? null : mem.focus);
  if (turn.intent === "entity_compare") { mem.compare = (s.entities || []).map(named).filter(Boolean); mem.focus = null; } else if (turn.intent !== "recall" && turn.intent !== "explain_previous") mem.compare = null;
  if (turn.intent === "ranked_scope") mem.focus = named(s.scope) || mem.focus;
  else if (turn.intent === "account_metrics") mem.focus = null;
  else if (turn.intent === "performance_lookup" && s.top_n === 1) { const top = (turn.entities?.items || [])[0]; mem.focus = named({ ...top, level: turn.entities?.level }) || mem.focus; }
  else if (turn.intent === "entity_followup" && (turn.entities?.items || []).length === 1) mem.focus = named({ ...turn.entities.items[0], level: turn.entities.level }) || mem.focus;
  if (turn.intent === "entity_followup" && mem.focus && turn.parents) mem.focus = { ...mem.focus, parents: turn.parents };
  for (const e of [s.entity, s.scope, ...(turn.entities?.items || []).map((x) => ({ ...x, level: turn.entities.level }))]) { const n = named(e); if (n && !mem.items.some((x) => x.id === n.id)) mem.items.push({ ...n, turn: mem.turn }); }
  mem.items = mem.items.slice(-MAX_ITEMS);
  mem.recall.push({ turn: mem.turn, question: String(turn.question || "").slice(0, 200), intent: turn.intent, text: String(turn.answer || "").replace(/\s+/g, " ").slice(0, 260), periods: (turn.periods || []).slice(0, 2), names: [...new Set([s.entity?.name, s.scope?.name, ...(turn.entities?.items || []).slice(0, 5).map((x) => x.name)].filter(Boolean))].slice(0, 6), facts: (turn.facts || []).slice(0, 10).map((f) => ({ label: f.label, text: f.text })) });
  mem.recall = mem.recall.slice(-MAX_RECALL);
  return mem;
}

const ORDINAL = { first: 0, "1st": 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3, fifth: 4, "5th": 4 };
const PRONOUN = /\b(it|its|that one|this one|that (campaign|ad ?set|ad)|this (campaign|ad ?set|ad)|the same (one|campaign|ad ?set|ad))\b/i;

/**
 * What a question refers to without naming it: "the third one" (from the last list), "the best one / the worst one" (ends of the last ranking), "it" / "its" / "that campaign"
 * (the focus of the conversation). -> { entity: { level, id, name } } | { account: true } | { ambiguous: true } | null.
 */
export function resolveReference(question, memory, lastEntities) {
  const q = String(question || "");
  if (ACCOUNT_WORDS.test(q) && /\b(whole|entire|overall|account)\b/i.test(q) && !/\b(compare[sd]?|vs\.?|versus|against|relative to)\b[^.?!]*\baccount\b/i.test(q)) return { account: true };
  const items = lastEntities?.items || [];
  const level = lastEntities?.level;
  const asEntity = (x) => (x ? { entity: { level: x.level || level, id: String(x.id || ""), name: x.name } } : null);
  const ord = q.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)( one)?\b/i);
  if (ord && items.length) { const i = ORDINAL[ord[1].toLowerCase()]; return items[i] ? asEntity(items[i]) : null; }
  // "the last one" / "the last campaign" - never "the last 7 days"
  if (/\b(last one|the last (?:one|campaign|ad ?set|ad|creative))\b/i.test(q) && items.length) return asEntity(items[items.length - 1]);
  if (/\b(best|top) one\b/i.test(q) && items.length) return asEntity(lastEntities.rankOrder === "worst_first" ? items[items.length - 1] : items[0]);
  if (/\bthe (best|top) (campaign|ad ?set|ad|creative)\b/i.test(q) && items.length) return asEntity(lastEntities.rankOrder === "worst_first" ? items[items.length - 1] : items[0]);
  if (/\bthe (worst|weakest|bottom) (campaign|ad ?set|ad|creative)\b/i.test(q) && items.length) return asEntity(lastEntities.rankOrder === "worst_first" ? items[0] : items[items.length - 1]);
  if (/\b(worst|weakest|bottom) one\b|\bthat one\b.*\bworst\b/i.test(q) && items.length) return asEntity(lastEntities.rankOrder === "worst_first" ? items[0] : items[items.length - 1]);
  // "that campaign" / "that ad set" while the focus is something smaller: its parent (known after "which campaign is it in?")
  const noun = (q.match(/\b(?:that|this|the same) (campaign|ad ?set)\b/i) || [])[1];
  if (noun && memory?.focus) {
    const want = noun.toLowerCase().replace(/\s/g, "") === "adset" ? "adset" : "campaign";
    if (memory.focus.level === want) return { entity: memory.focus };
    const parent = memory.focus.parents?.[want === "adset" ? "adset" : "campaign"];
    if (parent) return { mention: { text: parent, level: want } };
  }
  if (PRONOUN.test(q)) {
    if (memory?.focus) return { entity: memory.focus };
    if (items.length === 1) return asEntity(items[0]);
    if (items.length > 1) return { ambiguous: true };
  }
  return null;
}

/** Which end of the last ranking is the "best": the first item when it was best-first. */
export function rankOrderOf(metric, order) {
  const dir = metricById(metric)?.dir ?? 1;
  return (dir >= 0 && order === "desc") || (dir < 0 && order === "asc") ? "best_first" : "worst_first";
}

// ── a question about ONE item's numbers ──
const HOW_IS = /\b(how (is|are|was|were|did|has|have|'?s)|how's|hows|what about|how about|tell me about|show me|what('?s| is| was| were)|give me)\b/i;
const NOT_ENTITY_Q = /\b(should|why|compare|vs|versus|top|best|worst|highest|lowest|which|rank\w*|trend|week by week|day by day|over time|how many|number of|landing|url|by (device|age|gender|placement|region|country))\b|\bwho\b|\b(launched|created|changed|edited|updated|paused|turned off|added|started|new|recently)\b|\bwhen\b/i;
export const DEFAULT_ENTITY_METRICS = ["roas", "spend", "purchases", "cost_per_purchase"];
/**
 * A question about the numbers of ONE named or referred-to item ("How is the Interest ABO campaign doing?", "what's its CPA?", "and its frequency?", "how about the ASC+ ABO campaign for last month?").
 * -> { mention: { text, level } | null, entity: { level, id, name } | null, account: bool, metrics: [ids] | null, since, until, last_n_days, compareAccount } | null
 */
export function entityMetricsFrame(question, today, memory, lastEntities, lastFrame) {
  const q = String(question || "");
  if (NOT_ENTITY_Q.test(q.replace(/\b(?:the )?(?:best|worst|first|second|third|top|last) one\b/gi, "")) && !/\b(compare|vs|versus)\b.*\baccount\b|\bagainst the account\b|\bthe account\b/i.test(q)) return null;
  const mentions = mentionsFromText(q);
  const ref = resolveReference(q, memory, lastEntities);
  const asked = metricsAsked(q).filter((k) => STAT_SPEC[k] || LOOKUP_METRICS.includes(k)).map(canonicalMetric);
  const compareAccount = /\b(compare|compared|against|versus|vs)\b[^.?!]*\baccount\b|\bhow does (that|it|this) compare\b|\bvs\.? (the )?account\b/i.test(q);
  const askedMetricsWithRef = asked.length > 0 && (ref || mentions.length);
  const lead = HOW_IS.test(q) || /^\s*(and|also)\b/i.test(q) || askedMetricsWithRef || compareAccount;
  if (!lead) return null;
  if (ref?.account) return null;
  const elliptical = /^\s*(and|also|what about|how about)\b/i.test(q) || isElliptical(q);
  // "and last month?", "what about CTR?", "how does that compare to the account?" while the conversation is about one item
  if (!mentions.length && !ref?.entity && !ref?.mention && memory?.focus && lastFrame?.intent === "entity_metrics" && (elliptical || compareAccount)) {
    const carriedMetric = lastFrame.slots?.metric ? [canonicalMetric(lastFrame.slots.metric)] : null;
    return { mention: null, entity: memory.focus, metrics: asked.length ? asked : carriedMetric, ...periodOf(q, today), compareAccount };
  }
  if (ref?.mention) return { mention: ref.mention, entity: null, metrics: asked.length ? asked : null, ...periodOf(q, today), compareAccount };
  if (!mentions.length && !ref?.entity) {
    // a bare metric about the focus ("what's its CPA?" handled by the pronoun above); "and the purchases?" with a focus and no pronoun
    if (!memory?.focus || !asked.length || !(lastFrame?.intent === "entity_metrics" || (lastFrame?.intent === "entity_decision" && /^\s*(and|what about|how about)\b/i.test(q)))) return null;
    return { mention: null, entity: memory.focus, metrics: asked, ...periodOf(q, today), compareAccount };
  }
  if (ref?.ambiguous) return { ambiguous: true, mention: null, entity: null, metrics: asked.length ? asked : null, ...periodOf(q, today), compareAccount };
  return { mention: mentions[0] || null, entity: mentions.length ? null : ref.entity, metrics: asked.length ? asked : null, ...periodOf(q, today), compareAccount };
}
function periodOf(q, today) {
  const dates = datesFromText(q, today);
  if (dates) return { since: dates.since, until: dates.until, last_n_days: null };
  return { since: null, until: null, last_n_days: periodFromText(q, today) };
}
export { LEVEL_NOUN };
