// Visuals are built from tool data in code, never written by the model: the numbers on a chart are the numbers Meta returned.
// The model only chooses which visual to show and where, by writing [[v1]] in its answer.

const nf = (cur) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur || "INR", maximumFractionDigits: 0 }); } catch { return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }); } };
const nf2 = (cur) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur || "INR", maximumFractionDigits: 2 }); } catch { return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }); } };

export function fmt(kind, v, currency) {
  const n = Number(v);
  if (v === null || v === undefined || !Number.isFinite(n)) return "–";
  if (kind === "money") return Math.abs(n) >= 100 ? nf(currency).format(n) : nf2(currency).format(n);
  if (kind === "pct") return `${n.toFixed(Math.abs(n) >= 10 ? 1 : 2)}%`;
  if (kind === "x") return `${n.toFixed(2)}x`;
  if (kind === "num") return new Intl.NumberFormat("en-IN", { maximumFractionDigits: n >= 100 ? 0 : 1 }).format(n);
  return String(n);
}

const pctDelta = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? ((a - b) / Math.abs(b)) * 100 : null);

// metric -> [label, format, lowerIsBetter]
const KPI_SPEC = {
  spend: ["Spend", "money", false], revenue: ["Revenue", "money", false], purchases: ["Purchases", "num", false], roas: ["ROAS", "x", false],
  cost_per_purchase: ["Cost per purchase", "money", true], aov: ["AOV", "money", false], cpm: ["CPM", "money", true], ctr: ["CTR", "pct", false], cvr: ["Click → purchase", "pct", false],
};

// Tiles for "did delivery change": how much was shown, to how many people, how often, at what price. More repeats per person reads as worse.
export const DELIVERY_KPI = {
  impressions: ["Impressions", "num", false], reach: ["People reached", "num", false], frequency: ["Frequency", "num", true],
  cpm: ["CPM", "money", true], spend: ["Spend", "money", false], ctr: ["CTR", "pct", false],
};

/** Two-period headline tiles. Colour follows what is good (a lower cost per purchase is green). */
export function kpiCompare(title, a, b, currency, labels = ["This period", "Previous"], spec = KPI_SPEC) {
  const items = Object.entries(spec).map(([key, [label, kind, lowerBetter]]) => {
    const va = Number(a[key]); const vb = Number(b[key]);
    const d = pctDelta(va, vb);
    return { label, value: fmt(kind, va, currency), prev: fmt(kind, vb, currency), delta_pct: d === null ? null : Math.round(d * 10) / 10, good: d === null || Math.abs(d) < 1 || key === "spend" ? null : lowerBetter ? d < 0 : d > 0 };
  }).filter((i) => i.value !== "–");
  return { type: "kpis", title, labels, items };
}

/** ROAS = AOV x (purchases/clicks) x (clicks/impressions) x (impressions/spend). Splitting the log change gives each driver's exact share. */
export function driverBridge(a, b) {
  const get = (t) => ({ spend: Number(t.spend), revenue: Number(t.revenue), purchases: Number(t.purchases), clicks: Number(t.inline_link_clicks), impressions: Number(t.impressions) });
  const x = get(a); const y = get(b);
  const ok = [x, y].every((t) => t.spend > 0 && t.revenue > 0 && t.purchases > 0 && t.clicks > 0 && t.impressions > 0);
  if (!ok) return null;
  const ratio = {
    aov: (x.revenue / x.purchases) / (y.revenue / y.purchases),
    conv: (x.purchases / x.clicks) / (y.purchases / y.clicks),
    ctr: (x.clicks / x.impressions) / (y.clicks / y.impressions),
    reach: (x.impressions / x.spend) / (y.impressions / y.spend), // cheaper reach = more impressions per rupee
  };
  const roasRatio = (x.revenue / x.spend) / (y.revenue / y.spend);
  const total = (roasRatio - 1) * 100;
  const L = Math.log(roasRatio);
  const names = { aov: "Order value (AOV)", conv: "Click → purchase rate", ctr: "Click-through (CTR)", reach: "Cost of reach (CPM)" };
  const share = (r) => (Math.abs(L) < 1e-9 ? 0 : (Math.log(r) / L) * total);
  const contributions = Object.fromEntries(Object.keys(ratio).map((k) => [k, Math.round(share(ratio[k]) * 10) / 10]));
  const roasA = x.revenue / x.spend; const roasB = y.revenue / y.spend;
  const stepOf = (r) => (Math.abs(L) < 1e-9 ? 0 : (Math.log(r) / L) * (roasA - roasB)); // ROAS points, shares of the log change add up exactly
  const steps = Object.keys(ratio).map((k) => ({ label: names[k], delta: Math.round(stepOf(ratio[k]) * 100) / 100 }));
  return { contributions_pp: contributions, total_roas_change_pct: Math.round(total * 10) / 10, visual: { type: "waterfall", title: "What moved ROAS", unit: "x", start: { label: "Before", value: Math.round(roasB * 100) / 100 }, steps, end: { label: "Now", value: Math.round(roasA * 100) / 100 }, note: `ROAS = order value × click-to-purchase rate × click-through × reach per rupee. Each step is that driver's share of the ${total > 0 ? "+" : ""}${total.toFixed(1)}% change.` } };
}

export function dataTable(title, columns, rows, note) {
  return { type: "table", title, columns, rows, ...(note ? { note } : {}) };
}

export function barList(title, items, { unit = "", note } = {}) {
  return { type: "bars", title, unit, items, ...(note ? { note } : {}) };
}

/** Small multiples over time. markers: [{date, label}] drawn as dashed vertical lines (events the person told us about). */
export function trend(title, series, markers = [], note) {
  return { type: "trend", title, series, markers, ...(note ? { note } : {}) };
}

export const STAGES = [
  { key: "impressions", label: "Impressions" },
  { key: "inline_link_clicks", label: "Link clicks" },
  { key: "landing_page_views", label: "Landing page views" },
  { key: "add_to_cart", label: "Add to cart" },
  { key: "initiate_checkout", label: "Initiate checkout" },
  { key: "purchases", label: "Purchases" },
];

// healthy / acceptable floors (cold traffic), from the product's own benchmark table
export const BENCH = {
  ctr: { label: "CTR", healthy: 2, ok: 1, text: ">2%" },
  click_lpv: { label: "Click → page view", healthy: 70, ok: 50, text: ">70%" },
  lpv_atc: { label: "Page view → add to cart", healthy: 10, ok: 6, text: ">10%" },
  atc_ic: { label: "Cart → checkout", healthy: 70, ok: 50, text: ">70%" },
  ic_purchase: { label: "Checkout → purchase", healthy: 60, ok: 40, text: ">60%" },
};
export const statusOf = (rate, b) => (!Number.isFinite(rate) ? "n/a" : rate >= b.healthy ? "healthy" : rate >= b.ok ? "acceptable" : "problem");

// ── more widgets ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Scale / fix / cut map: each dot is a campaign, ad set or ad (x = spend, y = ROAS), split by the account average and median spend. */
export function quadrant(title, rows, { avgRoas, currency, note } = {}) {
  const pts = rows.filter((r) => Number.isFinite(r.spend) && Number.isFinite(r.roas) && r.spend > 0);
  if (pts.length < 4 || !avgRoas) return null;
  const sorted = [...pts].map((p) => p.spend).sort((a, b) => a - b);
  const midX = sorted[Math.floor(sorted.length / 2)];
  const quad = (p) => (p.roas >= avgRoas ? (p.spend >= midX ? "protect" : "scale") : (p.spend >= midX ? "fix" : "cut"));
  return { type: "quadrant", title, avgRoas: Math.round(avgRoas * 100) / 100, midX, points: pts.slice(0, 40).map((p) => ({ name: p.name, x: p.spend, y: Math.round(p.roas * 100) / 100, quad: quad(p), xText: fmt("money", p.spend, currency), yText: fmt("x", p.roas) })), note: note || "Right of the line = above median spend; above the line = better than the account's average ROAS." };
}

/** Compare table with a coloured change and a bar per cell: now, before, % change; the colour knows lower cost is good. */
export function movers(title, columns, rows, note) {
  return { type: "movers", title, columns, rows, ...(note ? { note } : {}) };
}

/** Side-by-side cards (one per segment): headline metrics with their change. */
export function segmentCards(title, items, note) {
  return { type: "cards", title, items, ...(note ? { note } : {}) };
}

/** Where a series changes level most clearly (a simple two-mean split): { index, effectPct } or null. */
export function detectBreak(values) {
  const v = values.map((x) => (Number.isFinite(x) ? x : null));
  const n = v.length;
  if (n < 8) return null;
  const mean = (arr) => { const a = arr.filter((x) => x !== null); return a.length ? a.reduce((t, x) => t + x, 0) / a.length : null; };
  let best = null;
  for (let i = 3; i <= n - 3; i++) {
    const m1 = mean(v.slice(0, i)); const m2 = mean(v.slice(i));
    if (!m1 || m2 === null) continue;
    const effect = (m2 - m1) / m1;
    const score = Math.abs(effect) * Math.sqrt(Math.min(i, n - i));
    if (!best || score > best.score) best = { index: i, effect, score };
  }
  return best && Math.abs(best.effect) >= 0.12 ? { index: best.index, effectPct: Math.round(best.effect * 1000) / 10 } : null;
}
