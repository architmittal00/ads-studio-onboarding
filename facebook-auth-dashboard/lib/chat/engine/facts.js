import { fmt } from "../visuals";
import { metricById } from "../metrics";

// Facts: the figures an answer may quote, each with an id. The writer puts {F3} where a figure goes and the system fills in the exact, consistently formatted value,
// so a figure in the prose is a figure from the data (never retyped, rounded differently or worked out by the model). Used by the skills that draw their own charts.
const KIND_PCT = new Set(["pct"]);
const signed = (v, unit) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}${unit}`;

/** A list of { id, label, text } with ids F1, F2... in order. add(label, text) skips empty values. */
function collector() {
  const list = [];
  return { list, add: (label, text) => { if (text !== undefined && text !== null && text !== "" && text !== "–") list.push({ id: `F${list.length + 1}`, label, text: String(text) }); } };
}

/** Facts of a ranking inside a scope (the rank_entities result). */
export function factsForRanking(r, currency) {
  const c = collector();
  if (!r) return c.list;
  const def = metricById(r.metric) || { label: r.metric, kind: "num" };
  c.add(`whole-scope ${def.label} (the baseline)`, r.baseline !== null && r.baseline !== undefined ? fmt(def.kind, r.baseline, currency) : null);
  c.add(r.list_is_capped_not_a_total ? `items listed (the list is capped at ${r.list_is_capped_not_a_total}: this is NOT the total number)` : "items in the scope", r.rows_in_scope);
  c.add("items left out for low volume", r.left_out_small);
  r.ranked.slice(0, 5).forEach((x, i) => {
    const n = `#${i + 1} ${x.name}`;
    c.add(`${n}: ${def.label}`, fmt(def.kind, x.value, currency));
    if (x.gap_pp !== undefined) c.add(`${n}: gap to the baseline`, signed(x.gap_pp, " points"));
    else if (x.vs_baseline_pct !== null && x.vs_baseline_pct !== undefined) c.add(`${n}: difference from the baseline`, signed(x.vs_baseline_pct, "%"));
    c.add(`${n}: add to carts`, x.carts !== undefined ? fmt("num", x.carts) : null);
    c.add(`${n}: purchases`, x.purchases !== undefined ? fmt("num", x.purchases) : null);
    c.add(`${n}: purchases missing against the baseline`, x.missing_purchases);
    c.add(`${n}: spend`, x.spend !== undefined ? fmt("money", x.spend, currency) : null);
    c.add(`${n}: cost per purchase`, x.cost_per_purchase ? fmt("money", x.cost_per_purchase, currency) : null);
    c.add(`${n}: ROAS`, x.roas ? fmt("x", x.roas) : null);
  });
  return c.list;
}

/** Facts of a pause / keep / scale decision about one item (computed.decision). */
export function factsForDecision(d, currency) {
  const c = collector();
  if (!d) return c.list;
  const row = (label, m, k, kind) => m && m[k] !== undefined && m[k] !== null ? c.add(label, fmt(kind, m[k], currency)) : null;
  for (const [k, label, kind] of [["frequency", "frequency", "num"], ["ctr", "CTR", "pct"], ["cpm", "CPM", "money"], ["roas", "ROAS", "x"], ["cost_per_purchase", "cost per purchase", "money"], ["spend", "spend", "money"], ["purchases", "purchases", "num"]]) {
    row(`the item's ${label} now`, d.now, k, kind);
    row(`the item's ${label} in the period before`, d.before, k, kind);
  }
  for (const cl of d.claims_checked || []) c.add(`change in ${cl.metric.replace(/_/g, " ")} (now against before)`, cl.change_pct === null ? null : signed(cl.change_pct, "%"));
  c.add("the item's ROAS as a share of the account's", d.roas_vs_account_pct !== null && d.roas_vs_account_pct !== undefined ? `${d.roas_vs_account_pct}%` : null);
  c.add("the item's cost per purchase as a share of the account's", d.cpa_vs_account_pct !== null && d.cpa_vs_account_pct !== undefined ? `${d.cpa_vs_account_pct}%` : null);
  row("the account's ROAS", d.account, "roas", "x");
  row("the account's cost per purchase", d.account, "cost_per_purchase", "money");
  if (d.fatigue) c.add("fatigue signals found (of 3)", d.fatigue.score);
  return c.list;
}

/** The facts as the writer sees them. */
export const factsBlock = (facts) => facts.map((f) => `{${f.id}} = ${f.text}   (${f.label})`).join("\n");

/** Replaces {F3} (or [F3]) with the fact's text. Ids that do not exist are removed and reported. -> { text, used, unknown } */
export function bindFacts(text, facts) {
  const byId = new Map(facts.map((f) => [f.id, f.text]));
  const used = new Set(); const unknown = [];
  const out = String(text || "").replace(/[{[]\s*(F\d+)\s*[}\]]/g, (m, id) => { if (byId.has(id)) { used.add(id); return byId.get(id); } unknown.push(id); return ""; });
  // the writer sometimes types a figure and also its fact id: "₹55,61,074 (₹55,61,074)", "22 ads (22)" -> one
  const once = out.replace(/(\S+) \(\1\)/g, "$1").replace(/(\S+) (ads?|purchases?|items?|pages?) \(\1\)/g, "$1 $2");
  return { text: once.replace(/ {2,}/g, " ").replace(/ +([.,;:])/g, "$1"), used: [...used], unknown };
}

/** Facts of the account's own numbers for a period (the get_account_metrics result). */
export function factsForAccount(r, currency) {
  const c = collector();
  if (!r) return c.list;
  for (const m of r.metrics || []) {
    const def = metricById(m.id) || { kind: "num", label: m.label };
    c.add(`account ${def.label}, ${r.period.since} to ${r.period.until}`, m.now !== null ? fmt(def.kind, m.now, currency) : null);
    c.add(`account ${def.label} in the period before (${r.previous_period.since} to ${r.previous_period.until})`, m.before !== null && m.before !== undefined ? fmt(def.kind, m.before, currency) : null);
    c.add(`change in ${def.label}`, m.change_pct === null || m.change_pct === undefined ? null : signed(m.change_pct, "%"));
  }
  c.add("account spend in the period", r.spend ? fmt("money", r.spend, currency) : null);
  return c.list;
}

/** Facts of the pages the ads send traffic to (the get_landing_pages result). */
export function factsForLanding(r, currency) {
  const c = collector();
  if (!r) return c.list;
  c.add(`ads read (the biggest spenders${r.coverage?.ads_read_is_capped_at ? `, capped at ${r.coverage.ads_read_is_capped_at}: the account has more ads than this` : ""})`, r.coverage?.ads_read);
  c.add("ads on the pages shown", r.coverage?.ads_on_the_pages_shown);
  c.add(`ads on ${r.coverage?.other_pages_not_shown || 0} other pages not shown`, r.coverage?.ads_on_other_pages_not_shown);
  c.add("share of the ads' spend that could be traced to a page", r.coverage?.spend_traced_to_a_page_pct !== null && r.coverage?.spend_traced_to_a_page_pct !== undefined ? `${r.coverage.spend_traced_to_a_page_pct}%` : null);
  c.add("catalog ads (they have no single page)", r.coverage?.catalog_ads_without_a_single_page);
  c.add("ads whose page could not be found", r.coverage?.ads_whose_page_could_not_be_resolved);
  (r.pages || []).slice(0, 6).forEach((g, i) => {
    const n = `#${i + 1} ${g.label || g.url}`;
    c.add(`${n}: address`, g.url);
    c.add(`${n}: ads sending traffic`, g.ads);
    c.add(`${n}: spend`, fmt("money", g.spend, currency));
    c.add(`${n}: share of the traced spend`, g.share_of_traced_spend_pct !== null && g.share_of_traced_spend_pct !== undefined ? `${g.share_of_traced_spend_pct}%` : null);
    c.add(`${n}: purchases`, fmt("num", g.purchases));
    c.add(`${n}: ROAS`, g.roas ? fmt("x", g.roas) : null);
  });
  return c.list;
}

/** Facts of a count (the count_items result). */
export function factsForCount(r) {
  const c = collector();
  if (!r) return c.list;
  const noun = { campaign: "campaigns", adset: "ad sets", ad: "ads" }[r.level] || "items";
  if (r.mode === "delivered") {
    c.add(`${noun} that delivered, ${r.period.since === r.period.until ? r.period.since : `${r.period.since} to ${r.period.until}`} (had spend or impressions)`, fmt("num", r.delivered));
    c.add("their spend", r.spend ? fmt("money", r.spend, "INR") : null);
  } else {
    c.add(`active ${noun} right now`, fmt("num", r.active));
    c.add(`all ${noun} in the account, any status`, fmt("num", r.total_in_account));
    for (const [k, v] of Object.entries(r.by_status || {})) c.add(`${noun} with status ${k.toLowerCase().replace(/_/g, " ")}`, fmt("num", v));
  }
  return c.list;
}

/** Facts of one item's numbers (the get_entity_metrics result), with the whole account's figure beside each. */
export function factsForEntity(r, name, currency) {
  const c = collector();
  if (!r) return c.list;
  for (const m of r.metrics || []) {
    const def = metricById(m.id) || { kind: "num", label: m.label };
    c.add(`${name}: ${def.label}, ${r.period.since} to ${r.period.until}`, m.now !== null ? fmt(def.kind, m.now, currency) : null);
    c.add(`${name}: ${def.label} in the period before (${r.previous_period.since} to ${r.previous_period.until})`, m.before !== null && m.before !== undefined ? fmt(def.kind, m.before, currency) : null);
    c.add(`${name}: change in ${def.label}`, m.change_pct === null || m.change_pct === undefined ? null : signed(m.change_pct, "%"));
    c.add(`the whole account's ${def.label}, same period`, m.account !== null && m.account !== undefined ? fmt(def.kind, m.account, currency) : null);
    c.add(`${name} against the account on ${def.label}`, m.vs_account_pct === null || m.vs_account_pct === undefined ? null : signed(m.vs_account_pct, "%"));
  }
  return c.list;
}

/** Facts of a metric's trend (the get_metric_trend result). */
export function factsForTrend(r, name, currency) {
  const c = collector();
  if (!r) return c.list;
  const def = metricById(r.metric) || { kind: "num", label: r.metric };
  const who = name ? `${name}: ` : "account ";
  const unit = r.bucket === "week" ? "week" : "day";
  c.add(`${who}${def.label} in the first ${unit} (${r.first.x})`, fmt(def.kind, r.first.y, currency));
  c.add(`${who}${def.label} in the last ${unit} (${r.last.x})`, fmt(def.kind, r.last.y, currency));
  c.add(`change in ${def.label} from the first to the last ${unit}`, r.change_pct === null ? null : signed(r.change_pct, "%"));
  c.add(`best ${unit} (${r.best.x})`, fmt(def.kind, r.best.y, currency));
  c.add(`weakest ${unit} (${r.worst.x})`, fmt(def.kind, r.worst.y, currency));
  c.add("period", `${r.period.since} to ${r.period.until}`);
  return c.list;
}

/** Facts of the retargeting / prospecting split (the get_audience_split result). */
export function factsForSplit(r, currency) {
  const c = collector();
  if (!r) return c.list;
  c.add(`account spend, ${r.period.since} to ${r.period.until}`, fmt("money", r.account?.spend, currency));
  c.add("account revenue in the period", fmt("money", r.account?.revenue, currency));
  c.add("account ROAS in the period", r.account?.roas ? fmt("x", r.account.roas) : null);
  for (const [k, label] of [["retargeting", "retargeting"], ["prospecting", "prospecting"]]) {
    const g = r[k]; if (!g) continue;
    c.add(`${label}: ad sets`, fmt("num", g.ad_sets));
    c.add(`${label}: revenue`, fmt("money", g.revenue, currency));
    c.add(`${label}: share of revenue`, g.share_of_revenue_pct !== null && g.share_of_revenue_pct !== undefined ? `${g.share_of_revenue_pct}%` : null);
    c.add(`${label}: spend`, fmt("money", g.spend, currency));
    c.add(`${label}: share of spend`, g.share_of_spend_pct !== null && g.share_of_spend_pct !== undefined ? `${g.share_of_spend_pct}%` : null);
    c.add(`${label}: purchases`, fmt("num", g.purchases));
    c.add(`${label}: ROAS`, g.roas ? fmt("x", g.roas) : null);
    c.add(`${label}: cost per purchase`, g.cost_per_purchase ? fmt("money", g.cost_per_purchase, currency) : null);
    (g.campaigns || []).forEach((cm, i) => { c.add(`${label} campaign #${i + 1}`, cm.name); c.add(`${label} campaign #${i + 1}: ad sets in it that count as ${label}`, fmt("num", cm.ad_sets)); c.add(`${label} campaign #${i + 1}: spend`, fmt("money", cm.spend, currency)); c.add(`${label} campaign #${i + 1}: revenue`, fmt("money", cm.revenue, currency)); c.add(`${label} campaign #${i + 1}: ROAS`, cm.roas ? fmt("x", cm.roas) : null); });
    (g.top_ad_sets || []).forEach((a, i) => { c.add(`${label} #${i + 1} ad set`, a.name); c.add(`${label} #${i + 1}: campaign`, a.campaign); c.add(`${label} #${i + 1}: revenue`, fmt("money", a.revenue, currency)); c.add(`${label} #${i + 1}: ROAS`, a.roas ? fmt("x", a.roas) : null); if (a.why) c.add(`${label} #${i + 1}: why it counts as ${label}`, a.why); });
  }
  c.add("ad sets read", fmt("num", r.coverage?.ad_sets_read));
  c.add("ad sets classified by their audience", fmt("num", r.coverage?.classified_by?.by_audience));
  c.add("ad sets classified by their name", fmt("num", r.coverage?.classified_by?.by_name));
  c.add("ad sets with no audience signal, counted as prospecting", fmt("num", r.coverage?.classified_by?.no_signal_counted_as_prospecting));
  return c.list;
}

/** Facts of the creative-format breakdown (the get_format_breakdown result). */
export function factsForFormats(r, currency) {
  const c = collector();
  if (!r) return c.list;
  c.add(`account spend, ${r.period.since} to ${r.period.until}`, fmt("money", r.account?.spend, currency));
  c.add("account ROAS in the period", r.account?.roas ? fmt("x", r.account.roas) : null);
  (r.formats || []).forEach((f) => {
    const n = f.format;
    c.add(`${n}: ads`, fmt("num", f.ads));
    c.add(`${n}: spend`, fmt("money", f.spend, currency));
    c.add(`${n}: share of spend`, f.share_of_spend_pct !== null && f.share_of_spend_pct !== undefined ? `${f.share_of_spend_pct}%` : null);
    c.add(`${n}: purchases`, fmt("num", f.purchases));
    c.add(`${n}: ROAS`, f.roas ? fmt("x", f.roas) : null);
    c.add(`${n}: cost per purchase`, f.cost_per_purchase ? fmt("money", f.cost_per_purchase, currency) : null);
    c.add(`${n}: volume is thin`, f.thin_volume ? "yes, too few purchases or too little spend to call a winner" : "no");
  });
  c.add("ads read", fmt("num", r.coverage?.ads_read));
  c.add("ads whose format could not be read", fmt("num", r.coverage?.ads_whose_format_is_unknown));
  return c.list;
}
