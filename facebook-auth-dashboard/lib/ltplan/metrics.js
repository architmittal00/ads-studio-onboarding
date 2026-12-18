// The columns of the Meta media plan and how to read them. One list drives the reader, the "did we understand it" screen, the stored plan
// and the report. `input` marks the eight numbers a person types into the plan; every other column follows from them (lib/mediaPlan.js has the
// same formulae). kind: money (₹), count, rate (a fraction shown as %), ratio (ROAS).

export const METRICS = [
  { key: "cost", label: "Planned cost", kind: "money", input: true, aliases: ["planned cost", "cost", "budget", "planned budget", "total cost", "planned spend", "spend", "planned spends"] },
  { key: "impressions", label: "Impressions", kind: "count", aliases: ["impressions", "impr", "imps", "planned impressions"] },
  { key: "clicks", label: "Clicks", kind: "count", aliases: ["clicks", "link clicks", "planned clicks"] },
  { key: "ctr", label: "CTR", kind: "rate", input: true, aliases: ["ctr", "click through rate", "click-through rate"] },
  { key: "cpc", label: "CPC", kind: "money", input: true, aliases: ["cpc", "cost per click"] },
  { key: "cpm", label: "CPM", kind: "money", aliases: ["cpm", "cost per mille", "cost per 1000 impressions"] },
  { key: "lpv", label: "LP views", kind: "count", aliases: ["lp view", "lp views", "lpv", "landing page view", "landing page views"] },
  { key: "clickToLpv", label: "Click to LPV", kind: "rate", input: true, aliases: ["click to lpv", "click to lp view", "click to landing page view", "click to lp views"] },
  { key: "atc", label: "Add to cart", kind: "count", aliases: ["atc", "add to cart", "add to carts"] },
  { key: "clickToAtc", label: "Click to ATC", kind: "rate", input: true, aliases: ["click to atc", "click to add to cart"] },
  { key: "ic", label: "Checkout initiated", kind: "count", aliases: ["checkout initiated", "checkouts initiated", "initiate checkout", "initiated checkout", "ic", "checkouts"] },
  { key: "atcToIc", label: "ATC to checkout", kind: "rate", input: true, aliases: ["atc to ic", "atc to ci", "atc to checkout", "add to cart to checkout"] },
  { key: "icToPur", label: "Checkout to purchase", kind: "rate", input: true, aliases: ["ic to pur", "ic to purchase", "ci to pur", "ci to purchase", "checkout to purchase", "checkout to pur"] },
  { key: "purchases", label: "Purchases", kind: "count", aliases: ["purchases", "purchase", "orders", "order", "planned purchases"] },
  { key: "revenue", label: "Revenue", kind: "money", aliases: ["revenue", "platform revenue", "planned revenue", "sales"] },
  { key: "roas", label: "ROAS", kind: "ratio", aliases: ["roas", "return on ad spend"] },
  { key: "cpp", label: "CPP (cost per purchase)", kind: "money", aliases: ["cpp", "cost per purchase", "cost per order", "cpo"] },
  { key: "aov", label: "AOV", kind: "money", input: true, aliases: ["aov", "average order value"] },
  { key: "cvr", label: "CVR", kind: "rate", aliases: ["cvr", "conv rate", "conversion rate", "conversion rate cvr"] },
];
export const METRIC_BY_KEY = Object.fromEntries(METRICS.map((m) => [m.key, m]));

// A TOF / MOF line is a reach plan (top / middle of the funnel): cost, impressions, clicks, CTR, CPC, CPM, LP views, click to LPV, plus frequency and reach.
// A person types cost, CPM and CTR (and, when they have them, click to LPV and frequency); the rest follows. `optional` ones may stay blank.
export const REACH_METRICS = [
  { key: "cost", label: "Planned cost", kind: "money", input: true, aliases: [] },
  { key: "impressions", label: "Impressions", kind: "count", aliases: [] },
  { key: "clicks", label: "Clicks", kind: "count", aliases: [] },
  { key: "ctr", label: "CTR", kind: "rate", input: true, aliases: [] },
  { key: "cpc", label: "CPC", kind: "money", aliases: [] },
  { key: "cpm", label: "CPM", kind: "money", input: true, aliases: [] },
  { key: "lpv", label: "LP views", kind: "count", optional: true, aliases: [] },
  { key: "clickToLpv", label: "Click to LPV", kind: "rate", input: true, optional: true, aliases: [] },
  { key: "frequency", label: "Frequency", kind: "ratio", input: true, optional: true, aliases: ["frequency", "freq", "avg frequency"] },
  { key: "reach", label: "Reach", kind: "count", optional: true, aliases: ["reach", "planned reach"] },
];

/** What a plan line is: "conversion" | "tof" | "mof". A TOF / MOF line is told by those letters standing alone in a cell (TOF, MOF, "BAU - TOF", "TOF_Reach"), not by "tofu". */
const TAG = /(^|[^a-z])(tof|mof)([^a-z]|$)/i;
export const funnelTag = (text) => { const m = TAG.exec(String(text ?? "")); return m ? m[2].toLowerCase() : null; };
export const lineKind = (line) => funnelTag(line?.labels?.objective) || line?.kind || "conversion";
export const metricsFor = (kind) => (kind === "tof" || kind === "mof" ? REACH_METRICS : METRICS);
export const OBJECTIVE_LABEL = { conversion: "Conversion", tof: "TOF", mof: "MOF" };

// text columns that describe the line (kept with the plan, never used as numbers)
export const LABELS = [
  { key: "objective", label: "Objective", aliases: ["objective"] },
  { key: "platform", label: "Platform", aliases: ["platform"] },
  { key: "targeting", label: "Targeting", aliases: ["targeting", "audience"] },
  { key: "month", label: "Month", aliases: ["month"] },
  { key: "product", label: "Product", aliases: ["product"] },
  { key: "location", label: "Location", aliases: ["location", "geo"] },
];

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const ALIAS = new Map();
for (const m of METRICS) for (const a of [m.label, ...m.aliases]) ALIAS.set(norm(a), { type: "metric", key: m.key });
for (const m of REACH_METRICS) if (m.aliases.length) for (const a of [m.label, ...m.aliases]) ALIAS.set(norm(a), { type: "metric", key: m.key });
for (const l of LABELS) for (const a of [l.label, ...l.aliases]) ALIAS.set(norm(a), { type: "label", key: l.key });

/** What a header cell means: { type: "metric" | "label", key } or null. */
export const classifyHeader = (text) => (typeof text === "string" || typeof text === "number" ? ALIAS.get(norm(text)) || null : null);

const SUFFIX = { k: 1e3, thousand: 1e3, l: 1e5, lac: 1e5, lakh: 1e5, lakhs: 1e5, m: 1e6, mn: 1e6, million: 1e6, cr: 1e7, crore: 1e7, crores: 1e7 };

/** A cell as a number: ₹ 1,00,000 / 1.2L / 5.35% / 0.0535 / 4.3. -> { value, note } | null. Rates written as a percent number (5.35) become fractions. */
export function parseValue(raw, kind) {
  if (raw === null || raw === undefined || raw === "") return null;
  let v = null; let note = "";
  if (typeof raw === "number") v = raw;
  else {
    let s = String(raw).trim().replace(/[₹$€£]|rs\.?|inr/gi, "").replace(/,/g, "").replace(/\s+/g, "");
    if (!s || /^(-|—|n\/?a|nan|#.*)$/i.test(s)) return null;
    const pct = /^(-?[\d.]+)%$/.exec(s);
    if (pct) { v = Number(pct[1]) / 100; note = `read ${pct[1]}% as ${v}`; }
    else {
      const m = /^(-?[\d.]+)([a-z]+)?$/i.exec(s);
      if (!m || !Number.isFinite(Number(m[1]))) return null;
      v = Number(m[1]);
      if (m[2]) { const mult = SUFFIX[m[2].toLowerCase()]; if (!mult) return null; v *= mult; note = `read ${raw} as ${v}`; }
    }
  }
  if (!Number.isFinite(v)) return null;
  if (kind === "rate" && v > 1 && !note) { note = `read ${v} as ${v}%`; v /= 100; }
  return { value: v, note };
}

export function formatValue(v, kind) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (kind === "rate") return `${(v * 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
  if (kind === "money") return `₹${v.toLocaleString("en-IN", { maximumFractionDigits: v < 100 ? 2 : 0 })}`;
  if (kind === "ratio") return v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return Math.round(v).toLocaleString("en-IN");
}
