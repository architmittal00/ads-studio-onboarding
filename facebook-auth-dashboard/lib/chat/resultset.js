import { metricById } from "./metrics";

// A result set is what a data step returns: typed columns, rows, the baseline of the whole scope and what was left out. Charts and tables are drawn from it and
// the written answer is checked against it, so a table can never be sorted or labelled differently from the data. Pure: no fetching here.
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);

/** The value of a metric for a row of base measures: the measure itself, or a derived ratio (cart → purchase) computed from its parts. */
export function valueOf(metricId, base) {
  const m = metricById(metricId);
  if (m?.derive) return m.derive(base);
  const id = m?.id || metricId;
  const direct = num(base?.[id]);
  if (direct !== null) return direct;
  // a rate the row did not carry is rebuilt from its parts
  const b = base || {};
  if (id === "roas") return num(b.spend) ? num(b.revenue) / num(b.spend) : null;
  if (id === "cost_per_purchase") return num(b.purchases) ? num(b.spend) / num(b.purchases) : null;
  if (id === "ctr") return num(b.impressions) ? (num(b.inline_link_clicks) / num(b.impressions)) * 100 : null;
  if (id === "cpm") return num(b.impressions) ? (num(b.spend) / num(b.impressions)) * 1000 : null;
  if (id === "frequency") return num(b.reach) ? num(b.impressions) / num(b.reach) : null;
  return null;
}

/** Sums the base measures of rows (counts add up; ratios are recomputed from the sums by valueOf, never averaged). */
export function sumBase(rows, keys) {
  const out = {};
  for (const k of keys) out[k] = rows.reduce((t, r) => t + (num(r.base?.[k]) || 0), 0);
  return out;
}

const COUNT_KEYS = ["spend", "impressions", "purchases", "revenue", "add_to_cart", "inline_link_clicks", "reach"];

/**
 * Rows of one level inside one scope, ranked by one metric. rows: [{ id, name, parent?, base: { spend, add_to_cart, purchases, ... } }].
 * order: "asc" | "desc". Items with too little volume to read a rate from are never ranked (counted in left_out_small):
 *  - a ratio built from carts needs at least max(30, 2% of the scope's carts); other rates need at least 1% of the scope's spend.
 * -> { metric, order, baseline, floor, ranked: [{ id, name, parent, value, gap_pp?, vs_baseline_pct, missing_purchases?, base }], left_out_small, rows_in_scope }
 */
export function rankRows(rows, { metric, order = "desc", topN = 8 }) {
  const def = metricById(metric);
  if (!def) return { metric, order, baseline: null, floor: null, ranked: [], left_out_small: 0, rows_in_scope: rows.length };
  const keys = [...new Set([...COUNT_KEYS, ...(def.needs || []), def.id])];
  const total = sumBase(rows, keys);
  // a plain (non-derived) metric that is a rate (ROAS, CTR...) has its baseline recomputed from sums where we have the parts
  const baseline = def.derive ? valueOf(def.id, total) : def.id === "roas" && total.spend ? total.revenue / total.spend : def.id === "cost_per_purchase" && total.purchases ? total.spend / total.purchases : def.id === "ctr" && total.impressions ? (total.inline_link_clicks / total.impressions) * 100 : def.id === "cpm" && total.impressions ? (total.spend / total.impressions) * 1000 : null;
  const isCount = ["spend", "purchases", "revenue", "reach", "impressions"].includes(def.id);
  let floorText = null; let eligible = rows;
  if (def.needs?.includes("add_to_cart")) { const f = Math.max(30, total.add_to_cart * 0.02); floorText = `at least ${Math.ceil(f)} add to carts`; eligible = rows.filter((r) => (num(r.base?.add_to_cart) || 0) >= f); }
  else if (!isCount) { const f = total.spend * 0.01; floorText = "at least 1% of the spend"; eligible = rows.filter((r) => (num(r.base?.spend) || 0) >= f); }
  const valued = eligible.map((r) => ({ r, v: valueOf(def.id, r.base) })).filter((x) => x.v !== null);
  valued.sort((a, b) => (order === "asc" ? a.v - b.v : b.v - a.v));
  const ranked = valued.slice(0, Math.max(1, Math.min(topN, 25))).map(({ r, v }) => ({
    id: r.id, name: r.name, parent: r.parent || null, value: Math.round(v * 100) / 100, base: r.base,
    vs_baseline_pct: baseline ? Math.round(((v - baseline) / Math.abs(baseline)) * 1000) / 10 : null,
    ...(def.id === "cart_to_purchase" && baseline !== null ? { gap_pp: Math.round((v - baseline) * 10) / 10, missing_purchases: Math.round((num(r.base.add_to_cart) || 0) * (baseline / 100) - (num(r.base.purchases) || 0)) } : {}),
  }));
  return { metric: def.id, order, baseline: baseline === null ? null : Math.round(baseline * 100) / 100, floor: floorText, ranked, left_out_small: rows.length - eligible.length, rows_in_scope: rows.length };
}

/** The columns a ranking table shows next to the ranked metric: the parts of a ratio, or the usual results columns. */
export function contextColumns(metricId) {
  return metricId === "cart_to_purchase" ? ["add_to_cart", "purchases", "cart_to_purchase", "cost_per_purchase", "spend"] : [...new Set([metricId, "spend", "roas", "purchases", "cost_per_purchase"])].slice(0, 5);
}
