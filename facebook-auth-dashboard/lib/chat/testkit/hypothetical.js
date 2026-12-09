// ~50 hypothetical conversations a performance marketer might have: long chains of follow-ups that move between the account, a campaign, an ad set and an ad, switch metrics and
// periods, point back at earlier answers ("the first one", "it", "that campaign"), revisit earlier topics and act on what was found. The assistant must keep the right context
// from turn to turn, drop it when the topic moves, and remember what it said. Scenarios marked `todo` are KNOWN GAPS: they run, are reported, and do not fail the build; when one
// starts passing it is reported so the flag can be removed.
const INT = "Interest ABO 3 NOV"; const ASC_ABO = "ASC+ ABO 26June"; const ASC_CBO = "ASC+ CBO 26June"; const LAL_OCT = "LAL CBO 21 October"; const LAL_SEP = "LAL CBO 21 September";

// ── small assertion helpers ──
const cap = (r) => r.out.capture || {};
const call = (r, tool) => (cap(r).results || []).find((x) => x.name === tool);
const argsOf = (r, tool) => call(r, tool)?.args;
const has = (got, want) => Object.entries(want).every(([k, v]) => (Array.isArray(v) ? v.every((x) => got?.[k]?.includes(x)) : got?.[k] === v));
const args = (tool, want) => (r) => (has(argsOf(r, tool), want) ? null : `${tool} args ${JSON.stringify(argsOf(r, tool))}, wanted ${JSON.stringify(want)}`);
const all = (...fs) => (r, x) => { for (const f of fs) { const p = f(r, x); if (p) return p; } return null; };
const slot = (path, want) => (r) => { const got = path.split(".").reduce((o, k) => o?.[k], cap(r).slots); return String(got ?? "").includes(want) ? null : `slot ${path} is ${JSON.stringify(got)}, wanted ${want}`; };
const nameHas = (want) => (r) => (JSON.stringify(cap(r).slots || {}).includes(want) ? null : `slots lack ${want}: ${JSON.stringify(cap(r).slots).slice(0, 200)}`);
const ask = (r) => (r.out.pending ? null : `expected a question back; got: ${String(r.text).slice(0, 160)} (intent ${r.intent})`);
const t = (q, expect = {}) => ({ q, expect });

export function buildHypothetical(c) {
  const { d, range } = c;
  const S = []; // scenarios
  const add = (name, turns, opts = {}) => S.push({ name: `H: ${name}`, turns, ...opts });

  // ═══ A. drilling down: account → campaign → ad set → ad ═══
  add("A1 account, then a campaign, then its ads, then back to the account", [
    t("What was my ROAS last week?", { intent: "account_metrics", size: "one_line" }),
    t(`How is the ${INT} campaign doing?`, { intent: "entity_metrics", check: all(args("get_entity_metrics", { last_n_days: 7 }), nameHas("Interest_ABO")) }),
    t("which ads inside it have the worst ROAS?", { intent: "ranked_scope", check: all(nameHas("Interest_ABO"), args("rank_entities", { level: "ad", metric: "roas", order: "asc" })) }),
    t("and the best?", { intent: "ranked_scope", check: args("rank_entities", { level: "ad", metric: "roas", order: "desc" }) }),
    t("back to the whole account: what was the spend?", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["spend"], last_n_days: 7 }) }),
  ]);
  add("A2 top campaigns, then the first and second one, then the first one's ad sets", [
    t("Show me my top 3 campaigns by spend in the last 14 days", { intent: "performance_lookup", size: "full" }),
    t("how is the first one doing?", { intent: "entity_metrics", check: args("get_entity_metrics", { last_n_days: 14 }) }),
    t("and the second?", { intent: "entity_metrics" }),
    t("which ad sets are in the first one?", { intent: "ranked_scope", check: args("rank_entities", { level: "adset" }) }),
  ]);
  add("A3 one campaign, metric after metric, then against the account", [
    t(`How is the ${LAL_OCT} campaign doing?`, { intent: "entity_metrics" }),
    t("what's its CPA?", { intent: "entity_metrics", size: "one_line", check: args("get_entity_metrics", { metrics: ["cost_per_purchase"] }) }),
    t("and its frequency?", { intent: "entity_metrics", size: "one_line", check: args("get_entity_metrics", { metrics: ["frequency"] }) }),
    t("how does that compare to the account?", { intent: "entity_metrics", check: (r) => (/account/i.test(r.text) ? null : `no account in: ${r.text.slice(0, 120)}`) }),
    t("which of its ads has the highest frequency?", { intent: "ranked_scope", check: args("rank_entities", { level: "ad", metric: "frequency", order: "desc" }) }),
  ]);
  add("A4 an ad set name that exists twice, then its ads", [
    t("How is the AAA | Jackets | 3 Nov ad set doing?", { check: ask }),
    t(`the one in the ${INT} campaign`, { intent: "entity_metrics", check: nameHas("adset") }),
    t("which ads are in it?", { intent: "ranked_scope", check: args("rank_entities", { level: "ad" }) }),
  ]);
  add("A5 the top ad, its campaign, that campaign's numbers", [
    t("Which ad spent the most yesterday?", { intent: "performance_lookup", size: "one_line" }),
    t("which campaign is it in?", { intent: "entity_followup" }),
    t("how is that campaign doing?", { intent: "entity_metrics", check: args("get_entity_metrics", { level: "campaign" }) }),
  ]);
  add("A6 best and worst campaign, then a decision about the worst", [
    t("which campaign has the best ROAS last week?", { intent: "performance_lookup", size: "one_line" }),
    t("and the worst?", { intent: "performance_lookup", size: "one_line", check: args("rank_entities", { order: "asc" }) }),
    t("how is that one doing?", { intent: "entity_metrics", check: args("get_entity_metrics", { level: "campaign", last_n_days: 7 }) }),
    t("should I pause it?", { intent: "entity_decision" }),
  ]);
  add("A7 one campaign, this month, last month, then another campaign", [
    t(`how is the ${ASC_CBO} campaign doing this month?`, { intent: "entity_metrics" }),
    t("and last month?", { intent: "entity_metrics", check: args("get_entity_metrics", { last_n_days: 30 }) }),
    t(`how about the ${ASC_ABO} campaign for last month?`, { intent: "entity_metrics", check: all(args("get_entity_metrics", { last_n_days: 30 }), nameHas("ABO_26June")) }),
  ]);
  add("A8 an ad, its ad set, that ad set", [
    t("How is prs_Jackets_pre_ces_Video | Hook 2_cee_6Nov doing?", { intent: "entity_metrics", check: args("get_entity_metrics", { level: "ad" }) }),
    t("which ad set is it in?", { intent: "entity_followup" }),
    t("how is that ad set doing?", { intent: "entity_metrics", check: args("get_entity_metrics", { level: "adset" }) }),
  ]);

  // ═══ B. switching metrics ═══
  add("B1 one metric after another for the account, then all for a month", [
    t("What is my CPM last week?", { intent: "account_metrics", size: "one_line" }),
    t("CTR?", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["ctr"], last_n_days: 7 }) }),
    t("frequency?", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["frequency"], last_n_days: 7 }) }),
    t("ROAS?", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["roas"] }) }),
    t("ROAS, CPA and spend for last month", { intent: "account_metrics", check: args("get_account_metrics", { metrics: ["roas", "cost_per_purchase", "spend"], last_n_days: 30 }) }),
  ]);
  add("B2 a period, then the period before it", [
    t("What's my ROAS?", { intent: "account_metrics", size: "one_line" }),
    t("and the 7 days before that?", { intent: "account_metrics", check: (r) => (r.out.provenance?.periods?.[0] === `${d(-14)} to ${d(-8)}` ? null : `period ${r.out.provenance?.periods?.[0]}`) }),
  ]);
  add("B3 a ranking, by one metric after another", [
    t("top 5 campaigns by spend", { intent: "performance_lookup" }),
    t("by ROAS", { intent: "performance_lookup", check: args("rank_entities", { level: "campaign", metric: "roas" }) }),
    t("by CPA", { intent: "performance_lookup", check: args("rank_entities", { metric: "cost_per_purchase" }) }),
    t("by purchases", { intent: "performance_lookup", check: args("rank_entities", { metric: "purchases" }) }),
  ]);
  add("B4 one campaign by its short name, metric after metric", [
    t(`How is ${INT} doing?`, { intent: "entity_metrics" }),
    t("what is the revenue?", { intent: "entity_metrics", check: args("get_entity_metrics", { metrics: ["revenue"] }) }),
    t("and the purchases?", { intent: "entity_metrics", check: args("get_entity_metrics", { metrics: ["purchases"] }) }),
  ]);
  add("B5 two campaigns against each other", [
    t(`What's the CPA of the ${LAL_SEP} campaign vs the ${INT} campaign?`, { intent: "entity_compare", check: (r) => (/Interest|LAL/.test(r.text) ? null : "no names") }),
    t("which is better?", { intent: "entity_compare" }),
    t("what about ROAS?", { intent: "entity_compare", check: args("get_entity_metrics", { metrics: ["roas"] }) }),
  ]);
  add("B6 ads: highest CTR, lowest CPM, highest frequency", [
    t("Which ads have the highest CTR?", { intent: "performance_lookup", check: args("rank_entities", { level: "ad", metric: "ctr", order: "desc" }) }),
    t("and the lowest CPM?", { intent: "performance_lookup", check: args("rank_entities", { level: "ad", metric: "cpm", order: "asc" }) }),
    t("and highest frequency?", { intent: "performance_lookup", check: args("rank_entities", { level: "ad", metric: "frequency", order: "desc" }) }),
  ]);

  // ═══ C. periods ═══
  add("C1 yesterday, the day before, the week, the week before", [
    t("Spend yesterday?", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["spend"], last_n_days: 1 }) }),
    t("and the day before?", { intent: "account_metrics", size: "one_line", check: (r) => (r.out.provenance?.periods?.[0] === `${d(-2)} to ${d(-2)}` ? null : `period ${r.out.provenance?.periods?.[0]}`) }),
    t("the whole week?", { intent: "account_metrics", check: args("get_account_metrics", { last_n_days: 7 }) }),
  ]);
  add("C2 written dates, the period before, a ranking for that period", [
    t(`ROAS for ${range(d(-10), d(-4))}`, { intent: "account_metrics", check: (r) => (r.out.provenance?.periods?.[0] === `${d(-10)} to ${d(-4)}` ? null : `period ${r.out.provenance?.periods?.[0]}`) }),
    t("which campaign was best in that period?", { intent: "performance_lookup", check: args("rank_entities", { level: "campaign", metric: "roas", since: d(-10), until: d(-4) }) }),
  ]);
  add("C3 a count on a date, the day after, another level", [
    t(`how many ads spent money on ${d(-5)}?`, { intent: "count_items", size: "one_line" }),
    t("and campaigns?", { intent: "count_items", check: args("count_items", { level: "campaign" }) }),
  ]);
  add("C4 a ranking over longer and longer periods, then pick the best", [
    t("top 5 ad sets by spend last 7 days", { intent: "performance_lookup" }),
    t("last 14 days?", { intent: "performance_lookup", check: args("rank_entities", { level: "adset", last_n_days: 14 }) }),
    t("last 30?", { intent: "performance_lookup", check: args("rank_entities", { level: "adset", last_n_days: 30 }) }),
    t("which of the five is best by ROAS?", { intent: "entity_followup" }),
  ]);
  add("C5 this month, last month, the comparison", [
    t("what's my spend this month so far?", { intent: "account_metrics", size: "one_line" }),
    t("and last month?", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["spend"], last_n_days: 30 }) }),
  ]);

  // ═══ D. lists and pointers ═══
  add("D1 top ads, the third one, its CPA, then ask to pause it and cancel", [
    t("top 5 ads by spend last 7 days", { intent: "performance_lookup" }),
    t("what's the ROAS of the third one?", { intent: "entity_metrics", check: args("get_entity_metrics", { level: "ad", metrics: ["roas"] }) }),
    t("and its CPA?", { intent: "entity_metrics", check: args("get_entity_metrics", { metrics: ["cost_per_purchase"] }) }),
    t("pause the third one", { check: ask }),
    t("no", { check: (r, x) => (/cancel/i.test(r.text) && x.fake.state.writes.length === 0 ? null : "not cancelled") }),
  ]);
  add("D2 a list, then the full list on request, then fewer", [
    t("which ad sets spent the most last week?", { intent: "performance_lookup", size: "one_line" }),
    t("show the full list", { intent: "performance_lookup", size: "full" }),
    t("top 3 only", { intent: "performance_lookup", check: args("rank_entities", { top_n: 5 }) }),
  ]);
  add("D3 worst campaigns, then ask about the first of them", [
    t("worst 3 campaigns by ROAS", { intent: "performance_lookup" }),
    t("how is the first one doing?", { intent: "entity_metrics" }),
    t("should I pause it?", { intent: "entity_decision" }),
  ]);

  // ═══ E. trends, reasons, breakdowns ═══
  add("E1 a metric's trend, then another metric, then the best week", [
    t("How has my ROAS trended over the last 30 days?", { intent: "metric_trend", check: args("get_metric_trend", { metric: "roas", last_n_days: 30 }) }),
    t("and spend?", { intent: "metric_trend", check: args("get_metric_trend", { metric: "spend", last_n_days: 30 }) }),
    t("what about CPA?", { intent: "metric_trend", check: args("get_metric_trend", { metric: "cost_per_purchase" }) }),
  ]);
  add("E2 a campaign's trend, then frequency", [
    t(`Show CTR day by day for the ${INT} campaign last 14 days`, { intent: "metric_trend", check: args("get_metric_trend", { metric: "ctr", last_n_days: 14, level: "campaign" }) }),
    t("and frequency?", { intent: "metric_trend", check: args("get_metric_trend", { metric: "frequency", level: "campaign" }) }),
  ]);
  add("E3 why did it change, which campaign, which ad", [
    t("Why did my CPA go up last week?", { intent: "why_changed", check: slot("metric", "cost_per_purchase") }),
    t("which campaign caused it?", { intent: "performance_lookup" }),
  ]);
  add("E4 placement, then device, then age", [
    t("Which placement has the best ROAS?", { intent: "breakdown_analysis", check: args("get_breakdown", { dimension: "placement" }) }),
    t("what about by device?", { intent: "breakdown_analysis", check: args("get_breakdown", { dimension: "device" }) }),
    t("and by age?", { intent: "breakdown_analysis", check: args("get_breakdown", { dimension: "age" }) }),
  ]);
  add("E5 a breakdown for a period, then another period", [
    t("ROAS by device last week", { intent: "breakdown_analysis", check: args("get_breakdown", { dimension: "device", last_n_days: 7 }) }),
    t("for the last 30 days?", { intent: "breakdown_analysis", check: args("get_breakdown", { dimension: "device", last_n_days: 30 }) }),
  ]);
  add("E6 is frequency too high, then which campaigns, then ads", [
    t("Is my frequency too high?", { intent: "account_metrics", check: args("get_account_metrics", { metrics: ["frequency"] }) }),
    t("which campaigns have the highest frequency?", { intent: "performance_lookup", check: args("rank_entities", { level: "campaign", metric: "frequency", order: "desc" }) }),
    t("and ads?", { intent: "performance_lookup", check: args("rank_entities", { level: "ad", metric: "frequency" }) }),
  ]);

  // ═══ F. decisions and actions ═══
  add("F1 decide, then another decision, then act", [
    t(`Should I pause the ${LAL_SEP} campaign?`, { intent: "entity_decision" }),
    t(`what about scaling the ${INT} campaign instead?`, { intent: "entity_decision" }),
    t(`raise the budget of the ${ASC_ABO} campaign by 15%`, { check: ask }),
    t("yes", { check: (r, x) => (x.fake.state.writes.length === 1 ? null : `writes ${x.fake.state.writes.length}`) }),
  ], { modelDependent: true });
  add("F2 pause then reduce instead", [
    t(`pause the ${ASC_ABO} campaign`, { check: ask }),
    t("no", { check: (r) => (/Cancelled|Nothing was changed/i.test(r.text) ? null : `text ${r.text.slice(0, 160)}`) }),
    t(`reduce the budget of the ${ASC_ABO} campaign by 10%`, { check: ask }),
    t("yes", { check: (r, x) => (x.fake.state.writes.length === 1 ? null : `writes ${x.fake.state.writes.length}`) }),
  ], { modelDependent: true });
  add("F3 a decision about 'the campaign with the best ROAS'", [
    t("should I scale the campaign with the best ROAS?", { intent: "entity_decision" }),
  ]);

  // ═══ G. counts, memory and recall ═══
  add("G1 counts at three levels", [
    t("how many ads are live?", { intent: "count_items", size: "one_line" }),
    t("how many campaigns?", { intent: "count_items", check: args("count_items", { level: "campaign" }) }),
    t("and ad sets?", { intent: "count_items", check: args("count_items", { level: "adset" }) }),
  ]);
  add("G2 two numbers, then recall the first, then what was asked first", [
    t("What was my ROAS last week?", { intent: "account_metrics" }),
    t("What was my CPA last week?", { intent: "account_metrics" }),
    t("what was the ROAS again?", { intent: "recall", check: (r) => (/ROAS/i.test(r.text) ? null : `text: ${r.text}`) }),
    t("what did I ask first?", { intent: "recall", check: (r) => (/ROAS/i.test(r.text) ? null : `text: ${r.text}`) }),
  ]);
  add("G3 go back to a campaign discussed earlier", [
    t(`How is the ${INT} campaign doing?`, { intent: "entity_metrics" }),
    t("Which placement has the best ROAS?", { intent: "breakdown_analysis" }),
    t("go back to the Interest ABO campaign: what's its CPA?", { intent: "entity_metrics", check: all(nameHas("Interest_ABO"), args("get_entity_metrics", { metrics: ["cost_per_purchase"] })) }),
  ]);
  add("G4 what you told me about a campaign earlier", [
    t(`How is the ${LAL_OCT} campaign doing?`, { intent: "entity_metrics" }),
    t("What was my ROAS last week?", { intent: "account_metrics" }),
    t("what did you tell me about the LAL campaign earlier?", { intent: "recall" }),
  ]);

  // ═══ H. robustness ═══
  add("H1 casual phrasing", [
    t("roas last week?", { intent: "account_metrics", size: "one_line" }),
    t("cpa yesterday", { intent: "account_metrics", size: "one_line", check: args("get_account_metrics", { metrics: ["cost_per_purchase"], last_n_days: 1 }) }),
    t("whats the spend today so far", { intent: "account_metrics", size: "one_line" }),
  ]);
  add("H2 something unsupported, then back to a normal question", [
    t("what's my profit margin?", { check: (r) => (r.text.length > 5 ? null : "empty") }),
    t("ok what was my ROAS last week?", { intent: "account_metrics", size: "one_line" }),
  ], { modelDependent: true });
  add("H3 a name that does not exist, then the right one", [
    t("How is the Zebra Mango campaign doing?", { check: (r) => (/could not find|not find|which/i.test(r.text) ? null : `text: ${r.text.slice(0, 100)}`) }),
    t(`the ${INT} one`, { intent: "entity_metrics", check: nameHas("Interest_ABO") }),
  ]);
  add("H4 a name in quotes", [
    t('How is the "AAA | june 26" ad set doing?', { intent: "entity_metrics", check: args("get_entity_metrics", { level: "adset" }) }),
  ]);
  add("H5 a long chain that changes scope five times", [
    t("What was my ROAS last week?", { intent: "account_metrics", size: "one_line" }),
    t("which campaign has the best ROAS?", { intent: "performance_lookup", size: "one_line" }),
    t("how is it doing?", { intent: "entity_metrics" }),
    t("which ads inside it have the lowest CTR?", { intent: "ranked_scope" }),
    t("and what about the whole account's CTR?", { intent: "account_metrics", check: args("get_account_metrics", { metrics: ["ctr"], last_n_days: 7 }) }),
    t("how many ads are live?", { intent: "count_items", size: "one_line" }),
  ]);
  add("H6 explain after a drill-down", [
    t(`How is the ${INT} campaign doing?`, { intent: "entity_metrics" }),
    t("what period is that?", { intent: "explain_previous", textIncludes: [d(-7)] }),
    t("explain that simply", { intent: "explain_previous" }),
  ]);
  return S;
}
