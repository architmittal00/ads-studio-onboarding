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
  c.add("items in the scope", r.rows_in_scope);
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
  return { text: out.replace(/ {2,}/g, " ").replace(/ +([.,;:])/g, "$1"), used: [...used], unknown };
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
