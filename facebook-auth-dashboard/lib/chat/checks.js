import { cleanDo, entityRegistry, resolveId, specFromModel } from "./actions";
import { ASK_PATTERNS, BREAKDOWN_METRICS, GRID_METRICS, LOOKUP_METRICS, STAT_SPEC, TREND_METRICS, WHY_METRICS } from "./metrics";
import GOLDEN from "./golden";
import { checkReplay, replayCapture } from "./replay";
import { decideEntity, fatigueScore, premiseCheck } from "./engine/analyzers";
import { NON_VIDEO_REFUSAL, singleVideoFit } from "../videoGoals";
import { planCompatibleCreative } from "../adCreativeClone";
import { extraDescriptionsDropped, placementCreativeParams } from "../../launch-ad/lib/launch";
import { arrangeSizes } from "../../launch-ad/lib/sizes";
import { rankCandidates, decide, pickCandidate, quoteNames } from "./catalog";
import { SPECS, specFor } from "./skillspec";
import { confidentRoute, SPLIT_Q } from "./engine/guards";
import { SKILLS as ORCH_SKILLS, SKILL_IDS as ORCH_IDS, describeSkills, playbooksFor } from "./skills";
import { LOOKUP_DEFS } from "./lookupTools";
import { TOOL_DEFS as ORCH_TOOL_DEFS, distinctLabels } from "./tools";
import { RUBRICS, QUESTIONS, scoreAnswer } from "./testkit/usefulness";
import { skillMatches } from "./engine/matchers";
import { CONTEXT_CORPUS, ORDER_CORPUS, PERIOD_CORPUS, ROUTING_CORPUS } from "./routingCorpus";
import { rankRows, valueOf } from "./resultset";
import { ADD_TO_CART_TYPES, pickAnyActionValue } from "../insightsMetrics";
import { buildProvenance, periodsOf } from "./engine/provenance";
import { bindFacts, factsForAccount, factsForCount, factsForLanding, factsForRanking, factsForDecision } from "./engine/facts";
import { pickVisuals, visualMetrics } from "./engine/gist";
import { CART_LEAK_Q, countFrameFromText, metaQuestion, landingFrameFromText, periodArgs, accountScalarFrame, contextShift, shapeOnly, ACCOUNT_WORDS, datesFromText, periodFromText, unboundNumbers, rankFrameFromText, stripMarkdownTables, removeDraftTalk, DECIDE_Q, claimsFromText, mentionsFromText, draftTalk, nameHas, rankCartCohorts, EVENT_Q, claimIssues, contractIssues, createdIn, entitiesFromResults, entityColumns, fitEvidence, frameOf, inheritFrame, lookupFromText, matchEntities, metricsAsked, scenarioMove, refersBack, routeOverride, softenClaims, strongRefersBack, takeCount } from "./engine/guards";
import { sanitizeModules } from "./engine/plan";
import { cleanSlots, fixLookupMetric, fixLookupOrder } from "./engine/understand";
import { buildGist } from "./engine/gist";
import { splitCells } from "./mdCells";
import { dropUnansweredQuestions } from "./turns";
import { recommend } from "../../launch-ad/lib/product-presets";
import { sketchOf, leaf, and, or, not, estimateExpression, activeFilters } from "../audience/estimate";
import { buildConditions, audienceFullName, audienceDescription, pipelineBody } from "../audience/conditions";
import { mergeProductInsights, withRatios, productSetRequest } from "../../launch-ad/lib/product-sets";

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
  { name: "every skill file is complete (intent, plan, brief, widgets, examples)", run: () => { for (const s of SPECS) { if (!s.id || !s.intent || !s.plan?.length || !s.answer?.brief || !Array.isArray(s.answer?.widgets) || !s.examples?.length) return `${s.id} is incomplete`; if (specFor(s.intent) !== s) return `${s.id} not registered`; } return null; } },
  { name: "decide skill: its examples route to it and its counter-examples do not", run: () => { const s = specFor("entity_decision"); for (const q of s.examples) if (!DECIDE_Q.test(q)) return `does not route: ${q}`; for (const q of s.notExamples) if (DECIDE_Q.test(q)) return `wrongly routes: ${q}`; return null; } },
  { name: "rank skill: its examples route to it and its counter-examples do not", run: () => { const s = specFor("ranked_scope"); for (const q of s.examples) if (!rankFrameFromText(q)) return `does not route: ${q}`; for (const q of s.notExamples) if (rankFrameFromText(q)) return `wrongly routes: ${q}`; return null; } },
  { name: "decide skill rules: pause below the account's ROAS, scale above it, steps within the cap", run: () => { const r = specFor("entity_decision").rules; return r.pauseBelowRoasPct < 100 && r.scaleAboveRoasPct > 100 && r.scaleStepPct[1] <= specFor("entity_decision").actions.maxBudgetStepPct && r.minPurchases >= 1 ? null : bag(r); } },
  // ── top N across the account now runs on result sets: the ranked items are remembered by id for "these five" ──
  { name: "a ranking's items are remembered with their ids for the next question", run: () => { const e = entitiesFromResults([{ name: "rank_entities", args: {}, data: { level: "adset", ranked: [{ id: "11", name: "A" }, { id: "22", name: "B" }] } }]); return e?.level === "adset" && e.items.length === 2 && e.items[0].id === "11" ? null : bag(e); } },
  { name: "the top-N skill is registered for the lookup intent with a plan, brief and widgets", run: () => { const s = specFor("performance_lookup"); return s?.plan?.length === 3 && s.answer.brief.includes("Do NOT write a table") && s.answer.widgets.join() === "bars,table" ? null : bag(s && s.id); } },
  // ── "What is the account-level blended cost per purchase and ROAS for 1-7 Dec 2026?" got a ranking of five campaigns and the top campaign's figure as the headline ──
  { name: "a date range written in the question is read", run: () => { const a = datesFromText("blended CPA for 1–7 Dec 2026", "2026-12-08"); const b = datesFromText("from 24 Nov to 7 Dec", "2026-12-08"); const c = datesFromText("between 28 Nov 2025 and 3 Dec 2025", "2026-12-08"); return a?.since === "2026-12-01" && a.until === "2026-12-07" && b?.since === "2026-11-24" && b.until === "2026-12-07" && c?.since === "2025-11-28" && c?.until === "2025-12-03" ? null : bag([a, b, c]); } },
  { name: "a question for the account's own numbers is read: the metrics and the dates", run: () => { const f = accountScalarFrame("What is the account-level blended cost per purchase and ROAS for 1-7 Dec 2026?", "2026-12-08"); return f && f.metrics.includes("cost_per_purchase") && f.metrics.includes("roas") && f.since === "2026-12-01" && f.until === "2026-12-07" ? null : bag(f); } },
  { name: "'How is my account doing over the last 7 days?' is an account review, 'How did the account do yesterday?' stays two headline numbers", run: () => { const week = accountScalarFrame("How is my account doing over the last 7 days?", "2026-12-14"); const day = accountScalarFrame("How did the account do yesterday?", "2026-12-14"); return week === null && day && day.metrics.includes("roas") ? null : bag({ week, day }); } },
  { name: "the usefulness scorer flags a thin status answer (two numbers) and passes a full one", run: () => { const thin = "Over 2026-12-07 to 2026-12-13, the account spent ₹38,90,819 at a ROAS of 2.37x, with spend down −10.1% and ROAS down −4% versus 2026-11-30 to 2026-12-06."; const full = "Spend was ₹38,90,819 (down 10.1% from ₹43,26,510) and ROAS 2.37x from 2.47x. Purchases 2,610 from 2,905, cost per purchase ₹1,490, AOV ₹3,540, CTR 1.4%, CPM ₹212, frequency 1.9. The drop is mostly **Combos AOV Push**, which lost 0.4x of ROAS because cart to checkout fell to 35%. Cut the spend on **Partnership With Codes** first and test a new hook on Combos this week. Meanwhile the cheapest purchases still come from the lookalike ad sets, so shift budget there if the cart rate does not recover by Friday, and check the checkout page speed on mobile today."; return !scoreAnswer(thin, RUBRICS.status).ok && scoreAnswer(full, RUBRICS.status).ok && QUESTIONS.length >= 30 ? null : bag({ thin: scoreAnswer(thin, RUBRICS.status), full: scoreAnswer(full, RUBRICS.status) }); } },
  { name: "a creative-format question is not read as a ranking of ads, and a single metric brings its context", run: () => { const m = skillMatches("Which creative format is working best, video, static or carousel?", "2026-12-14"); const f = accountScalarFrame("What was my ROAS last week?", "2026-12-14"); return m.length === 0 && f?.metrics.length === 1 && f.context?.includes("spend") ? null : bag({ m, f }); } },
  { name: "a retargeting-vs-prospecting question is not read as a ranking of campaigns", run: () => { const qs = ["How much of my revenue comes from retargeting vs prospecting campaigns?", "What share of my spend goes to retargeting?", "cold vs warm audiences: where does the revenue come from?", "can you list all the retargeting campaign ?"]; const bad = qs.filter((q) => skillMatches(q, "2026-12-14").length || confidentRoute(q, { today: "2026-12-14" })); return bad.length ? bag(bad) : null; } },
  { name: "a plain list of active campaigns is not a split question", run: () => (SPLIT_Q.test("can you list the active campaigns?") || SPLIT_Q.test("show me my top 5 ads by purchases") ? bag("claimed") : null) },
  { name: "a question whose answer failed is not carried into the next turn", run: () => { const rows = [{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }, { role: "user", content: "q2 (failed)" }, { role: "user", content: "q3" }]; const kept = dropUnansweredQuestions(rows).map((r) => r.content).join(); return kept === "q1,a1" ? null : bag(kept); } },
  { name: "long campaign names that share words get short labels that still differ", run: () => { const n = ["SR1503_Shesha_All Products_2026_Sales_AO_A+_India_28_April_Creative Testing ABO_9 NOV", "SR1503_Shesha_All Products_2026_A+_Sales_AO_India_CPP_Open_13_Dec_2026_Regional", "SR1503_Shesha_All Products_2026_A+_Sales_AO_India_CPP_Open_17_Dec_2025_Product Specific_CORE", "SR1503_Shesha_All Products_2026_A+_Sales_AO_India_CPP_Custom Data_26_Dec_2025_Retargeting_CORE", "SR1503_Shesha_All Products_2026_A+_Sales_AO_India_CPP_Open_22_Nov_2025_Partnership_CORE"]; const f = distinctLabels(n, 36); const l = n.map(f); return new Set(l).size === 5 && l.every((x) => x.length <= 38 && !/^SR1503|^A\+_Sales/.test(x)) && /Regional/.test(l[1]) && /Retargeting/.test(l[3]) && /Partnership/.test(l[4]) ? null : bag(l); } },
  { name: "product sets: recommendations pick the right products and need enough evidence", run: () => {
    const mk = (id, spend, impressions, clicks, purchases, revenue) => withRatios({ id, retailerId: id, name: id, image: "", price: "", availability: "", url: "", spend, impressions, clicks, purchases, revenue });
    const rows = [mk("A", 5000, 100000, 900, 40, 20000), mk("B", 9000, 120000, 700, 25, 18000), mk("C", 300, 5000, 4, 2, 3000), mk("D", 4000, 90000, 800, 0, 0), mk("E", 6000, 80000, 500, 45, 30000)];
    const ids = (k, n) => recommend(rows, k, n).map((r) => r.id).join();
    const bad = [];
    if (ids("best_sellers", 2) !== "E,A") bad.push("best_sellers " + ids("best_sellers", 2));
    if (ids("most_spent", 2) !== "B,E") bad.push("most_spent " + ids("most_spent", 2));
    if (ids("highest_converting", 3) !== "E,A,B") bad.push("highest_converting " + ids("highest_converting", 3) + " (C has too few clicks, D no purchases)");
    if (ids("best_roas", 2) !== "E,A") bad.push("best_roas " + ids("best_roas", 2));
    return bad.length ? bag(bad) : null; } },
  { name: "audience estimate: sketches give exact answers for small sets and close ones for big sets, with set maths (and / or / not)", run: () => {
    // made-up people 0..N-1 spread over the 64-bit hash space with a fixed mixer, so the test needs no data
    const mix = (i) => { let x = BigInt(i) * 0x9E3779B97F4A7C15n % (1n << 64n); x ^= x >> 29n; x = x * 0xBF58476D1CE4E5B9n % (1n << 64n); x ^= x >> 32n; return x % (1n << 64n); };
    const N = 200000, K = 4096, bad = [];
    const h = (i) => mix(i);
    const A = [], B = [], C = []; // A = even people, B = multiples of 3, C = under 1,000 (small: held in full)
    for (let i = 0; i < N; i++) { if (i % 2 === 0) A.push(h(i)); if (i % 3 === 0) B.push(h(i)); if (i < 1000) C.push(h(i)); }
    const a = leaf(sketchOf(A, K)), b = leaf(sketchOf(B, K)), c = leaf(sketchOf(C, K));
    const near = (got, want, tol, label) => { if (Math.abs(got - want) > want * tol) bad.push(`${label}: got ${got}, want ${want}`); };
    near(estimateExpression(and(a, b)).estimate, Math.ceil(N / 6), 0.12, "A and B");         // multiples of 6
    near(estimateExpression(or(a, b)).estimate, Math.ceil(N / 2) + Math.ceil(N / 3) - Math.ceil(N / 6), 0.08, "A or B");
    near(estimateExpression(and(a, not(b))).estimate, Math.ceil(N / 2) - Math.ceil(N / 6), 0.1, "A not B");
    const small = estimateExpression(and(c, leaf(sketchOf(A, K))));                           // a small set crossed with a big one leaves few sample points: noisy, so only the range has to hold the truth (500)
    if (small.low > 500 || small.high < 500) bad.push(`small and A: range ${small.low}-${small.high} misses 500`);
    if (!estimateExpression(c).exact || estimateExpression(c).estimate !== 1000) bad.push("a set smaller than K must be exact");
    if (estimateExpression(and(a, b)).low > Math.ceil(N / 6) || estimateExpression(and(a, b)).high < Math.ceil(N / 6)) bad.push("the range must contain the truth here");
    return bad.length ? bag(bad) : null; } },
  { name: "audience conditions: the text sent to the pipeline is built only from known values, in the pipeline's syntax", run: () => {
    const manifest = {
      filters: { gender: { values: { "0": "u", "1": "m", "2": "f" } }, high_value_shopper: { values: { "0": "n", "1": "y" } }, prepaid_affinity: { values: { "0": "n", "1": "y" } }, frequent_shoppers: { values: { "0": "n", "1": "y" } }, rto_risk: { values: { low: "l", med: "m", high: "h" } } },
      sketches: [{ kind: "category", lvl: "l3", cat: "honey" }, { kind: "category", lvl: "l3", cat: "coffee_&_tea" }, { kind: "category", lvl: "l2", cat: "skin_care" }, { kind: "category", lvl: "l3", cat: "x'; drop" }],
    };
    const bad = [];
    const one = buildConditions({ categories: [{ lvl: "l3", cat: "honey" }] }, manifest).conditions;
    if (one !== "l1rfm.value:l3_cat='honey'") bad.push("one category: " + one);
    const many = buildConditions({ categories: [{ lvl: "l3", cat: "honey" }, { lvl: "l3", cat: "coffee_&_tea" }, { lvl: "l2", cat: "skin_care" }], high_value_shopper: ["1"], prepaid_affinity: ["1"], rto_risk: ["low"], frequent_shoppers: ["1"], gender: ["1"] }, manifest).conditions;
    const want = "(l1rfm.value:l3_cat='honey' or l1rfm.value:l3_cat='coffee_&_tea' or l1rfm.value:l2_cat='skin_care') AND high_value_shopper = 1 AND prepaid_affinity = 1 AND rto_risk = 'low' AND frequent_shoppers = 1 AND gender = '1'";
    if (many !== want) bad.push("sample 2: " + many);
    const any = buildConditions({ rto_risk: ["low", "med"], gender: ["1", "2"] }, manifest).conditions;
    if (any !== "(rto_risk = 'low' or rto_risk = 'med') AND (gender = '1' or gender = '2')") bad.push("any-of: " + any);
    if (buildConditions({ categories: [{ lvl: "l3", cat: "nope" }] }, manifest).problems.length !== 1) bad.push("unknown category accepted");
    if (!buildConditions({ categories: [{ lvl: "l3", cat: "x'; drop" }] }, manifest).problems.length) bad.push("a quote got into a condition");
    if (!buildConditions({}, manifest).problems.length) bad.push("an empty audience (everyone) must be refused");
    if (buildConditions({ gender: ["0", "1", "2"] }, manifest).conditions !== "") bad.push("a filter allowing every value is no filter");
    if (audienceFullName("Shesha 1", "  Healthy   food ") !== "SR - Shesha 1 - Healthy food") bad.push("name " + audienceFullName("Shesha 1", " Healthy   food "));
    if (!/^Audience - \d{1,2} [A-Z][a-z]+ \d{4}$/.test(audienceDescription(new Date("2026-12-15T10:00:00Z")))) bad.push("description " + audienceDescription(new Date("2026-12-15T10:00:00Z")));
    const body = pipelineBody({ conditions: "c", accessToken: "T", audienceName: "n", accountId: "act_959794116832864", description: "d" });
    if (body.ad_account_id !== 959794116832864 || JSON.stringify(body.column_list) !== '["ENC_PHONE","CUSTOMER_EMAIL_NON_MD5"]') bad.push("pipeline body " + JSON.stringify(body));
    return bad.length ? bag(bad) : null; } },
  { name: "audience estimate: filters that allow every value (or none) are not filters", run: () => {
    const manifest = { filters: { gender: { values: { "0": "u", "1": "m", "2": "f" } }, high_value_shopper: { values: { "0": "n", "1": "y" } }, prepaid_affinity: { values: { "0": "n", "1": "y" } }, frequent_shoppers: { values: { "0": "n", "1": "y" } }, rto_risk: { values: { low: "l", med: "m", high: "h" } } } };
    const got = activeFilters({ gender: ["1", "2", "0"], high_value_shopper: ["1"], rto_risk: [], prepaid_affinity: ["1", "9"] }, manifest);
    return JSON.stringify(got) === JSON.stringify({ high_value_shopper: ["1"], prepaid_affinity: ["1"] }) ? null : bag(JSON.stringify(got)); } },
  { name: "product sets: breakdown rows are summed per product and non-product ids are left out", run: () => {
    const m = mergeProductInsights([{ product_id: "SKU1", spend: "10", impressions: "100", clicks: "5", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "400" }] }, { product_id: "SKU1", spend: "5", impressions: "50", clicks: "1" }, { product_id: "7324425117684661, Face Pack", spend: "7" }, { product_id: "7324425117684661,", spend: "3" }]);
    const a = m.get("SKU1"); const b = m.get("7324425117684661"); return m.size === 2 && b && b.spend === 10 && b.name === "Face Pack" && a.spend === 15 && a.impressions === 150 && a.clicks === 6 && a.purchases === 2 && a.revenue === 400 ? null : bag(JSON.stringify([...m])); } },
  { name: "product sets: a product set request is validated and built from retailer ids", run: () => {
    const ok = productSetRequest({ name: " Best sellers ", retailerIds: ["A", "B", "A", ""] });
    const fails = [{ name: "", retailerIds: ["A"] }, { name: "x", retailerIds: [] }, { name: "x".repeat(101), retailerIds: ["A"] }].filter((a) => { try { productSetRequest(a); return true; } catch { return false; } });
    return ok.name === "Best sellers" && JSON.stringify(ok.filter) === JSON.stringify({ retailer_id: { is_any: ["A", "B"] } }) && !fails.length ? null : bag(JSON.stringify([ok, fails])); } },
  { name: "orchestrator: every skill says when it is for and how to do it; the orchestrator is told all of them", run: () => { const bad = ORCH_IDS.filter((id) => !ORCH_SKILLS[id].when || !ORCH_SKILLS[id].playbook || !ORCH_SKILLS[id].plan?.length); const d = describeSkills(); const missing = ORCH_IDS.filter((id) => !d.includes(`- ${id}:`)); return !bad.length && !missing.length && ORCH_IDS.length >= 14 ? null : bag({ bad, missing, n: ORCH_IDS.length }); } },
  { name: "orchestrator: every skill uses the same tool belt and no tool name is defined twice", run: () => { const names = [...ORCH_TOOL_DEFS, ...LOOKUP_DEFS].map((d) => d.function.name); const dup = names.filter((n, i) => names.indexOf(n) !== i); const need = ["get_audience_split", "get_format_breakdown", "get_entity_metrics", "find_campaigns", "find_adsets", "find_ads", "app_read", "list_audiences", "meta_api_read"].filter((n) => !names.includes(n)); return !dup.length && !need.length ? null : bag({ dup, need }); } },
  { name: "'What was my ROAS last week?' is a plain number for the account", run: () => { const f = accountScalarFrame("What was my ROAS last week?", "2026-12-08"); return f?.metrics[0] === "roas" && f.last_n_days === 7 ? null : bag(f); } },
  { name: "rankings, reasons, explanations, trends and named items are not plain numbers", run: () => { for (const q of ["Which campaign has the best ROAS?", "Why did my ROAS drop last week?", "What does ROAS mean?", "Show me my top 5 ad sets by spend", "What is the ROAS trend for iPhone over the last 30 days?", "What is the ROAS of the Interest ABO campaign?", "Should I pause the LAL campaign given its ROAS?"]) if (accountScalarFrame(q, "2026-12-08")) return `matched: ${q}`; return null; } },
  { name: "the account's numbers become facts with the change against the period before", run: () => { const f = factsForAccount({ period: { since: "2026-12-01", until: "2026-12-07" }, previous_period: { since: "2026-11-24", until: "2026-11-30" }, spend: 98000, metrics: [{ id: "cost_per_purchase", label: "Cost per purchase", now: 448, before: 410, change_pct: 9.3 }, { id: "roas", label: "ROAS", now: 3.6, before: 3.8, change_pct: -5.3 }] }, "INR").map((x) => x.text).join(" | "); return f.includes("₹448") && f.includes("+9.3%") && f.includes("3.60x") && f.includes("−5.3%") ? null : f; } },
  { name: "the card for an account question is the account's own first metric, not a campaign", run: () => { const g = buildGist({ intent: "account_metrics", headline: "x", run: { question: "What is the account-level blended cost per purchase and ROAS for 1-7 Dec 2026?", slots: {}, results: [{ name: "get_account_metrics", args: {}, data: { period: { since: "2026-12-01", until: "2026-12-07" }, metrics: [{ id: "cost_per_purchase", label: "Cost per purchase", now: 448, before: 410, change_pct: 9.3 }, { id: "roas", label: "ROAS", now: 3.6, before: 3.8, change_pct: -5.3 }] } }], items: [{}], gaps: [], computed: {}, ledger: [], intent: "account_metrics" }, visuals: [{ id: "v1", type: "kpis", title: "Account, 2026-12-01 to 2026-12-07 against 2026-11-24 to 2026-11-30", items: [] }, { id: "v2", type: "bars", title: "Campaigns ranked by cost per purchase", items: [] }], account: "A", currency: "INR" }); return g.verdict.stat?.label === "Cost per purchase" && g.items.length === 1 && g.items[0].type === "kpis" ? null : `${g.verdict.stat?.label} / ${g.items.map((v) => v.type)}`; } },
  // ── campaign question, then "How did the blended cost per purchase move versus the previous week?": answered about the five campaigns of the turn before ──
  { name: "'the previous week' is a period, not the previous answer", run: () => (refersBack("How did the blended cost per purchase move versus the previous week?") || refersBack("compare with the previous period") || refersBack("and the previous month?") ? "matched" : null) },
  { name: "real pointers at the last answer are still pointers", run: () => (refersBack("Which campaigns are these five ad sets sitting inside?") && refersBack("how are the previous campaigns doing") && refersBack("what about the first one?") ? null : "not recognised") },
  { name: "a question that says 'account' or 'blended' leaves the last answer's items behind", run: () => (!refersBack("What is the blended cost per purchase of them for the account?") && refersBack("What is the blended cost per purchase of these five campaigns?") ? null : "wrong") },
  { name: "the move of the blended number against the previous week is an account question", run: () => { const f = accountScalarFrame("How did the blended cost per purchase move versus the previous week?", "2026-12-08"); return f?.metrics[0] === "cost_per_purchase" && f.last_n_days === 7 ? null : bag(f); } },
  { name: "a device comparison is not an account number question", run: () => (accountScalarFrame("What is the overall ROAS on iPhone versus Android?", "2026-12-08") === null ? null : "matched") },
  { name: "an account question does not inherit the campaign level of the last answer", run: () => { const r = inheritFrame("and what is the overall cost per purchase?", { intent: "performance_lookup", slots: { metric: "cost_per_purchase", level: "campaign" } }, { intent: "performance_lookup", slots: { level: "campaign", metric: "spend", last_n_days: 7 } }); return r.slots.level === "campaign" && !r.inherited.some((x) => /level/.test(x)) ? null : bag(r); } },
  { name: "the account words are a registered list", run: () => (ACCOUNT_WORDS.test("blended") && ACCOUNT_WORDS.test("account-level") && !ACCOUNT_WORDS.test("which campaign") ? null : "wrong") },
  // ── context switching: every turn decides whether it continues the last topic or moves to another ──
  { name: "context: with nothing earlier, a question is fresh", run: () => (contextShift("Which campaigns spend the most?", {}).mode === "fresh" ? null : "wrong") },
  { name: "context: a pointer at the last answer's items continues", run: () => { const c = contextShift("Which campaigns are these five ad sets sitting inside?", { lastEntities: { level: "adset", items: [{ name: "A" }] } }); return c.mode === "continue" && c.carry ? null : bag(c); } },
  { name: "context: the account after campaigns is a switch that still keeps the question's shape", run: () => { const c = contextShift("and what is it for the whole account?", { lastFrame: { slots: { metric: "roas" } }, lastEntities: { level: "campaign", items: [{ name: "A" }] } }); return c.mode === "switch" && !c.carry && c.shape && c.switched[0] === "the whole account" ? null : bag(c); } },
  { name: "context: 'blended ... versus the previous week' after campaigns is a switch", run: () => { const c = contextShift("How did the blended cost per purchase move versus the previous week?", { lastEntities: { level: "campaign", items: [{ name: "A" }] } }); return c.mode === "switch" && !c.carry ? null : bag(c); } },
  { name: "context: another level than the last answer's is a switch", run: () => { const c = contextShift("Which ads have the worst CTR?", { lastEntities: { level: "campaign", items: [{ name: "A" }] } }); return c.mode === "switch" && c.switched[0].startsWith("ads") ? null : bag(c); } },
  { name: "context: a named item that was not in the last answer is a switch", run: () => { const c = contextShift("How is prs_Jackets_pre_ces_CAT_cee_3Nov doing?", { lastEntities: { level: "campaign", items: [{ name: "SR1201_Interest" }] } }); return c.mode === "switch" && c.switched.includes("a different named item") ? null : bag(c); } },
  { name: "context: 'and what about CTR?' continues", run: () => (contextShift("and what about CTR?", { lastFrame: { slots: { metric: "roas", level: "campaign" } } }).mode === "continue" ? null : "wrong") },
  { name: "context: a full new question stands on its own", run: () => (contextShift("Which creatives have the worst frequency this month?", { lastFrame: { slots: { metric: "roas", level: "ad" } } }).mode === "fresh" ? null : "wrong") },
  { name: "context: a scope switch carries the metric and period, never the level", run: () => { const f = shapeOnly({ intent: "performance_lookup", slots: { metric: "roas", level: "adset", last_n_days: 7, name_contains: "x" } }); return bag(f.slots) === bag({ metric: "roas", last_n_days: 7 }) ? null : bag(f); } },
  { name: "context: 'and for the whole account?' takes the last question's metric and period", run: () => { const f = accountScalarFrame("and for the whole account?", "2026-12-08", { slots: { metric: "cost_per_purchase", last_n_days: 14, level: "campaign" } }); return f?.metrics[0] === "cost_per_purchase" && f.last_n_days === 14 ? null : bag(f); } },
  // ── "...for the week of 17-23 Nov?" then "Which campaign had the lowest cost per purchase that week?": answered for 2-8 Dec, highest first ──
  { name: "the account-numbers answer leaves its period behind for the next question", run: () => { const f = frameOf({ intent: "account_metrics", slots: { metrics: ["cost_per_purchase"], since: "2026-11-17", until: "2026-11-23" } }); return f?.slots.since === "2026-11-17" && f.slots.until === "2026-11-23" && f.slots.metric === "cost_per_purchase" ? null : bag(f); } },
  { name: "'that week' carries the earlier answer's dates into a lookup", run: () => { const r = inheritFrame("Which campaign had the lowest cost per purchase that week?", { intent: "performance_lookup", slots: { level: "campaign", metric: "cost_per_purchase", order: "bottom" } }, { intent: "account_metrics", slots: { metric: "cost_per_purchase", since: "2026-11-17", until: "2026-11-23" } }); return r.slots.since === "2026-11-17" && r.slots.until === "2026-11-23" ? null : bag(r); } },
  { name: "a skill works on the carried dates, not on 'last 7 days'", run: () => (bag(periodArgs({ since: "2026-11-17", until: "2026-11-23", last_n_days: 7 })) === bag({ since: "2026-11-17", until: "2026-11-23" }) && bag(periodArgs({ last_n_days: 14 })) === bag({ last_n_days: 14 }) && bag(periodArgs({})) === bag({ last_n_days: 7 }) && bag(periodArgs({ since: "2026-11-17" })) === bag({ last_n_days: 7 }) ? null : "wrong") },
  { name: "'lowest cost per purchase' ranks the smallest value first", run: () => { const a = fixLookupOrder("Which campaign had the lowest cost per purchase that week?", { metric: "cost_per_purchase", order: "top" }); const b = fixLookupOrder("Which campaign has the best CPA?", { metric: "cost_per_purchase", order: "top" }); const c = fixLookupOrder("Which campaign has the best ROAS?", { metric: "roas", order: "bottom" }); const d = fixLookupOrder("Which ad set has the highest CPM?", { metric: "cpm", order: "bottom" }); return a.order === "bottom" && b.order === "bottom" && c.order === "top" && d.order === "top" ? null : bag([a, b, c, d]); } },
  { name: "a ranking question with no end named keeps the model's order", run: () => (fixLookupOrder("Show me campaigns by spend", { metric: "spend", order: "top" }).order === "top" ? null : "changed") },
  // ── "where does my most ads land on?" was answered with placements (Instagram Reels, Feed...) instead of the pages the ads send people to ──
  { name: "'where does my most ads land on' is about landing pages, ranked by number of ads", run: () => { const f = landingFrameFromText("where does my most ads land on?", "2026-12-09"); return f?.orderBy === "ads" ? null : bag(f); } },
  { name: "landing page and URL questions are landing page questions", run: () => (landingFrameFromText("Which landing pages do my ads send traffic to?", "2026-12-09") && landingFrameFromText("What URLs do my campaigns point to?", "2026-12-09") && landingFrameFromText("Which landing page gets the most spend?", "2026-12-09")?.orderBy === "spend" && landingFrameFromText("which landing page has the best ROAS for my ads", "2026-12-09")?.orderBy === "roas" ? null : "not recognised") },
  { name: "placement questions, audits and explanations are not landing page questions", run: () => { for (const q of ["Which placement do my ads show in most?", "Where do my ads appear on Instagram?", "Audit my landing page", "Why is my landing page converting badly?", "What does landing page mean?", "Which ads have the best ROAS?"]) if (landingFrameFromText(q, "2026-12-09")) return `matched: ${q}`; return null; } },
  { name: "landing page facts carry the address, the ads, the spend and the traced share", run: () => { const f = factsForLanding({ coverage: { ads_read: 40, spend_traced_to_a_page_pct: 82, catalog_ads_without_a_single_page: 5, ads_whose_page_could_not_be_resolved: 3 }, pages: [{ url: "https://thestudiobagru.com/collections/jackets", label: "Jackets collection", ads: 14, spend: 52000, share_of_traced_spend_pct: 38.5, purchases: 160, roas: 3.9 }] }, "INR").map((x) => x.text).join(" | "); return f.includes("thestudiobagru.com/collections/jackets") && f.includes("14") && f.includes("38.5%") && f.includes("82%") ? null : f; } },
  // ── the routing bank: every labelled question must be claimed by exactly the skill it is labelled with (null = by none) ──
  { name: "routing corpus: every question goes to its labelled skill and to no other", run: () => {
    const bad = [];
    for (const c of ROUTING_CORPUS) {
      const got = skillMatches(c.q, "2026-12-09").map((m) => m.id);
      const ok = c.expect === null ? got.length === 0 : got.length === 1 && got[0] === c.expect;
      if (!ok) bad.push(`"${c.q.slice(0, 70)}" expected ${c.expect || "none"}, got ${got.join("+") || "none"}`);
    }
    return bad.length ? `${bad.length} of ${ROUTING_CORPUS.length}: ${bad.slice(0, 6).join(" || ")}` : null;
  } },
  { name: "names typed without 'campaign' or 'ad set' are quoted so they are read as names", run: () => {
    const items = [{ name: "Combos_ AOV Push" }, { name: "Red Sandalwood" }, { name: "Samapati_10 sept" }, { name: "TEST-BOF-Purchase-S3-20261203" }];
    const cases = [
      ["Compare Combos_ AOV Push and Red Sandalwood", 'Compare "Combos_ AOV Push" and "Red Sandalwood"'],
      ["How is Samapati_10 sept doing?", 'How is "Samapati_10 sept" doing?'],
      ["how is combos aov push doing", 'how is "combos aov push" doing'],
      ["Should I scale the Red Sandalwood campaign?", "Should I scale the Red Sandalwood campaign?"],
      ["What was my ROAS last week?", "What was my ROAS last week?"],
      ["red sandalwoods are nice", "red sandalwoods are nice"],
    ];
    const bad = cases.filter(([q, want]) => quoteNames(items, q) !== want).map(([q, want]) => `${q} -> ${quoteNames(items, q)} (wanted ${want})`);
    return bad.length ? bad.join(" || ") : null;
  } },
  { name: "Hinglish metric phrases are plain account numbers, a budget question is not", run: () => {
    const yes = ["pichle 7 din ka roas", "kal ka spend", "aaj ka spend", "pichle hafte ka cpa batao", "mera roas kya hai"];
    const no = ["What is the budget of Combos_ AOV Push?"];
    const bad = [...yes.filter((q) => !accountScalarFrame(q, "2026-12-09")), ...no.filter((q) => accountScalarFrame(q, "2026-12-09"))];
    return bad.length ? `wrong: ${bad.join(" | ")}` : null;
  } },
  { name: "Meta's video-only refusals (ad set goal and campaign objective) are both recognised", run: () => {
    const yes = ["Non-video post is not valid for Video Views performance goal (code 100, subcode 1815503)", "Invalid parameter \u2014 Ad format must be single video \u2014 If an ad campaign objective is \"video views\", the ad format must be \"single video\". \u2014 (code 100, subcode 1885873, trace AFa)"];
    const no = ["Creative and objective mismatch (1815159)", "Invalid parameter"];
    const bad = [...yes.filter((m) => !NON_VIDEO_REFUSAL.test(m)), ...no.filter((m) => NON_VIDEO_REFUSAL.test(m))];
    return bad.length ? `wrong: ${bad.join(" | ")}` : null;
  } },
  { name: "which creatives fit a single-video-only destination", run: () => {
    const cases = [
      [{ object_story_spec: { video_data: {} } }, true], [{ video_id: "1" }, true], [{ asset_feed_spec: { videos: [{}], images: [] } }, true],
      [{ asset_feed_spec: { videos: [{}, {}], images: [] } }, false], [{ asset_feed_spec: { videos: [{}], images: [{}] } }, false], [{ object_story_spec: { link_data: {} } }, false],
      [{ object_type: "SHARE", object_story_spec: { page_id: "1" }, asset_feed_spec: { videos: [{}, {}], images: [] } }, false], [{}, null],
    ];
    const bad = cases.filter(([c, want]) => singleVideoFit(c).fits !== want).map(([c, want]) => `${JSON.stringify(c)} wanted ${want}`);
    return bad.length ? bad.join(" | ") : null;
  } },
  { name: "a flexible ad with 2 videos can be rebuilt as one single-video ad (first video, first text, headline, button, link)", run: () => {
    const src = { object_story_spec: { page_id: "1", instagram_user_id: "2" }, url_tags: "utm_source=x", asset_feed_spec: { videos: [{ video_id: "v1", thumbnail_url: "https://t/1.jpg" }, { video_id: "v2", thumbnail_url: "https://t/2.jpg" }], bodies: [{ text: "Body" }], titles: [{ text: "Title" }], descriptions: [{ text: "Desc" }], link_urls: [{ website_url: "https://shop.example/p" }], call_to_action_types: ["SHOP_NOW"] } };
    const plan = planCompatibleCreative(src, "Ad - Copy");
    const v = plan?.payload?.object_story_spec?.video_data;
    return plan?.kind === "video" && v?.video_id === "v1" && v?.message === "Body" && v?.title === "Title" && v?.call_to_action?.type === "SHOP_NOW" && v?.call_to_action?.value?.link === "https://shop.example/p" && plan.payload.url_tags === "utm_source=x" ? null : JSON.stringify(plan).slice(0, 300);
  } },
  { name: "Bulk Launch: several text versions with separate Stories/Reels media share one label that both placement rules name", run: () => {
    const form = { ad: { kind: "UPLOAD", name: "Ad", message: "Text 1", headline: "Head 1", description: "", extraTexts: [{ message: "Text 2", headline: "Head 2", description: "" }, { message: "Text 3", headline: "Head 3", description: "" }], ratio: "1:1", storyRatio: "9:16", videoId: "v1", imageHash: "h1", storyVideoId: "v2", storyImageHash: "h2", link: "https://x.example", cta: "SHOP_NOW", pageId: "p", urlTags: {} }, adset: { name: "Set", placement: "AUTO", platforms: [] } };
    form.ad.extraTexts[0].description = "D2"; form.ad.extraTexts[1].description = "D3"; form.ad.description = "D1";
    const f = placementCreativeParams(form, true).asset_feed_spec;
    if (f.descriptions.length !== 1 || f.descriptions[0].text !== "D1" || f.asset_customization_rules.some((r) => r.description_label) || !extraDescriptionsDropped(form)) return `descriptions: ${JSON.stringify(f.descriptions)}`;
    const labelled = (items, name) => items.length === 3 && items.every((x) => (x.adlabels || []).some((l) => l.name === name));
    const rulesNameThem = f.asset_customization_rules.length === 2 && f.asset_customization_rules.every((r) => r.body_label?.name === "text_versions" && r.title_label?.name === "headline_versions");
    const base = f.asset_customization_rules.find((r) => r.priority === 2);
    if (!base || base.customization_spec.publisher_platforms || base.customization_spec.facebook_positions) return `the catch-all rule must have no placement list: ${JSON.stringify(base?.customization_spec)}`;
    const single = placementCreativeParams(form, false).asset_feed_spec;
    const singleOk = single.bodies.length === 1 && !single.bodies[0].adlabels && single.asset_customization_rules.every((r) => !r.body_label && !r.title_label);
    return labelled(f.bodies, "text_versions") && labelled(f.titles, "headline_versions") && rulesNameThem && singleOk ? null : JSON.stringify({ bodies: f.bodies, rules: f.asset_customization_rules }).slice(0, 400);
  } },
  { name: "Bulk Launch: each file goes to the slot its shape fits, whatever it was dropped on", run: () => {
    const f = (id, ratio) => ({ id, ratio });
    const a = arrangeSizes([f("v", "9:16"), f("p", "4:5"), f("w", "16:9")]);
    if (a.main?.id !== "p" || a.story?.id !== "v" || a.wide?.id !== "w" || a.extra.length) return `three sizes: ${JSON.stringify(a)}`;
    const b = arrangeSizes([f("v", "9:16")]);
    if (b.main?.id !== "v" || b.story || b.wide) return `a vertical alone is the base: ${JSON.stringify(b)}`;
    const c = arrangeSizes([f("sq", "1:1"), f("p", "4:5")]);
    if (c.main?.id !== "p" || c.extra.map((x) => x.id).join() !== "sq") return `4:5 beats 1:1 for Feeds: ${JSON.stringify(c)}`;
    const d = arrangeSizes([f("new", "9:16"), f("old", "9:16"), f("p", "4:5")]);
    if (d.story?.id !== "new" || d.extra.map((x) => x.id).join() !== "old") return `the first (newest) of a kind wins: ${JSON.stringify(d)}`;
    const e = arrangeSizes([f("w", "16:9"), f("v", "9:16")]);
    if (e.main?.id !== "v" || e.wide?.id !== "w") return `no feed file: the vertical is the base and the wide one keeps its slot: ${JSON.stringify(e)}`;
    return null;
  } },
  { name: "Bulk Launch: three sizes make three placement rules, the catch-all last and without a placement list", run: () => {
    const form = { ad: { kind: "UPLOAD", name: "Ad", message: "T", headline: "H", description: "", extraTexts: [], ratio: "4:5", storyRatio: "9:16", videoId: "", imageHash: "h45", storyVideoId: "", storyImageHash: "h916", wideImageHash: "h169", wideVideoId: "", link: "https://x.example", cta: "SHOP_NOW", pageId: "p", urlTags: {} }, adset: { name: "Set", placement: "AUTO", platforms: [] } };
    const f = placementCreativeParams(form, true).asset_feed_spec;
    const r = f.asset_customization_rules;
    if (r.length !== 3 || r.map((x) => x.priority).join() !== "1,2,3") return `rules: ${JSON.stringify(r.map((x) => x.priority))}`;
    if (!r[0].customization_spec.facebook_positions.includes("story") || !r[1].customization_spec.facebook_positions.includes("right_hand_column") || r[2].customization_spec.publisher_platforms) return `rule specs: ${JSON.stringify(r.map((x) => x.customization_spec)).slice(0, 300)}`;
    if (f.images.length !== 3) return `images: ${f.images.length}`;
    const two = { ...form, ad: { ...form.ad, wideImageHash: "" } };
    const g = placementCreativeParams(two, true).asset_feed_spec.asset_customization_rules;
    return g.length === 2 && g[1].priority === 2 ? null : `two sizes: ${JSON.stringify(g.map((x) => x.priority))}`;
  } },
  { name: "context corpus: every question continues, switches or stands alone as labelled", run: () => { const bad = []; for (const c of CONTEXT_CORPUS) { const got = contextShift(c.q, c.last).mode; if (got !== c.expect) bad.push(`"${c.q.slice(0, 60)}" expected ${c.expect}, got ${got}`); } return bad.length ? `${bad.length} of ${CONTEXT_CORPUS.length}: ${bad.slice(0, 6).join(" || ")}` : null; } },
  { name: "period corpus: written periods and dates are read as labelled", run: () => { const bad = []; for (const c of PERIOD_CORPUS) { if (c.dates) { const d = datesFromText(c.q, "2026-12-09"); if (!d || d.since !== c.dates[0] || d.until !== c.dates[1]) bad.push(`"${c.q}" dates ${bag(d)}`); } else { const n = periodFromText(c.q, c.today || null); if (n !== c.days) bad.push(`"${c.q}" days ${n}, expected ${c.days}`); } } return bad.length ? `${bad.length} of ${PERIOD_CORPUS.length}: ${bad.join(" || ")}` : null; } },
  { name: "order corpus: lowest / highest / best / worst rank the right end first", run: () => { const bad = []; for (const c of ORDER_CORPUS) { const got = fixLookupOrder(c.q, { metric: c.metric, order: c.expect === "top" ? "bottom" : "top" }).order; if (got !== c.expect) bad.push(`"${c.q}" ${got}, expected ${c.expect}`); } return bad.length ? `${bad.length} of ${ORDER_CORPUS.length}: ${bad.join(" || ")}` : null; } },
  // ── a five-turn conversation that went wrong: landing pages, then "what period did you consider?", a count that was a cap, "what is the gap?", "I didn't get it" ──
  { name: "a figure typed next to its fact id is printed once", run: () => { const f = [{ id: "F1", label: "a", text: "₹55,61,074" }, { id: "F2", label: "b", text: "22" }, { id: "F3", label: "c", text: "2.02x" }]; const r = bindFacts("It took ₹55,61,074 ({F1}), 22 ads ({F2}) at 2.02x ({F3}).", f).text; return r === "It took ₹55,61,074, 22 ads at 2.02x." ? null : r; } },
  { name: "'how many total ads were live this day?' is a count of ads that delivered, with the day carried", run: () => { const f = countFrameFromText("how many total ads were live this day?", "2026-12-09", { slots: { since: "2026-12-08", until: "2026-12-08" } }); return f?.level === "ad" && f.mode === "delivered" && f.since === "2026-12-08" ? null : bag(f); } },
  { name: "'how many campaigns are active?' counts the active ones now", run: () => { const f = countFrameFromText("how many campaigns are active?", "2026-12-09"); return f?.mode === "active_now" && f.level === "campaign" ? null : bag(f); } },
  { name: "a count of purchases or of launches is not a count of items", run: () => (countFrameFromText("How many purchases did I get?", "2026-12-09") === null && countFrameFromText("How many ads did I launch last week?", "2026-12-09") === null ? null : "matched") },
  { name: "questions about the previous answer are read, concept questions are not", run: () => (metaQuestion("what is the period you have considered here?", true) && metaQuestion("sum of ads you showed isn't even 100. What is the gap then?", true) && metaQuestion("can you explain i didn't get it", true) && !metaQuestion("What does ROAS mean?", true) && !metaQuestion("explain CPM", true) && !metaQuestion("what is the period you have considered here?", false) ? null : "wrong") },
  { name: "the record of an answer keeps its periods, defaults, limits and facts", run: () => { const p = buildProvenance({ question: "where does my most ads land on?", intent: "landing_pages", slots: {}, results: [{ name: "get_landing_pages", args: { top_n: 10 }, data: { period: { since: "2026-11-09", until: "2026-12-08" } } }], gaps: ["Only the 200 biggest-spending ads were read"], facts: [{ id: "F1", label: "ads read", text: "120" }], defaults: ["the last 30 days (no period was named)"] }); return p.periods[0] === "2026-11-09 to 2026-12-08" && p.defaults.length === 1 && p.limits.length === 1 && p.facts[0].text === "120" && bag(periodsOf([{ data: { period: { since: "2026-12-08", until: "2026-12-08" } } }])) === bag(["2026-12-08"]) ? null : bag(p); } },
  { name: "a capped list is never presented as a total", run: () => { const f = factsForRanking({ metric: "spend", baseline: null, rows_in_scope: 300, left_out_small: 0, list_is_capped_not_a_total: 300, ranked: [{ name: "A", value: 10 }] }, "INR").map((x) => x.label).join(" | "); return f.includes("capped at 300") && f.includes("NOT the total") ? null : f; } },
  { name: "landing page counts reconcile: shown + other pages + catalog + unresolved", run: () => { const f = factsForLanding({ coverage: { ads_read: 120, ads_on_the_pages_shown: 111, ads_on_other_pages_not_shown: 3, other_pages_not_shown: 2, catalog_ads_without_a_single_page: 1, ads_whose_page_could_not_be_resolved: 5, spend_traced_to_a_page_pct: 93 }, pages: [] }, "INR").map((x) => `${x.label}=${x.text}`).join(" | "); return f.includes("ads on the pages shown=111") && f.includes("other pages not shown=3") && f.includes("catalog ads") && f.includes("could not be found=5") ? null : f; } },
  { name: "the count facts say what counts as delivered", run: () => { const f = factsForCount({ mode: "delivered", level: "ad", period: { since: "2026-12-08", until: "2026-12-08" }, delivered: 412, spend: 100000 }).map((x) => x.label).join(" | "); return f.includes("had spend or impressions") ? null : f; } },
  // ── found by the end-to-end conversations: a model answer of "last_n_days": null became "last 1 day" ──
  { name: "a null period from the model is 'not stated', never one day", run: () => { const a = cleanSlots("performance_lookup", { level: "adset", metric: "spend", last_n_days: null }); const b = cleanSlots("account_health", { last_n_days: null }); const c = cleanSlots("performance_lookup", { level: "adset", last_n_days: "" }); return a.last_n_days === null && b.last_n_days === null && c.last_n_days === null ? null : bag([a.last_n_days, b.last_n_days, c.last_n_days]); } },
  { name: "a stated period still clamps to the allowed range", run: () => (cleanSlots("account_health", { last_n_days: 500 }).last_n_days === 90 && cleanSlots("account_health", { last_n_days: 14 }).last_n_days === 14 ? null : "wrong") },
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
