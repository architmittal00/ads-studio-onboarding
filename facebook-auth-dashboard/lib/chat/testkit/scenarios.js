import { addDays } from "./fakeMeta";
import { runConversation } from "./conversation";
import { todayIn } from "../tools";
import { buildHypothetical } from "./hypothetical";

// Whole conversations, run through the real engine against the fake ad account. Each turn says what a person must be able to rely on: which skill answered, how big the
// answer is, which period it covered, and that a follow-up keeps (or drops) the right context. Every conversation that went wrong live becomes a scenario here, with
// its FOLLOW-UPS: most of the trouble is in the second and third question, not the first.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const human = (iso) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const rangeText = (a, b) => (a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8))}–${Number(b.slice(8))} ${MONTHS[Number(a.slice(5, 7)) - 1]} ${a.slice(0, 4)}` : `${human(a)} to ${human(b)}`);

const ONE_LINE = (r) => (r.blocks.length === 1 && r.blocks[0] === "markdown" && !r.hasGist && r.actions === 0 && r.widgets.length === 0 && r.text.length <= 320 && !/^#|\n\s*[-*] /.test(r.text) ? null : `not one line: blocks ${r.blocks}, ${r.text.length} chars`);
const FULL = (r) => (r.hasGist ? null : "expected the full view (card + widgets)");
const cap = (r) => r.out.capture || {};
const result = (r, tool) => (cap(r).results || []).find((x) => x.name === tool)?.data;
const periodOf = (r) => (r.out.provenance?.periods || [])[0];

// The model is the least reliable part, so the same conversations also run against two BAD models: one that understands nothing ("explore" for everything) and one that
// answers every question as a campaign ranking over one day. Code that routes by wording must still get the right skill, period and answer size.
export const MODELS = {
  sloppy: {},
  blank: { understand: () => ({ off_topic: false, intent: "explore", slots: {}, events: [], facts: [] }) },
  wild: { understand: () => ({ off_topic: false, intent: "performance_lookup", slots: { level: "campaign", metric: "spend", order: "top", top_n: 5, last_n_days: 1 }, events: [], facts: [] }) },
};

/** Scenarios: ({ d, range, fake }) => [{ name, turns: [{ q, expect }] }]. expect: { intent, size: "one_line"|"full", textIncludes, textExcludes, pending, check(r, c) -> problem|null }. */
export function buildScenarios(c) {
  const { d, range } = c;
  return [
    { name: "a plain number is one line", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics", size: "one_line", textIncludes: [d(-7), d(-1)], textExcludes: ["#"] } },
    ] },
    { name: "a number, then 'show the numbers behind this' gives the full view", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics", size: "one_line" } },
      { q: "show the numbers behind this", expect: { intent: "account_metrics", size: "full", check: (r) => (r.widgets.includes("kpis") ? null : `no tiles: ${r.widgets}`) } },
    ] },
    { name: "a dated week, then 'that week' for the lowest campaign: the dates and the order carry", turns: [
      { q: `What was the blended cost per purchase for the week of ${range(d(-30), d(-24))}?`, expect: { intent: "account_metrics", size: "one_line", check: (r) => (periodOf(r) === `${d(-30)} to ${d(-24)}` ? null : `period ${periodOf(r)}`) } },
      { q: "Which campaign had the lowest cost per purchase that week?", expect: { intent: "performance_lookup", size: "one_line", check: (r) => (periodOf(r) === `${d(-30)} to ${d(-24)}` ? (result(r, "rank_entities")?.order === "asc" ? null : `order ${result(r, "rank_entities")?.order}`) : `period ${periodOf(r)} (expected ${d(-30)} to ${d(-24)})`) } },
    ] },
    { name: "a count is a real count, never the cap, and 'this day' is carried", turns: [
      { q: "how many total ads were live yesterday?", expect: { intent: "count_items", size: "one_line", check: (r, x) => { const n = x.fake.ads.filter((a) => x.fake.day(a, d(-1))).length; const shown = (r.text.match(/\d[\d,]*/g) || []).map((t) => Number(t.replace(/,/g, ""))); return shown.includes(n) && !shown.includes(300) ? null : `expected ${n} live ads, text says ${r.text}`; } } },
    ] },
    { name: "'what period did you consider?' is answered from the last answer", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics" } },
      { q: "what is the period you have considered here?", expect: { intent: "explain_previous", textIncludes: [d(-7), d(-1)], check: (r) => (r.out.capture?.results?.length ? "fetched new data to explain" : null) } },
    ] },
    { name: "a ranking, then a pointer at its items, then a switch to the account", turns: [
      { q: "Show me my top 5 ad sets by spend in the last 14 days", expect: { intent: "performance_lookup", size: "full", check: (r) => (r.widgets.includes("bars") && r.widgets.includes("table") ? null : `widgets ${r.widgets}`) } },
      { q: "Which campaigns are these five ad sets sitting inside?", expect: { intent: "entity_followup", check: (r) => ((cap(r).computed?.these || []).length === 5 ? null : `items ${(cap(r).computed?.these || []).length}`) } },
      { q: "How did the blended cost per purchase move versus the previous week?", expect: { intent: "account_metrics", check: (r) => ((cap(r).results || []).some((x) => x.name === "get_account_metrics") ? null : "not an account question") } },
    ] },
    { name: "a ranking, then 'and the worst?': same level, metric and period, other end", turns: [
      { q: "Show me my top 5 ad sets by spend in the last 14 days", expect: { intent: "performance_lookup" } },
      { q: "and the worst?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities"); return a?.args?.level === "adset" && a.args.order === "asc" && a.args.last_n_days === 14 ? null : `args ${JSON.stringify(a?.args)}`; } } },
    ] },
    { name: "a ranking inside a campaign ignores a month read as a period", turns: [
      { q: "Which ads inside the Interest ABO 3 NOV campaign have the worst cart-to-purchase rate?", expect: { intent: "ranked_scope", size: "full", check: (r) => (periodOf(r) === `${d(-14)} to ${d(-1)}` ? ((result(r, "rank_entities")?.ranked || []).length >= 3 ? null : "fewer than 3 ads ranked") : `period ${periodOf(r)}`) } },
    ] },
    { name: "a pause question with two ads of the same name asks which, then answers about the one picked", turns: [
      { q: "Should I pause prs_Jackets_pre_ces_CAT_cee_3Nov given its frequency is rising and CTR is falling?", expect: { check: (r) => (r.out.pending || r.intent === "entity_decision" ? null : `intent ${r.intent}`) } },
      { q: "the first one", expect: { intent: "entity_decision", check: (r) => (r.hasGist || r.text ? null : "no answer") } },
    ] },
    { name: "a top item is one line", turns: [
      { q: "Which campaign has the best ROAS?", expect: { intent: "performance_lookup", size: "one_line", check: (r, x) => (x.fake.campaigns.some((cm) => r.text.includes(cm.name.slice(0, 20))) ? null : `no campaign named: ${r.text}`) } },
    ] },
    { name: "a concept question stays a concept question after a data answer", modelDependent: true, turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics" } },
      { q: "What does ROAS mean?", expect: { intent: "explain_concept" } },
    ] },
    // ── follow-ups on a period ──
    { name: "number, then another metric: the period stays", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics" } },
      { q: "what about the cost per purchase?", expect: { intent: "account_metrics", size: "one_line", check: (r) => (periodOf(r) === `${d(-7)} to ${d(-1)}` ? ((cap(r).results || [])[0]?.args?.metrics?.includes("cost_per_purchase") ? null : "metric not changed") : `period ${periodOf(r)}`) } },
    ] },
    // ── a period the person STATED stays until they state another (found live: "last 14 days", then a question with no period, fell back to 7 days) ──
    ...[
      ["Which ad sets wasted money in the last 14 days?", "Which ad sets have the highest cost per purchase across the whole account, not just the top spenders?"],
      ["Top 5 campaigns by spend in the last 14 days", "which ad sets have the worst ROAS?"],
      ["What was my ROAS in the last 14 days?", "and which campaigns have the best ROAS?"],
      ["What was my ROAS in the last 14 days?", "which ads have the highest CTR?"],
      ["Which campaigns had the most spend in the last 14 days?", "what is the cost per purchase of the whole account?"],
      ["Which ad sets wasted money in the last 14 days?", "which ad sets have the lowest ROAS across the entire account?"],
      ["How much did I spend in the last 14 days?", "which ad sets have the highest cost per purchase?"],
    ].map(([a, b], i) => ({ name: `a stated period carries to the next question ${i + 1}`, turns: [
      { q: a, expect: {} },
      { q: b, expect: { check: (r) => (periodOf(r) === `${d(-14)} to ${d(-1)}` ? null : `period ${periodOf(r)}, wanted ${d(-14)} to ${d(-1)}`) } },
      { q: `${b.replace(/\?$/, "")} in the last 3 days?`, expect: { check: (r) => (periodOf(r) === `${d(-3)} to ${d(-1)}` ? null : `a newly stated period did not win: ${periodOf(r)}`) } },
    ] })),
    { name: "a carried period is explained as the one the person stated", turns: [
      { q: "Which ad sets wasted money in the last 14 days?", expect: {} },
      { q: "Which ad sets have the highest cost per purchase across the whole account, not just the top spenders?", expect: { check: (r) => (/no period was named|last 7 days/i.test(JSON.stringify(r.out.provenance || {})) ? `provenance says a default: ${JSON.stringify(r.out.provenance).slice(0, 300)}` : null) } },
      { q: "what period is that?", expect: { check: (r) => (r.text.includes(d(-14)) && !/no period was named/i.test(r.text) ? null : `text: ${r.text.slice(0, 200)}`) } },
    ] },
    { name: "plain questions are routed by code, without the understanding model", turns: [
      { q: "Which ad sets have the highest cost per purchase in the last 14 days?", expect: { check: (r) => (r.out.timings?.model_skipped ? null : `the understanding model was called for a question the code can route (${JSON.stringify(r.out.timings)} ${r.out.intent})`) } },
      { q: "What was my ROAS last week?", expect: { check: (r) => (r.out.timings?.model_skipped ? null : "the understanding model was called for a question the code can route") } },
      { q: "Top 5 campaigns by spend in the last 7 days", expect: { check: (r) => (r.out.timings?.model_skipped ? null : "the understanding model was called for a question the code can route") } },
      { q: "Where do my ads land?", expect: { check: (r) => (r.out.timings?.model_skipped ? null : "the understanding model was called for a question the code can route") } },
      { q: "How many campaigns were live yesterday?", expect: { check: (r) => (r.out.timings?.model_skipped ? null : "the understanding model was called for a question the code can route") } },
      { q: "and for ads?", expect: { check: (r) => (r.out.timings?.model_skipped ? null : "the understanding model was called for a question the code can route") } },
      { q: "Our website is getting a revamp on 2 December and our target ROAS is 3", expect: { check: (r) => (r.out.timings?.model_skipped ? "a message that tells us something must go to the model" : null) } },
    ] },
    // ── "this week" is Monday to today for launches and edits (found live: it read 30 days and the answer talked about other weeks) ──
    { name: "launches and edits 'this week' read this week, not 30 days", turns: [
      { q: "What was changed in the account this week?", expect: { check: (r) => { const mon = (() => { const t = new Date(`${d(0)}T00:00:00Z`); const dow = ((t.getUTCDay() + 6) % 7); t.setUTCDate(t.getUTCDate() - dow); return t.toISOString().slice(0, 10); })(); const a = (cap(r).results || []).find((x) => x.name === "get_changes")?.args; return a?.since === mon ? null : `edits window starts ${a?.since}, wanted Monday ${mon}`; } } },
      { q: "and what was launched in the last 14 days?", expect: { check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "list_entities")?.args; return a?.created_since === d(-13) || a?.created_since === d(-14) ? null : `launch window starts ${a?.created_since}; tools ${(cap(r).results || []).map((x) => x.name + JSON.stringify(x.args)).join(" ").slice(0, 300)} intent ${r.intent}`; } } },
    ] },
    // ── a date the person writes is the window, even when the question also says "the 50 ad sets" (found live: "of the 50 ad sets created since 10 Nov" became the previous 12 rows over 14 days) ──
    { name: "a written start date is the window, and 'of the 50 ad sets' is not a pointer", turns: [
      { q: "Which ad sets were created in the last 7 days?", expect: {} },
      { q: "Which of the 50 ad sets created since 10 Nov are still active, and which are paused?", expect: { check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "list_entities")?.args; return a?.created_since === `${d(0).slice(0, 4)}-11-10` && r.intent !== "entity_followup" ? null : `intent ${r.intent}, created_since ${a?.created_since}`; } } },
    ] },
    // ── from the live battery: back to the account after a campaign ──
    { name: "back to the account after a campaign", turns: [
      { q: "What was my ROAS in the last 14 days?", expect: { intent: "account_metrics" } },
      { q: "which campaigns drove that?", expect: {} },
      { q: "how is the Interest ABO 3 NOV campaign doing?", expect: {} },
      { q: "back to the account: what was the total spend?", expect: { intent: "account_metrics", check: (r) => ((cap(r).results || []).some((x) => x.name === "get_account_metrics") ? null : `tools ${(cap(r).results || []).map((x) => x.name).join(",")} intent ${r.intent}`) } },
    ] },
    { name: "a new question is never swallowed by a pending 'which one?'", turns: [
      { q: "How is the Interest ABO campaign doing?", expect: {} },
      { q: "back to the account: what was the total spend?", expect: { check: (r) => ((cap(r).results || []).some((x) => x.name === "get_account_metrics") ? null : `tools ${(cap(r).results || []).map((x) => x.name).join(",")}; text ${r.text.slice(0, 100)}`) } },
    ] },
    // ── from the live battery ──
    { name: "'ROAS for 29 Nov to 5 Dec' is dates, not a campaign name", turns: [
      { q: "ROAS for 29 Nov to 5 Dec", expect: { intent: "account_metrics", check: (r) => (periodOf(r) === `${d(0).slice(0, 4)}-11-29 to ${d(0).slice(0, 4)}-12-05` ? null : `period ${periodOf(r)}`) } },
      { q: "and this month?", expect: { intent: "account_metrics" } },
    ] },
    // ── from the live battery: "which campaign has the best ROAS IN the last 30 days" is a ranking, not "which campaign is it in?" ──
    { name: "'in the last 30 days' does not make a ranking a parent lookup", turns: [
      { q: "How is the Interest ABO 3 NOV campaign doing?", expect: { intent: "entity_metrics" } },
      { q: "Which campaign has the best ROAS in the last 30 days?", expect: { intent: "performance_lookup", check: (r) => ((cap(r).results || []).some((x) => x.name === "rank_entities") ? null : `tools ${(cap(r).results || []).map((x) => x.name).join(",")}; text ${r.text.slice(0, 100)}`) } },
      { q: "which campaign was best in that period?", expect: { intent: "performance_lookup" } },
    ] },
    // ── "wasted money" is spend that bought little (cost per purchase, worst first), not the biggest spenders (found live) ──
    { name: "wasted money ranks by cost per purchase, worst first", turns: [
      { q: "Which ad sets wasted money in the last 14 days?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities")?.args; return a?.metric === "cost_per_purchase" && a?.level === "adset" && a?.order === "desc" && a?.last_n_days === 14 ? null : `args ${JSON.stringify(a)}`; } } },
      { q: "and campaigns?", expect: { check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities")?.args; return a?.metric === "cost_per_purchase" && a?.level === "campaign" ? null : `args ${JSON.stringify(a)}`; } } },
    ] },
    // ── from the live battery ──
    { name: "a filler word before the question, and a stated period kept for 'its reach?'", turns: [
      { q: "ok what was my spend yesterday?", expect: { intent: "account_metrics", check: (r) => (String(periodOf(r)).startsWith(d(-1)) ? null : `period ${periodOf(r)}`) } },
      { q: "Which campaign has the highest frequency in the last 30 days?", expect: {} },
      { q: "its reach?", expect: { check: (r) => (periodOf(r) === `${d(-30)} to ${d(-1)}` ? null : `the stated 30 days did not carry: ${periodOf(r)}`) } },
    ] },
    { name: "a status question about launches does not read the edit log", turns: [
      { q: "Which of the ad sets created since 10 Nov are still active, and which are paused?", expect: { check: (r) => { const tools = (cap(r).results || []).map((x) => x.name); return tools.includes("list_entities") && !tools.includes("get_changes") ? null : `tools ${tools.join(",")}`; } } },
    ] },
    // ── from the second live run (10 conversations x 15 follow-ups) ──
    { name: "'between 10 Nov and 20 Nov' is the window", turns: [
      { q: "How much did I spend between 10 Nov and 20 Nov?", expect: { intent: "account_metrics", check: (r) => (periodOf(r) === `${d(0).slice(0, 4)}-11-10 to ${d(0).slice(0, 4)}-11-20` ? null : `period ${periodOf(r)}`) } },
    ] },
    { name: "'How did the account do yesterday?' is a number, and 'what about the last 7 days?' after it is the account", turns: [
      { q: "How did the account do yesterday?", expect: { intent: "account_metrics", size: "one_line" } },
      { q: "what about the last 7 days?", expect: { intent: "account_metrics", size: "one_line", check: (r) => (periodOf(r) === `${d(-7)} to ${d(-1)}` ? null : `period ${periodOf(r)}`) } },
    ] },
    { name: "a follow-up keeps 'worst first', and 'what about for the last 7 days?' is a period, not a name", turns: [
      { q: "Which ad sets wasted money in the last 14 days?", expect: { intent: "performance_lookup" } },
      { q: "which campaigns?", expect: { check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities")?.args; return a?.order === "desc" && a?.metric === "cost_per_purchase" && a?.level === "campaign" ? null : `args ${JSON.stringify(a)}`; } } },
      { q: "what about for the last 7 days?", expect: { check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities")?.args; return a?.last_n_days === 7 && a?.level === "campaign" ? null : `args ${JSON.stringify(a)}; intent ${r.intent}`; } } },
    ] },
    { name: "'which placements waste the most money' is a placement breakdown", turns: [
      { q: "Which placements waste the most money?", expect: { intent: "breakdown_analysis" } },
    ] },
    // ── second live run ──
    { name: "'kal ka spend' is yesterday, 'in that period' is not a scope, 'the last 7 days' is not 'the last one'", turns: [
      { q: "ROAS last 14 days", expect: { intent: "account_metrics" } },
      { q: "kal ka spend", expect: { intent: "account_metrics", check: (r) => (String(periodOf(r)).startsWith(d(-1)) ? null : `period ${periodOf(r)}`) } },
      { q: "which ad set had the most purchases in that period?", expect: { check: (r) => (r.intent === "ranked_scope" ? `intent ${r.intent}: ${r.text.slice(0, 100)}` : null) } },
      { q: "Which campaigns have the best ROAS?", expect: { intent: "performance_lookup" } },
      { q: "what about the last 7 days?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities")?.args; return a?.last_n_days === 7 ? null : `args ${JSON.stringify(a)}; intent ${r.intent}`; } } },
    ] },
    { name: "facts about one item come from the account list: budget and launch date", turns: [
      { q: "How is the ASC+ ABO 26June campaign doing?", expect: { intent: "entity_metrics" } },
      { q: "what is the budget of that campaign?", expect: { check: (r) => (/budget/i.test(r.text) && r.intent === "entity_followup" ? null : `intent ${r.intent}: ${r.text.slice(0, 120)}`) } },
      { q: "when was it launched?", expect: { check: (r) => (/created on 20\d\d-\d\d-\d\d/.test(r.text) ? null : `text ${r.text.slice(0, 120)}`) } },
    ] },
    { name: "'whats my ctr' after a breakdown is the account's CTR, not another cut", turns: [
      { q: "ROAS by device", expect: { intent: "breakdown_analysis" } },
      { q: "whats my ctr", expect: { check: (r) => ((cap(r).results || []).some((x) => x.name === "get_account_metrics") ? null : `intent ${r.intent}; tools ${(cap(r).results || []).map((x) => x.name).join(",")}`) } },
    ] },
    { name: "number, then another period: the metric stays", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics" } },
      { q: "and for the last 30 days?", expect: { intent: "account_metrics", size: "one_line", check: (r) => (periodOf(r) === `${d(-30)} to ${d(-1)}` ? ((cap(r).results || [])[0]?.args?.metrics?.[0] === "roas" ? null : "metric lost") : `period ${periodOf(r)}`) } },
    ] },
    { name: "number, then 'which campaign drove that?': the week and the metric carry into a ranking", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics" } },
      { q: "which campaign has the best one that week?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities"); return a?.args?.metric === "roas" && a.args.last_n_days === 7 ? null : `args ${JSON.stringify(a?.args)}`; } } },
    ] },
    // ── follow-ups on a ranking ──
    { name: "ranking, then 'and for ads?': the level changes, the metric and period stay", turns: [
      { q: "Show me my top 5 ad sets by spend in the last 14 days", expect: { intent: "performance_lookup" } },
      { q: "and for ads?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities"); return a?.args?.level === "ad" && a.args.metric === "spend" && a.args.last_n_days === 14 ? null : `args ${JSON.stringify(a?.args)}`; } } },
    ] },
    { name: "ranking, then 'same for last month'", turns: [
      { q: "Show me my top 5 campaigns by spend in the last 7 days", expect: { intent: "performance_lookup" } },
      { q: "same for last month", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities"); return a?.args?.level === "campaign" && a.args.last_n_days === 30 ? null : `args ${JSON.stringify(a?.args)}`; } } },
    ] },
    { name: "ranking, then 'what about by ROAS?'", turns: [
      { q: "Show me my top 5 campaigns by spend in the last 14 days", expect: { intent: "performance_lookup" } },
      { q: "what about by ROAS?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities"); return a?.args?.metric === "roas" && a.args.level === "campaign" && a.args.last_n_days === 14 ? null : `args ${JSON.stringify(a?.args)}`; } } },
    ] },
    { name: "ranking, then 'which of them has the best ROAS?'", turns: [
      { q: "Show me my top 5 campaigns by spend in the last 14 days", expect: { intent: "performance_lookup" } },
      { q: "which of them has the best ROAS?", expect: { intent: "entity_followup", check: (r) => ((cap(r).computed?.these || []).length === 5 ? null : `items ${(cap(r).computed?.these || []).length}`) } },
    ] },
    { name: "ranking, then 'why only 5?' is answered from the last answer", turns: [
      { q: "Show me my top 5 ad sets by spend in the last 14 days", expect: { intent: "performance_lookup" } },
      { q: "why only 5?", expect: { intent: "explain_previous", check: (r) => (r.out.capture?.results?.length ? "fetched new data to explain" : null) } },
    ] },
    { name: "ranking, then 'I didn't get it'", turns: [
      { q: "Show me my top 5 ad sets by spend in the last 14 days", expect: { intent: "performance_lookup" } },
      { q: "can you explain i didn't get it", expect: { intent: "explain_previous", textIncludes: [d(-14), d(-1)] } },
    ] },
    // ── follow-ups on a count ──
    { name: "count, then 'and campaigns?': the day stays", turns: [
      { q: "how many total ads were live yesterday?", expect: { intent: "count_items", size: "one_line" } },
      { q: "and campaigns?", expect: { intent: "count_items", size: "one_line", check: (r) => ((cap(r).results || [])[0]?.args?.level === "campaign" ? null : `args ${JSON.stringify((cap(r).results || [])[0]?.args)}`) } },
    ] },
    { name: "count, then 'how many are active right now?'", turns: [
      { q: "how many ads were live yesterday?", expect: { intent: "count_items" } },
      { q: "how many ads are active right now?", expect: { intent: "count_items", size: "one_line", check: (r) => ((cap(r).results || [])[0]?.args?.mode === "active_now" ? null : `args ${JSON.stringify((cap(r).results || [])[0]?.args)}`) } },
    ] },
    { name: "count, then 'which of them spent the most?': a ranking for that day", turns: [
      { q: "how many ads were live yesterday?", expect: { intent: "count_items" } },
      { q: "which ads spent the most that day?", expect: { intent: "performance_lookup", check: (r) => { const a = (cap(r).results || []).find((x) => x.name === "rank_entities"); return a?.args?.level === "ad" && (a.args.since === d(-1) || a.args.last_n_days === 1) ? null : `args ${JSON.stringify(a?.args)}`; } } },
    ] },
    // ── switching topic ──
    { name: "ranking of campaigns, then the overall account for a period: no leftovers", turns: [
      { q: "Show me my top 5 campaigns by spend in the last 7 days", expect: { intent: "performance_lookup" } },
      { q: `What is the account-level blended cost per purchase and ROAS for ${range(d(-10), d(-4))}?`, expect: { intent: "account_metrics", check: (r) => (periodOf(r) === `${d(-10)} to ${d(-4)}` ? null : `period ${periodOf(r)}`) } },
    ] },
    { name: "a decision, then a switch to a number", turns: [
      { q: "Should I pause the Interest ABO 3 NOV campaign?", expect: { intent: "entity_decision" } },
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics", size: "one_line" } },
    ] },
    { name: "a number, then a different question about a named campaign", turns: [
      { q: "What was my ROAS last week?", expect: { intent: "account_metrics" } },
      { q: "Which ads inside the Interest ABO 3 NOV campaign have the lowest CTR?", expect: { intent: "ranked_scope", check: (r) => (periodOf(r) === `${d(-7)} to ${d(-1)}` ? null : `the stated week did not carry: period ${periodOf(r)}`) } },
    ] },
    // ── ambiguity and unknowns ──
    { name: "a name that exists nowhere is said so, not guessed", turns: [
      { q: "Should I pause the Zebra Mango campaign?", expect: { check: (r) => (/could not find|not find/i.test(r.text) ? null : `text: ${r.text.slice(0, 120)}`) } },
    ] },
    { name: "a pause request asks for confirmation and changes nothing", modelDependent: true, turns: [
      { q: "pause the Interest ABO 3 NOV campaign", expect: { check: (r, x) => ((r.out.pending || r.blocks.includes("actions")) && x.fake.state.writes.length === 0 ? null : `writes ${x.fake.state.writes.length}, pending ${!!r.out.pending}`) } },
    ] },
    { name: "'no' to a pending change cancels it", modelDependent: true, turns: [
      { q: "pause the Interest ABO 3 NOV campaign", expect: {} },
      { q: "no", expect: { check: (r, x) => (/cancel/i.test(r.text) && x.fake.state.writes.length === 0 ? null : `text: ${r.text.slice(0, 80)}, writes ${x.fake.state.writes.length}`) } },
    ] },
    { name: "'yes' to a pending change makes exactly that change", modelDependent: true, turns: [
      { q: "pause the Interest ABO 3 NOV campaign", expect: {} },
      { q: "yes", expect: { check: (r, x) => (x.fake.state.writes.length === 1 && x.fake.state.writes[0].status === "PAUSED" ? null : `writes ${JSON.stringify(x.fake.state.writes)}`) } },
    ] },
    // ── size ──
    { name: "'show me my top 5 ad sets' is a list, not a line", turns: [
      { q: "Show me my top 5 ad sets by spend in the last 14 days", expect: { intent: "performance_lookup", size: "full" } },
    ] },
    { name: "'which ad set drove the most reach?' is one line", turns: [
      { q: "Which ad set drove the most reach?", expect: { intent: "performance_lookup", size: "one_line" } },
    ] },
  ];
}

/** Runs every scenario. -> { passed, total, failures: [{ scenario, turn, problem }] } */
export async function runScenarios({ only = null } = {}) {
  const today = todayIn("Asia/Kolkata");
  const c = { d: (n) => addDays(today, n), range: rangeText };
  const failures = []; let total = 0;
  for (const sc of [...buildScenarios(c), ...buildHypothetical(c)]) {
    if (only && !sc.name.includes(only)) continue;
    for (const mode of (sc.modelDependent ? ["sloppy"] : ["sloppy", "blank", "wild"]).filter((m) => !process.env.MODELS || process.env.MODELS.split(",").includes(m))) {
    let run;
    try { run = await runConversation({ turns: sc.turns.map((t) => t.q), today, script: MODELS[mode] }); } catch (e) { total += sc.turns.length; failures.push({ scenario: `${sc.name} [${mode} model]`, turn: "-", problem: `crashed: ${String(e?.stack || e).slice(0, 300)}` }); continue; }
    sc.turns.forEach((t, i) => {
      total += 1;
      const r = run.results[i]; const e = t.expect || {};
      const problems = [];
      if (!r) { problems.push("no answer"); }
      else {
        if (e.intent && r.intent !== e.intent) problems.push(`intent ${r.intent}, expected ${e.intent}`);
        if (e.size === "one_line") { const p = ONE_LINE(r); if (p) problems.push(p); }
        if (e.size === "full") { const p = FULL(r); if (p) problems.push(p); }
        for (const s of e.textIncludes || []) if (!r.text.includes(s)) problems.push(`text lacks "${s}"`);
        for (const s of e.textExcludes || []) if (r.text.includes(s)) problems.push(`text has "${s}"`);
        if (e.pending === true && !r.out.pending) problems.push("expected a question back");
        if (e.check) { const p = e.check(r, { fake: run.fake, d: c.d }); if (p) problems.push(p); }
      }
      if (problems.length) failures.push({ scenario: mode === "sloppy" ? sc.name : `${sc.name} [${mode} model]`, turn: `${i + 1}: ${t.q.slice(0, 60)}`, problem: problems.join("; ") });
    });
    }
  }
  return { passed: total - failures.length, total, failures };
}
