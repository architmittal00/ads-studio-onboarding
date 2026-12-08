import { cleanDo, entityRegistry, resolveId, specFromModel } from "./actions";
import { ASK_PATTERNS, BREAKDOWN_METRICS, GRID_METRICS, LOOKUP_METRICS, STAT_SPEC, TREND_METRICS, WHY_METRICS } from "./metrics";
import GOLDEN from "./golden";
import { checkReplay, replayCapture } from "./replay";
import { decideEntity, fatigueScore, premiseCheck } from "./engine/analyzers";
import { rankCandidates, decide, pickCandidate } from "./catalog";
import { SPECS, specFor } from "./skillspec";
import { rankRows, valueOf } from "./resultset";
import { ADD_TO_CART_TYPES, pickAnyActionValue } from "../insightsMetrics";
import { bindFacts, factsForRanking, factsForDecision } from "./engine/facts";
import { pickVisuals, visualMetrics } from "./engine/gist";
import { CART_LEAK_Q, periodFromText, unboundNumbers, rankFrameFromText, stripMarkdownTables, removeDraftTalk, DECIDE_Q, claimsFromText, mentionsFromText, draftTalk, nameHas, rankCartCohorts, EVENT_Q, claimIssues, contractIssues, createdIn, entitiesFromResults, entityColumns, fitEvidence, frameOf, inheritFrame, lookupFromText, matchEntities, metricsAsked, scenarioMove, refersBack, routeOverride, softenClaims, strongRefersBack, takeCount } from "./engine/guards";
import { sanitizeModules } from "./engine/plan";
import { cleanSlots, fixLookupMetric } from "./engine/understand";
import { buildGist } from "./engine/gist";
import { splitCells } from "./mdCells";

// Regression checks built from real answers that went wrong. They run in code only (no model, no Meta, no cost): GET /api/chat/eval?checks=1.
// Every time an answer is reported as unsatisfactory, add a check here that fails if the same mistake can happen again.
const Q_DELIVERY = "Were there any ad delivery or frequency changes after 23 Nov?";
const bag = (o) => JSON.stringify(o);

const compare = (extra = {}) => ({ name: "compare_periods", args: { level: "campaign" }, data: { period_a: { since: "2026-12-01", until: "2026-12-07" }, period_b: { since: "2026-11-24", until: "2026-11-30" }, account_a: { roas: 2, cost_per_purchase: 500, spend: 1000, frequency: 3.5, impressions: 9000, cpm: 120 }, account_b: { roas: 3, cost_per_purchase: 400, spend: 900, frequency: 3.3, impressions: 8000, cpm: 110 }, account_pct_change_a_vs_b: { roas: -33, cost_per_purchase: 25, spend: 11, frequency: 6, impressions: 12, cpm: 9 }, ...extra } });
const fakeRun = (question, intent, slots = {}) => ({ question, slots, results: [compare()], items: [], gaps: [], computed: {}, ledger: [], intent });

export const CHECKS = [
  // ── the delivery question that was answered with ROAS and a false "only 8 Dec" claim ──
  { name: "delivery question names frequency and impressions", run: () => { const a = metricsAsked(Q_DELIVERY); return a.includes("frequency") && a.includes("impressions") ? null : `got ${bag(a)}`; } },
  { name: "delivery question is never routed to the ROAS workflow", run: () => (routeOverride(Q_DELIVERY, "why_changed") === "delivery_check" && routeOverride(Q_DELIVERY, "explore") === "delivery_check" ? null : "not rerouted") },
  { name: "a frequency trend question is a delivery question", run: () => (routeOverride("has my frequency gone up this month?", "segment_trend") === "delivery_check" ? null : "not rerouted") },
  { name: "a ROAS trend question is not rerouted", run: () => (routeOverride("What is the ROAS trend for iPhone over the last 30 days?", "segment_trend") === "segment_trend" ? null : "wrongly rerouted") },
  { name: "a ROAS question is not rerouted", run: () => (routeOverride("Why did my ROAS drop after 23 Nov?", "why_changed") === "why_changed" ? null : "wrongly rerouted") },
  { name: "headline ROAS for a frequency question is flagged", run: () => (contractIssues({ question: Q_DELIVERY, slots: { since: "2026-12-01" }, stat: { label: "ROAS" }, results: [compare()] }).some((i) => i.type === "metric") ? null : "not flagged") },
  { name: "headline Frequency for a frequency question passes", run: () => (contractIssues({ question: Q_DELIVERY, slots: { since: "2026-12-01" }, stat: { label: "Frequency" }, results: [compare()] }).length === 0 ? null : "flagged wrongly") },
  { name: "a period that does not match the named date is flagged", run: () => (contractIssues({ question: Q_DELIVERY, slots: { since: "2026-11-23" }, stat: { label: "Frequency" }, results: [compare()] }).some((i) => i.type === "period") ? null : "not flagged") },
  { name: "the headline card follows the asked metric (cost per purchase)", run: () => { const g = buildGist({ intent: "why_changed", headline: "x", run: fakeRun("Why did my cost per purchase go up last week?", "why_changed"), visuals: [], account: "A", currency: "INR" }); return g.verdict.stat?.label === "Cost per purchase" ? null : `card shows ${g.verdict.stat?.label}`; } },
  { name: "a ROAS question keeps ROAS on the card", run: () => { const g = buildGist({ intent: "why_changed", headline: "x", run: fakeRun("Why did my ROAS drop?", "why_changed"), visuals: [], account: "A", currency: "INR" }); return g.verdict.stat?.label === "ROAS" ? null : `card shows ${g.verdict.stat?.label}`; } },

  // ── claims of absence need coverage ──
  { name: "'only records events on 8 Dec' with a cut list is flagged", run: () => (claimIssues("The change history only records events on 8 Dec, so nothing structural on 23 Nov can be confirmed.", [{ tool: "get_changes", cut: true, listed: 60, total: 523, since: "2026-11-08", until: "2026-12-07" }]).length ? null : "not flagged") },
  { name: "'no change was reported for 23 Nov' outside the window is flagged", run: () => (claimIssues("No change was reported for 23 Nov.", [{ tool: "get_changes", cut: false, since: "2026-11-24", until: "2026-12-07" }]).length ? null : "not flagged") },
  { name: "'no change was reported' with no change history read is flagged", run: () => (claimIssues("No budget change was recorded in the account.", []).length ? null : "not flagged") },
  { name: "a fully read window may say nothing changed", run: () => (claimIssues("No budget change was recorded on 23 Nov.", [{ tool: "get_changes", cut: false, since: "2026-11-08", until: "2026-12-07" }]).length === 0 ? null : "flagged wrongly") },
  { name: "an honest hedge is not flagged", run: () => (claimIssues("I cannot confirm any change on 23 Nov because the list was cut.", [{ tool: "get_changes", cut: true, listed: 60, total: 523, since: "2026-11-08", until: "2026-12-07" }]).length === 0 ? null : "flagged wrongly") },
  { name: "the actions block is not read as a claim", run: () => (claimIssues('Spend is steady.\n```actions\n[{"expected":"Cleaner reporting and no risk of scaling or pausing the wrong ad set, no change needed"}]\n```', []).length === 0 ? null : "flagged wrongly") },
  { name: "'none of them crossed the threshold' is not a claim about edits", run: () => (claimIssues("The seven not listed each spent less: none of them crossed the threshold.", []).length === 0 ? null : "flagged wrongly") },
  { name: "a flagged sentence is softened", run: () => { const i = claimIssues("The change history only records events on 8 Dec.", [{ tool: "get_changes", cut: true, listed: 60, total: 523, since: "a", until: "b" }]); return softenClaims("The change history only records events on 8 Dec.", i).includes("cannot rule that out") ? null : "not softened"; } },

  // ── "Which campaigns are these five ad sets sitting inside?" ran a fresh campaign ranking and claimed all five sat in one campaign ──
  { name: "'these five ad sets' points back at the last answer", run: () => (refersBack("Which campaigns are these five ad sets sitting inside?") && refersBack("when were they launched, the first one?") ? null : "not recognised") },
  { name: "a fresh question does not point back", run: () => (refersBack("Which campaign has the most spend?") || refersBack("Which ad set drove the most reach?") || refersBack("What do these numbers mean?") ? "matched" : null) },
  { name: "the answer's ad sets are remembered with their ids", run: () => { const e = entitiesFromResults([{ name: "get_performance", args: { level: "adset" }, data: { rows: [{ id: "11", name: "AAA | june 26" }, { id: "12", name: "AAA | june 26" }, { id: "13", name: "Other" }] } }], { top: 2 }); return e && e.level === "adset" && bag(e.items.map((x) => x.id)) === '["11","12"]' ? null : bag(e); } },
  { name: "a ranking that passed breakdown none is still remembered", run: () => (entitiesFromResults([{ name: "get_performance", args: { level: "adset", breakdown: "none", sort_by: "spend" }, data: { rows: [{ id: "1", name: "a" }] } }])?.items?.length === 1 ? null : "not remembered") },
  { name: "a ranking by a real breakdown is not remembered as entities", run: () => (entitiesFromResults([{ name: "get_performance", args: { level: "adset", breakdown: "platform_placement" }, data: { rows: [{ name: "a | facebook" }] } }]) === null ? null : "remembered") },
  { name: "'these three' takes the first three", run: () => (takeCount("which campaigns are these three ad sets in?", [{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }, { name: "e" }]).length === 3 ? null : "wrong count") },
  { name: "two ad sets with the same name keep their own campaign", run: () => { const m = matchEntities([{ id: "11", name: "AAA" }, { id: "12", name: "AAA" }], [{ id: "12", name: "AAA", campaign: "Camp B" }, { id: "11", name: "AAA", campaign: "Camp A" }]); return m[0].found?.campaign === "Camp A" && m[1].found?.campaign === "Camp B" ? null : bag(m.map((x) => x.found?.campaign)); } },
  // ── "Show me my top 5 ad sets by spend" was classified as a free-form exploration, so the follow-up had nothing to point at ──
  { name: "a plain ranking is a lookup even when the model said explore", run: () => (routeOverride("Show me my top 5 ad sets by spend in the last 14 days", "explore") === "performance_lookup" ? null : "not rerouted") },
  { name: "name filters, trends and cuts stay explorations", run: () => (["which ads with Khushi in the name have the best AOV", "CTR by age group week by week", "best ad sets by device"].every((q) => routeOverride(q, "explore") === "explore") ? null : "rerouted wrongly") },
  { name: "a ranking question's slots are read from its words", run: () => { const s = lookupFromText("Show me my top 5 ad sets by spend in the last 14 days"); return s.level === "adset" && s.metric === "spend" && s.top_n === 5 && s.last_n_days === 14 && s.order === "top" ? null : bag(s); } },
  { name: "a pointer at a list that was never shown is recognised", run: () => (strongRefersBack("Which campaigns are these five ad sets sitting inside?") && !strongRefersBack("what do these numbers mean") ? null : "wrong") },
  // ── "when did i launch adsets in last 30 days?" was answered with a spend ranking and "I can't give you launch dates" ──
  { name: "launch and who questions are event questions", run: () => (["when did i launch adsets in last 30 days?", "who paused the retargeting campaign", "which campaigns did we create this month"].every((q) => EVENT_Q.test(q)) ? null : "missed one") },
  { name: "performance questions are not event questions", run: () => (["Which ad set drove the most reach?", "what is my ROAS", "top 5 ad sets by spend"].some((q) => EVENT_Q.test(q)) ? "matched one" : null) },
  { name: "an event question with no launch or edit history read is flagged", run: () => (contractIssues({ question: "when did i launch adsets in last 30 days?", intent: "performance_lookup", slots: {}, stat: { label: "x" }, results: [], ledger: [{ tool: "get_performance" }] }).some((i) => i.type === "source") ? null : "not flagged") },
  { name: "an event question with the edit history read is not flagged", run: () => (contractIssues({ question: "when did i launch adsets in last 30 days?", intent: "performance_lookup", slots: {}, stat: { label: "x" }, results: [], ledger: [{ tool: "get_changes" }] }).some((i) => i.type === "source") ? "flagged wrongly" : null) },
  { name: "launches inside the window are listed newest first", run: () => { const l = createdIn([{ n: "a", created: "2026-11-02" }, { n: "b", created: "2026-12-01" }, { n: "c", created: "2026-11-20" }, { n: "d", created: "" }], "2026-11-08", "2026-12-07"); return bag(l.map((x) => x.n)) === '["b","c"]' ? null : bag(l); } },
  // ── ad set names are full of pipes and broke the answer's tables ("ASC+ | Catalogue | June 26" became three cells) ──
  { name: "an escaped pipe stays inside its table cell", run: () => { const c = splitCells("| ASC+ \\| Catalogue \\| June 26 | INR 38,007.06 |", 2); return bag(c) === '["ASC+ | Catalogue | June 26","INR 38,007.06"]' ? null : bag(c); } },
  { name: "an unescaped pipe in a name is folded into the first column", run: () => { const c = splitCells("| 22/9/26 | 12:20 | PM | TOF | 1 % value pixel | INR 32,053.21 |", 2); return bag(c) === '["22/9/26 | 12:20 | PM | TOF | 1 % value pixel","INR 32,053.21"]' ? null : bag(c); } },
  { name: "a normal table row is unchanged", run: () => { const c = splitCells("| Impressions | 1,563,749 | 2,178,554 | +39.3% |", 4); return bag(c) === '["Impressions","1,563,749","2,178,554","+39.3%"]' ? null : bag(c); } },
  // ── evidence is shortened without losing its ends (the writer once saw only the earliest edits) ──
  { name: "long evidence keeps the first and the last items", run: () => {
    const events = Array.from({ length: 160 }, (_, i) => ({ date: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}`, who: "Anant Verma", what: "Ad set budget updated", on: `Ad set number ${i} with a long name to take up room`, n: i }));
    const { text, compacted } = fitEvidence({ edit_groups: events, coverage: { cut: true } }, 6500);
    const back = JSON.parse(text);
    const arr = back.edit_groups;
    if (text.length > 6500 * 1.15) return `still ${text.length} characters`;
    if (!compacted.length) return "nothing shortened";
    if (arr[0].n !== 0 || arr[arr.length - 1].n !== 159) return "an end was lost";
    return null;
  } },
  { name: "short evidence is left alone", run: () => { const { text, compacted } = fitEvidence({ a: [1, 2, 3] }, 6500); return compacted.length === 0 && text === '{"a":[1,2,3]}' ? null : "changed"; } },

  // ── "Which ad set drove the most reach?" was ranked by spend (reach was not a lookup metric) and still said High confidence ──
  { name: "'drove the most reach' is about reach", run: () => (bag(metricsAsked("Which ad set drove the most reach?")) === '["reach"]' ? null : bag(metricsAsked("Which ad set drove the most reach?"))) },
  { name: "a lookup metric the model got wrong is corrected from the question", run: () => (fixLookupMetric("Which ad set drove the most reach?", { level: "adset", metric: "spend" }).metric === "reach" ? null : "still spend") },
  { name: "a correct lookup metric is left alone", run: () => (fixLookupMetric("Which 3 campaigns spent the most?", { level: "campaign", metric: "spend" }).metric === "spend" ? null : "changed") },
  { name: "a ranking by the wrong metric is flagged on the card", run: () => (contractIssues({ question: "Which ad set drove the most reach?", intent: "performance_lookup", slots: { metric: "spend" }, stat: { label: "22/9/26 | TOF" }, results: [] }).some((i) => i.type === "metric") ? null : "not flagged") },
  { name: "a ranking by the right metric is not flagged", run: () => (contractIssues({ question: "Which ad set drove the most reach?", intent: "performance_lookup", slots: { metric: "reach" }, stat: { label: "22/9/26 | TOF" }, results: [] }).length === 0 ? null : "flagged wrongly") },
  // ── a lookup by frequency used to rank by spend ──
  { name: "a frequency lookup keeps its metric", run: () => (cleanSlots("performance_lookup", { level: "campaign", metric: "frequency" }).metric === "frequency" ? null : "metric lost") },
  { name: "planner modules are limited to the closed set", run: () => { const m = sanitizeModules([{ module: "compare", level: "adset", focus: "delivery" }, { module: "drop_database" }, { module: "daily", metrics: ["frequency", "evil"] }]); return m.length === 2 && m[0].focus === "delivery" && bag(m[1].metrics) === '["frequency"]' ? null : bag(m); } },
  // ── a follow-up must keep what the last answer was about (period, metric, level, cut) when it does not state its own ──
  { name: "an answer's frame remembers period, metric and level", run: () => { const f = frameOf({ intent: "performance_lookup", slots: { level: "adset", metric: "reach", last_n_days: 7 } }); return f?.slots.metric === "reach" && f.slots.level === "adset" && f.slots.last_n_days === 7 ? null : bag(f); } },
  { name: "'and last week?' style follow-up keeps the period", run: () => { const r = inheritFrame("and what about CTR for that?", { intent: "why_changed", slots: { metric: "ctr", last_n_days: null } }, { intent: "why_changed", slots: { last_n_days: 7, metric: "roas" } }); return r.slots.last_n_days === 7 && r.slots.metric === "ctr" ? null : bag(r); } },
  { name: "a follow-up that names its own period keeps it", run: () => (inheritFrame("and what about the last 30 days?", { intent: "why_changed", slots: { metric: "roas", last_n_days: 30 } }, { intent: "why_changed", slots: { last_n_days: 7 } }).slots.last_n_days === 30 ? null : "overwritten") },
  { name: "a follow-up that names its own metric keeps it", run: () => (inheritFrame("same for CPM", { intent: "performance_lookup", slots: { level: "adset", metric: "cpm" } }, { intent: "performance_lookup", slots: { metric: "reach", level: "adset", last_n_days: 7 } }).slots.metric === "cpm" ? null : "overwritten") },
  { name: "a fresh question does not inherit", run: () => (inheritFrame("Which campaign has the most spend?", { intent: "performance_lookup", slots: { level: "campaign", metric: "spend", last_n_days: null } }, { intent: "performance_lookup", slots: { last_n_days: 7, metric: "reach", level: "adset" } }).inherited.length === 0 ? null : "inherited") },
  { name: "breaking the last answer down keeps its metric and period", run: () => { const r = inheritFrame("break that down by device", { intent: "breakdown_analysis", slots: { metric: "ctr", dimensions: ["device"], last_n_days: null } }, { intent: "performance_lookup", slots: { metric: "roas", last_n_days: 14, level: "campaign" } }); return r.slots.metric === "roas" && r.slots.last_n_days === 14 ? null : bag(r); } },
  { name: "a stated date range is carried as a pair", run: () => { const r = inheritFrame("and the same for ad sets?", { intent: "lifecycle", slots: { level: "adset" } }, { intent: "lifecycle", slots: { since: "2026-11-23", until: "2026-12-07", level: "campaign" } }); return r.slots.since === "2026-11-23" && r.slots.until === "2026-12-07" && r.slots.level === "adset" ? null : bag(r); } },
  // ── "Should I shift budget from the ASC+ ABO campaign to the Interest ABO campaign?" was answered with "how much: a percentage or an amount?" ──
  { name: "a shift with no amount defaults to the 10% step", run: () => { const m = scenarioMove({ from: "a", to: "b" }, 65817); return m?.defaulted === true && Math.round(m.moved) === 6582 ? null : bag(m); } },
  { name: "a stated percent is used as given", run: () => { const m = scenarioMove({ shift_pct: 25 }, 1000); return m?.defaulted === false && m.moved === 250 ? null : bag(m); } },
  { name: "a stated amount is capped at the source's spend", run: () => { const m = scenarioMove({ amount: 5000 }, 1000); return m?.defaulted === false && m.moved === 1000 ? null : bag(m); } },
  { name: "a source with no spend cannot be moved from", run: () => (scenarioMove({}, 0) === null ? null : "moved") },
  // ── "Which of these five campaigns are CBO and which are ABO?" showed a seven-column table nobody asked for ──
  { name: "a CBO / ABO question about listed items gets no table", run: () => (entityColumns("Which of these five campaigns are CBO and which are ABO?").length === 0 ? null : bag(entityColumns("Which of these five campaigns are CBO and which are ABO?"))) },
  { name: "'which campaigns are these ad sets inside' gets the campaign column only", run: () => (bag(entityColumns("Which campaigns are these five ad sets sitting inside?")) === '["campaign"]' ? null : bag(entityColumns("Which campaigns are these five ad sets sitting inside?"))) },
  { name: "asking for launch date and status adds just those columns", run: () => (bag(entityColumns("When were they launched and are they still active?")) === '["status","launched"]' ? null : bag(entityColumns("When were they launched and are they still active?"))) },
  { name: "asking how they performed adds spend and ROAS", run: () => (bag(entityColumns("How did those perform?")) === '["spend","roas"]' ? null : bag(entityColumns("How did those perform?"))) },
  // ── "Who is adding to cart but not buying: which device or campaign?" ranked by cart COUNT (Android had the most carts) instead of the cart-to-purchase rate ──
  { name: "'adding to cart but not buying' is a cart-leak question", run: () => (CART_LEAK_Q.test("Who is adding to cart but not buying: which device or campaign?") && CART_LEAK_Q.test("which ad sets have the worst ATC to purchase rate?") && CART_LEAK_Q.test("what is my cart abandonment by age?") ? null : "not recognised") },
  { name: "an ordinary add-to-cart question is not a cart-leak question", run: () => (CART_LEAK_Q.test("How many add to carts did I get yesterday?") || CART_LEAK_Q.test("Which campaign has the best ROAS?") ? "matched" : null) },
  { name: "a cart-leak question is routed to the funnel workflow", run: () => (routeOverride("Who is adding to cart but not buying: which device or campaign?", "breakdown_analysis") === "funnel_diagnosis" && routeOverride("Who is adding to cart but not buying: which device or campaign?", "explore") === "funnel_diagnosis" ? null : "not rerouted") },
  { name: "cohorts are ranked by missing purchases, not by cart count", run: () => {
    const r = rankCartCohorts([{ kind: "device", name: "android", carts: 5657, purchases: 835 }, { kind: "device", name: "iphone", carts: 1819, purchases: 296 }, { kind: "campaign", name: "LAL", carts: 1749, purchases: 156 }, { kind: "campaign", name: "ASC", carts: 880, purchases: 171 }], { carts: 7514, purchases: 1140 });
    return r.ranked[0].name === "LAL" && r.ranked[0].excess_abandoned > 100 ? null : bag(r.ranked.map((c) => [c.name, c.excess_abandoned]));
  } },
  { name: "a cohort with very few carts is never ranked", run: () => { const r = rankCartCohorts([{ kind: "device", name: "ipod", carts: 3, purchases: 0 }, { kind: "device", name: "android", carts: 900, purchases: 100 }], { carts: 903, purchases: 100 }); return !r.ranked.some((c) => c.name === "ipod") && r.small_left_out === 1 ? null : bag(r); } },
  { name: "no carts means no cohort ranking", run: () => (rankCartCohorts([{ kind: "device", name: "a", carts: 0, purchases: 0 }], { carts: 0, purchases: 0 }).account_rate_pct === null ? null : "ranked") },
  // ── actions from the chat: what a model may suggest and what the executor accepts ──
  { name: "a pause spec from the model has no id until the evidence gives one", run: () => { const s = specFromModel({ type: "pause", level: "ad set", name: "AAA | june 26" }); return s?.kind === "pause" && s.level === "adset" && s.id === null ? null : bag(s); } },
  { name: "a budget spec is capped at 50% and signed by its type", run: () => { const a = specFromModel({ type: "cut_budget", level: "campaign", name: "X", pct: 80 }); const b = specFromModel({ type: "raise_budget", level: "campaign", name: "X", pct: 15 }); return a?.pct === -50 && b?.pct === 15 ? null : bag([a, b]); } },
  { name: "an unknown action type or a missing name is not a spec", run: () => (specFromModel({ type: "delete", level: "campaign", name: "X" }) === null && specFromModel({ type: "pause", level: "campaign" }) === null ? null : "accepted") },
  { name: "the executor refuses a spec without an id, a bad id or a 90% jump", run: () => (cleanDo({ kind: "pause", level: "ad", id: "abc", name: "x" })?.id === null && cleanDo({ kind: "budget", level: "adset", id: "1234567", pct: 90 }) === null && cleanDo({ kind: "budget", level: "adset", id: "1234567", pct: 0 }) === null ? null : "accepted") },
  { name: "a name in the evidence resolves to its id; a duplicated or unknown name does not", run: () => { const reg = entityRegistry([{ name: "get_performance", args: { level: "adset" }, data: { rows: [{ id: "111111", name: "AAA | june 26" }, { id: "222222", name: "TOF" }, { id: "333333", name: "TOF" }] } }]); return resolveId(reg, "adset", "aaa | june 26") === "111111" && resolveId(reg, "adset", "TOF") === null && resolveId(reg, "campaign", "AAA | june 26") === null ? null : "wrong"; } },
  { name: "a cart-leak ad set cohort resolves by its name without the campaign suffix", run: () => { const reg = entityRegistry([{ name: "get_cart_leak", data: { worst_overall: [{ kind: "adset", id: "444444", name: "22/9/26 | TOF (in SR1201_LAL)" }] } }]); return resolveId(reg, "adset", "22/9/26 | TOF") === "444444" ? null : bag(reg); } },
  // ── "pause the Interest ABO 3 NOV campaign" found nothing: the name has underscores ──
  { name: "words typed with spaces match a name written with underscores", run: () => (nameHas("SR1201_StudioBagru_Apparel_2026_Sales_AO_India_CPP_Interest_ABO_3_NOV_2026", "Interest ABO 3 NOV") ? null : "no match") },
  { name: "a word that is not in the name does not match", run: () => (nameHas("SR1201_StudioBagru_Interest_ABO_3_NOV_2026", "Interest CBO 3 NOV") || nameHas("AAA | june 26", "july") ? "matched" : null) },
  { name: "an empty filter matches everything", run: () => (nameHas("anything", "") && nameHas("anything", undefined) ? null : "no match") },
  // ── the metric registry replaced six hand-kept lists: these are the lists as they were, so a metric edit never silently changes a ranking, a breakdown or a card ──
  { name: "registry: lookup metrics are the ten ranking metrics", run: () => (bag([...LOOKUP_METRICS].sort()) === bag(["spend", "roas", "purchases", "cost_per_purchase", "ctr", "cpm", "revenue", "frequency", "impressions", "reach"].sort()) ? null : bag(LOOKUP_METRICS)) },
  { name: "registry: breakdown, trend, grid and why lists are unchanged", run: () => {
    const same = (a, b) => bag([...a].sort()) === bag([...b].sort());
    if (!same(BREAKDOWN_METRICS, ["ctr", "cpm", "roas", "spend", "purchases", "cost_per_purchase"])) return `breakdown ${bag(BREAKDOWN_METRICS)}`;
    if (!same(TREND_METRICS, ["roas", "aov", "ctr", "cpm", "cost_per_purchase", "spend", "purchases"])) return `trend ${bag(TREND_METRICS)}`;
    if (!same(GRID_METRICS, ["purchases", "roas", "ctr", "cpm", "cost_per_purchase", "spend"])) return `grid ${bag(GRID_METRICS)}`;
    if (!same(WHY_METRICS, ["roas", "cpa", "spend", "revenue", "purchases", "cvr", "aov", "ctr", "cpm", "cost_per_purchase"])) return `why ${bag(WHY_METRICS)}`;
    return null;
  } },
  { name: "registry: headline card metrics and their labels are unchanged", run: () => {
    const want = { roas: "ROAS", cost_per_purchase: "Cost per purchase", ctr: "CTR", cpm: "CPM", aov: "AOV", spend: "Spend", purchases: "Purchases", revenue: "Revenue", frequency: "Frequency", impressions: "Impressions", reach: "People reached" };
    const got = Object.fromEntries(Object.entries(STAT_SPEC).map(([k, v]) => [k, v.label]));
    return bag(Object.entries(got).sort()) === bag(Object.entries(want).sort()) ? null : bag(got);
  } },
  { name: "registry: every ask pattern is a metric id with a regex and none is repeated", run: () => { const ids = ASK_PATTERNS.map(([k]) => k); return ids.length === new Set(ids).size && ASK_PATTERNS.every(([, re]) => re instanceof RegExp) ? null : bag(ids); } },
  // ── draft talk in an answer ("Wait — I need to correct the framing…") was shown to the reader ──
  { name: "writer self-corrections are detected", run: () => (draftTalk("The table is ranked.\n\nWait — I need to correct the framing. Let me re-rank properly.") && draftTalk("Actually, the table shows the best converters.") ? null : "not detected") },
  { name: "ordinary sentences are not draft talk", run: () => (draftTalk("Spend actually rose 12% while ROAS fell. We waited a week before the change.") === null && draftTalk("Let me know if you want the ad level.") === null ? null : "flagged wrongly") },
  // ── "Should I pause prs_Jackets_pre_ces_CAT_cee_3Nov given its frequency is rising and CTR is falling?" was answered about a different campaign ──
  { name: "an ad named with underscores is read from the question", run: () => { const m = mentionsFromText("Should I pause prs_Jackets_pre_ces_CAT_cee_3Nov given its frequency is rising and CTR is falling?"); return m[0]?.text === "prs_Jackets_pre_ces_CAT_cee_3Nov" ? null : bag(m); } },
  { name: "'the X campaign' gives the name and the level", run: () => { const m = mentionsFromText("Should I pause the Interest ABO 3 NOV campaign?"); return m[0]?.text === "Interest ABO 3 NOV" && m[0].level === "campaign" ? null : bag(m); } },
  { name: "a question about a named item is a decision question", run: () => (DECIDE_Q.test("Should I pause prs_Jackets_pre_ces_CAT_cee_3Nov given its frequency is rising?") && DECIDE_Q.test("should I scale the LAL campaign") && !DECIDE_Q.test("Which ad has the highest ROAS?") ? null : "wrong") },
  { name: "the claims in the question are read: frequency up, CTR down", run: () => { const c = claimsFromText("given its frequency is rising and CTR is falling"); return bag(c) === bag([{ metric: "frequency", direction: "up" }, { metric: "ctr", direction: "down" }]) ? null : bag(c); } },
  { name: "a question with no claims has none", run: () => (claimsFromText("Should I pause this ad?").length === 0 ? null : "found claims") },
  { name: "an ad name is found among ads, and a name that fits nothing is 'none'", run: () => { const items = [{ level: "ad", id: "1", name: "prs_Jackets_pre_ces_CAT_cee_3Nov" }, { level: "ad", id: "2", name: "prs_Jackets_pre_ces_Video Hook 6_cee_19Nov" }]; return decide(rankCandidates(items, "prs_Jackets_pre_ces_CAT_cee_3Nov")).status === "found" && decide(rankCandidates(items, "no such thing")).status === "none" ? null : "wrong"; } },
  { name: "two items with the same name are ambiguous, never guessed", run: () => { const items = [{ level: "adset", id: "1", name: "TOF", campaign: "A" }, { level: "adset", id: "2", name: "TOF", campaign: "B" }]; return decide(rankCandidates(items, "TOF")).status === "ambiguous" ? null : "guessed"; } },
  { name: "the claims are checked against the numbers (frequency +16%, CTR -24%: both hold; 'CTR rising' does not)", run: () => { const r = premiseCheck([{ metric: "frequency", direction: "up" }, { metric: "ctr", direction: "down" }, { metric: "ctr", direction: "up" }], { frequency: 1.16, ctr: 3.9 }, { frequency: 1, ctr: 5.1 }); return r[0].holds === true && r[1].holds === true && r[2].holds === false ? null : bag(r); } },
  { name: "tiny moves are noise, not a rising metric", run: () => (premiseCheck([{ metric: "frequency", direction: "up" }], { frequency: 1.51 }, { frequency: 1.5 })[0].holds === false ? null : "held") },
  { name: "fatigue needs real moves: frequency +16%, CTR -24% is a 2", run: () => (fatigueScore({ frequency: 1.16, ctr: 3.8, cpm: 100 }, { frequency: 1, ctr: 5, cpm: 100 }).score === 2 ? null : "wrong") },
  { name: "an ad with above-average ROAS and two fatigue signals is watched, not paused", run: () => { const d = decideEntity({ purchases: 40, impressions: 50000, roas: 4.34, cost_per_purchase: 391, frequency: 1.16, ctr: 3.8, cpm: 120 }, { frequency: 1, ctr: 5, cpm: 100 }, { roas: 3.45, cost_per_purchase: 434 }); return d.verdict === "watch" ? null : d.verdict; } },
  { name: "ROAS under half the account's with enough purchases is a pause", run: () => (decideEntity({ purchases: 12, impressions: 40000, roas: 1.5, cost_per_purchase: 700 }, {}, { roas: 3.45, cost_per_purchase: 434 }).verdict === "pause" ? null : "not a pause") },
  { name: "too little data is never a verdict", run: () => (decideEntity({ purchases: 2, impressions: 900, roas: 9 }, {}, { roas: 3 }).verdict === "not_enough_data" ? null : "decided") },
  // ── five ads share the name "prs_Jackets_pre_ces_CAT_cee_3Nov": the options must be tellable apart and a reply must pick one ──
  { name: "a reply picks an option by number, ordinal or ad set words", run: () => { const c = [{ id: "1", adset: "AAA | Jackets | 3 Nov", campaign: "Interest ABO" }, { id: "2", adset: "Creative Testing | 17 Nov", campaign: "Interest ABO" }]; return pickCandidate("2", c)?.id === "2" && pickCandidate("the first one", c)?.id === "1" && pickCandidate("the one in the Jackets ad set", c)?.id === "1" && pickCandidate("the creative testing one", c)?.id === "2" ? null : "wrong"; } },
  { name: "a reply that fits no option or several picks nothing", run: () => { const c = [{ id: "1", adset: "AAA | Jackets", campaign: "X" }, { id: "2", adset: "AAA | Jackets copy", campaign: "X" }]; return pickCandidate("something else entirely", c) === null && pickCandidate("jackets", c) === null && pickCandidate("9", c) === null ? null : "picked"; } },
  // ── "Which creatives inside the LAL CBO 21 October campaign have the worst cart-to-purchase rate?": account-wide widgets, the best converters under a "worst first" title ──
  { name: "a ranking inside a campaign is read: ads, cart-to-purchase, worst first, scope = the campaign", run: () => { const f = rankFrameFromText("Which creatives inside the LAL CBO 21 October campaign have the worst cart-to-purchase rate?"); return f?.level === "ad" && f.metric === "cart_to_purchase" && f.order === "asc" && f.scope.text === "LAL CBO 21 October" && f.scope.level === "campaign" ? null : bag(f); } },
  { name: "'best ROAS' ranks high first, 'worst cost per purchase' ranks high first too", run: () => { const a = rankFrameFromText("Which ad sets in the Interest ABO campaign have the best ROAS?"); const b = rankFrameFromText("Which ads inside the Interest ABO campaign have the worst cost per purchase?"); return a?.level === "adset" && a.order === "desc" && b?.level === "ad" && b.order === "desc" ? null : bag([a, b]); } },
  { name: "a ranking with no scope is not a scoped ranking", run: () => (rankFrameFromText("Which ads have the worst cart-to-purchase rate?") === null && rankFrameFromText("Which campaign has the best ROAS?") === null ? null : "matched") },
  { name: "cart-to-purchase is ranked by its own rate, lowest first, and small items are left out", run: () => {
    const rows = [{ id: "1", name: "big leak", base: { add_to_cart: 500, purchases: 25, spend: 900 } }, { id: "2", name: "fine", base: { add_to_cart: 500, purchases: 150, spend: 900 } }, { id: "3", name: "tiny", base: { add_to_cart: 5, purchases: 0, spend: 20 } }];
    const r = rankRows(rows, { metric: "cart_to_purchase", order: "asc", topN: 5 });
    return r.ranked[0].name === "big leak" && r.ranked.length === 2 && r.left_out_small === 1 && r.ranked[0].value === 5 && r.baseline > 15 && r.ranked[0].missing_purchases > 50 ? null : bag(r);
  } },
  { name: "a ratio baseline is recomputed from sums, never averaged", run: () => { const r = rankRows([{ id: "1", name: "a", base: { add_to_cart: 100, purchases: 50, spend: 1 } }, { id: "2", name: "b", base: { add_to_cart: 900, purchases: 90, spend: 1 } }], { metric: "cart_to_purchase", order: "desc" }); return r.baseline === 14 ? null : `baseline ${r.baseline}`; } },
  { name: "ROAS ranking leaves out items under 1% of spend", run: () => { const r = rankRows([{ id: "1", name: "a", base: { spend: 1000, revenue: 4000 } }, { id: "2", name: "b", base: { spend: 2, revenue: 100 } }], { metric: "roas", order: "desc" }); return r.ranked.length === 1 && r.ranked[0].name === "a" ? null : bag(r); } },
  { name: "valueOf derives cart-to-purchase and reads plain metrics", run: () => (valueOf("cart_to_purchase", { add_to_cart: 200, purchases: 30 }) === 15 && valueOf("roas", { roas: 3.2 }) === 3.2 && valueOf("cart_to_purchase", { add_to_cart: 0, purchases: 0 }) === null ? null : "wrong") },
  { name: "a hand-typed markdown table is removed from the answer, prose stays", run: () => { const t = stripMarkdownTables("Intro line.\n\n| Ad | Rate |\n|---|---|\n| a | 5% |\n| b | 9% |\n\nAfter the table."); return t.includes("Intro line.") && t.includes("After the table.") && !t.includes("|") ? null : bag(t); } },
  { name: "the paragraph that corrects itself is cut, the rest kept", run: () => { const t = removeDraftTalk("Good paragraph.\n\nWait — I need to correct the framing. Let me re-rank.\n\nAnother good one."); return t === "Good paragraph.\n\nAnother good one." ? null : bag(t); } },  { name: "figures that come from the evidence are bound; an invented one is not", run: () => { const ev = { ranked: [{ value: 8.9, carts: 1749, spend: 71100 }], baseline: 15.2 }; const ok = unboundNumbers("The ad converts 8.9% of 1,749 carts against 15.2%, on ₹71,100 spend.", ev); const bad = unboundNumbers("It converts 8.9% of 1,749 carts and cost ₹5,432 more than 777 others.", ev); return ok.length === 0 && bad.includes("5,432") && bad.includes("777") ? null : bag([ok, bad]); } },
  { name: "dates, years and small counts are not figures to bind", run: () => (unboundNumbers("Over 24 Nov – 7 Dec 2026 the top 5 ads, on 2026-12-07.", {}).length === 0 ? null : "flagged") },
  // ── figures in the prose: the writer quotes {F#} ids and the system fills in the exact value ──
  { name: "fact ids are replaced with the exact formatted values", run: () => { const f = [{ id: "F1", label: "a", text: "8.88%" }, { id: "F2", label: "b", text: "−0.4 points" }]; const r = bindFacts("It converts {F1}, {F2} against the baseline. Also {F9}.", f); return r.text === "It converts 8.88%, −0.4 points against the baseline. Also." && r.unknown[0] === "F9" ? null : bag(r); } },
  { name: "ranking facts carry the value, the gap in points and the purchases missing", run: () => { const f = factsForRanking({ metric: "cart_to_purchase", baseline: 8.9, rows_in_scope: 9, left_out_small: 4, ranked: [{ name: "CAT", value: 4.1, gap_pp: -4.8, missing_purchases: 28, carts: 590, purchases: 24, spend: 76168, cost_per_purchase: 3173, roas: 4.16 }] }, "INR"); const t = f.map((x) => x.text).join(" | "); return t.includes("8.90%") && t.includes("4.10%") && t.includes("−4.8 points") && t.includes("28") ? null : t; } },
  { name: "decision facts carry each claimed metric's change and the item's ROAS against the account's", run: () => { const f = factsForDecision({ now: { frequency: 1.65, ctr: 3.9 }, before: { frequency: 1.42, ctr: 5.1 }, claims_checked: [{ metric: "frequency", change_pct: 16.2 }, { metric: "ctr", change_pct: -23.7 }], roas_vs_account_pct: 113, fatigue: { score: 2 } }, "INR"); const t = f.map((x) => x.text).join(" | "); return t.includes("+16.2%") && t.includes("−23.7%") && t.includes("113%") ? null : t; } },
  // ── a fatigue meter under a cart-to-purchase question was noise ──
  { name: "a chart's metrics are read from its title and columns", run: () => { const a = visualMetrics({ type: "fatigue", title: "Creative fatigue meter", columns: [{ label: "Frequency" }, { label: "CTR" }, { label: "CPM" }] }); return a.has("frequency") && a.has("ctr") && a.has("cpm") ? null : bag([...a]); } },
  { name: "supporting charts about other metrics are dropped when the question names a metric", run: () => { const vs = [{ type: "creatives", title: "Your ads, by spend" , id: "a" }, { type: "fatigue", title: "Creative fatigue meter", columns: [{ label: "Frequency" }, { label: "CTR" }], id: "b" }, { type: "movers", title: "What moved most (ad)", columns: [{ label: "ROAS" }], id: "c" }, { type: "table", title: "Cart → purchase by ad", id: "d" }]; const kept = pickVisuals("creative_review", vs, ["cart_to_purchase"]).map((v) => v.id); return !kept.includes("b") && !kept.includes("c") && !kept.includes("a") && kept.includes("d") ? null : bag(kept); } },
  { name: "with no asked metric every chart stays", run: () => { const vs = [{ type: "fatigue", title: "Creative fatigue meter", id: "b" }, { type: "creatives", title: "Your ads", id: "a" }]; return pickVisuals("creative_review", vs, []).length === 2 ? null : "dropped"; } },
  // ── "Which ads inside the Interest ABO campaign have the worst cart-to-purchase rate?": 99 add to carts in the ads against 2,015 on the campaign ──
  { name: "add to carts use the preferred action type, whatever order Meta lists them in", run: () => { const entries = [{ action_type: "add_to_cart", value: "9" }, { action_type: "offsite_conversion.fb_pixel_add_to_cart", value: "9" }, { action_type: "omni_add_to_cart", value: "40" }]; return pickAnyActionValue(entries, ADD_TO_CART_TYPES) === 40 ? null : pickAnyActionValue(entries, ADD_TO_CART_TYPES); } },
  { name: "the next type is used when the preferred one is missing", run: () => (pickAnyActionValue([{ action_type: "offsite_conversion.fb_pixel_add_to_cart", value: "7" }], ADD_TO_CART_TYPES) === 7 && pickAnyActionValue([], ADD_TO_CART_TYPES) === 0 && pickAnyActionValue(null, ADD_TO_CART_TYPES) === 0 ? null : "wrong") },
  // ── "Which ads inside the Interest ABO 3 NOV campaign...": the model read the period as 1 day (99 carts) ──
  { name: "a period is read only from the question's own words", run: () => (periodFromText("worst ads in the last 7 days") === 7 && periodFromText("over the past two weeks") === 14 && periodFromText("last month") === 30 && periodFromText("last week") === 7 && periodFromText("Which ads inside the Interest ABO 3 NOV campaign have the worst rate?") === null && periodFromText("created 3 Nov") === null ? null : "wrong") },
  { name: "a scoped ranking takes its period from the words, never from a slot", run: () => (rankFrameFromText("Which ads inside the Interest ABO 3 NOV campaign have the worst cart-to-purchase rate?")?.last_n_days === null && rankFrameFromText("Which ads inside the LAL CBO campaign have the worst cart-to-purchase rate in the last 30 days?")?.last_n_days === 30 ? null : "wrong") },
  // ── the declarative skills: each file's own examples are run as tests, and its rules are sane ──
  { name: "every skill file is complete (intent, plan, brief, widgets, examples)", run: () => { for (const s of SPECS) { if (!s.id || !s.intent || !s.plan?.length || !s.answer?.brief || !s.answer?.widgets?.length || !s.examples?.length) return `${s.id} is incomplete`; if (specFor(s.intent) !== s) return `${s.id} not registered`; } return null; } },
  { name: "decide skill: its examples route to it and its counter-examples do not", run: () => { const s = specFor("entity_decision"); for (const q of s.examples) if (!DECIDE_Q.test(q)) return `does not route: ${q}`; for (const q of s.notExamples) if (DECIDE_Q.test(q)) return `wrongly routes: ${q}`; return null; } },
  { name: "rank skill: its examples route to it and its counter-examples do not", run: () => { const s = specFor("ranked_scope"); for (const q of s.examples) if (!rankFrameFromText(q)) return `does not route: ${q}`; for (const q of s.notExamples) if (rankFrameFromText(q)) return `wrongly routes: ${q}`; return null; } },
  { name: "decide skill rules: pause below the account's ROAS, scale above it, steps within the cap", run: () => { const r = specFor("entity_decision").rules; return r.pauseBelowRoasPct < 100 && r.scaleAboveRoasPct > 100 && r.scaleStepPct[1] <= specFor("entity_decision").actions.maxBudgetStepPct && r.minPurchases >= 1 ? null : bag(r); } },
  // ── top N across the account now runs on result sets: the ranked items are remembered by id for "these five" ──
  { name: "a ranking's items are remembered with their ids for the next question", run: () => { const e = entitiesFromResults([{ name: "rank_entities", args: {}, data: { level: "adset", ranked: [{ id: "11", name: "A" }, { id: "22", name: "B" }] } }]); return e?.level === "adset" && e.items.length === 2 && e.items[0].id === "11" ? null : bag(e); } },
  { name: "the top-N skill is registered for the lookup intent with a plan, brief and widgets", run: () => { const s = specFor("performance_lookup"); return s?.plan?.length === 3 && s.answer.brief.includes("Do NOT write a table") && s.answer.widgets.join() === "bars,table" ? null : bag(s && s.id); } },
];

/** Golden answers (recorded real runs): each is replayed through today's display code. A knownFailing case must still fail; when it passes, the flag is stale. */
function goldenChecks() {
  return GOLDEN.map((g) => ({ name: `golden: ${g.name}`, run: () => {
    const problems = checkReplay(replayCapture(g.capture), g.expect);
    if (g.knownFailing) return problems.length ? null : `now passes: remove knownFailing (${g.knownFailing})`;
    return problems.length ? problems.join("; ") : null;
  } }));
}

export function runChecks() {
  const all = [...CHECKS, ...goldenChecks()];
  const failures = [];
  for (const c of all) {
    let problem = null;
    try { problem = c.run(); } catch (e) { problem = `threw: ${String(e?.message || e).slice(0, 160)}`; }
    if (problem) failures.push({ check: c.name, problem });
  }
  return { passed: all.length - failures.length, total: all.length, failures };
}
