// The Google media plan (the "Google Media Plan" blocks of the Shesha MTD report). Two kinds of line:
//   sales  (SERP / Dgen / Perfmax / Shopping / Display): a person types cost, CPC, CTR, AOV, ROAS (and SOI when they have it); the rest follows:
//          clicks = cost / CPC, impressions = clicks / CTR, revenue = cost x ROAS, orders = revenue / AOV, CPM, CPP, conversion rate.
//   video  (Video, the "Reach" block): cost, impressions, CTR, video views (and reach when known); CPV, CPM, clicks, CPC, VTR follow.
// A saved line is { kind, labels, values } with the typed numbers and the worked-out ones together.

export const AD_UNITS = ["SERP", "Dgen", "Perfmax", "Shopping", "Video", "Display"];
export const LABELS = [
  { key: "adUnit", label: "Ad unit" }, { key: "placement", label: "Placement" }, { key: "platform", label: "Platform" },
  { key: "targeting", label: "Targeting" }, { key: "category", label: "Category" }, { key: "buyType", label: "Buy type" },
];

// input: typed; optional: may stay blank. kind: money, count, rate (a fraction shown as %), ratio.
export const SALES_METRICS = [
  { key: "cost", label: "Total cost", kind: "money", input: true, aliases: ["total cost", "planned cost", "cost", "budget", "planned budget", "spend"] },
  { key: "impressions", label: "Impressions", kind: "count", aliases: ["impressions", "impr"] },
  { key: "clicks", label: "Clicks", kind: "count", aliases: ["clicks"] },
  { key: "ctr", label: "CTR", kind: "rate", input: true, aliases: ["ctr"] },
  { key: "cpc", label: "CPC", kind: "money", input: true, aliases: ["cpc"] },
  { key: "cpm", label: "CPM", kind: "money", aliases: ["cpm"] },
  { key: "orders", label: "Orders", kind: "count", aliases: ["orders", "purchases", "purchase"] },
  { key: "aov", label: "AOV", kind: "money", input: true, aliases: ["aov"] },
  { key: "cpp", label: "CPP", kind: "money", aliases: ["cpp", "cpo"] },
  { key: "revenue", label: "Revenue", kind: "money", aliases: ["revenue", "platform revenue"] },
  { key: "roas", label: "ROAS", kind: "ratio", input: true, aliases: ["roas"] },
  { key: "soi", label: "SOI (search impression share)", kind: "rate", input: true, optional: true, aliases: ["soi", "search impression share", "impression share"] },
  { key: "cvr", label: "Conversion rate", kind: "rate", aliases: ["conv rate", "cvr", "conversion rate"] },
];
export const VIDEO_METRICS = [
  { key: "cost", label: "Total cost", kind: "money", input: true, aliases: ["total cost", "planned cost", "cost", "budget", "spend"] },
  { key: "impressions", label: "Impressions", kind: "count", input: true, aliases: ["impressions", "impr"] },
  { key: "reach", label: "Reach", kind: "count", input: true, optional: true, aliases: ["reach"] },
  { key: "ctr", label: "CTR", kind: "rate", input: true, aliases: ["ctr"] },
  { key: "videoViews", label: "Video views", kind: "count", input: true, aliases: ["video views", "views"] },
  { key: "cpv", label: "CPV", kind: "money", aliases: ["cpv"] },
  { key: "clicks", label: "Clicks", kind: "count", aliases: ["clicks"] },
  { key: "cpc", label: "CPC", kind: "money", aliases: ["cpc"] },
  { key: "cpm", label: "CPM", kind: "money", aliases: ["cpm"] },
  { key: "vtr", label: "VTR (view rate)", kind: "rate", aliases: ["vtr", "view rate"] },
];
export const metricsFor = (kind) => (kind === "video" ? VIDEO_METRICS : SALES_METRICS);
export const inputsOf = (kind) => metricsFor(kind).filter((m) => m.input);
export const kindForUnit = (unit) => (/^video$/i.test(String(unit || "").trim()) ? "video" : "sales");

/** "Search" / "Performance Max" / "Demand Gen" ... -> the report's ad unit names (SERP, Perfmax, Dgen). Unknown names are kept. */
export function normaliseUnit(text) {
  const t = String(text ?? "").trim();
  const k = t.toLowerCase().replace(/[^a-z]+/g, "");
  if (!k) return "";
  if (["serp", "search", "searchads", "sem"].includes(k)) return "SERP";
  if (["dgen", "demandgen", "demandgeneration", "discovery"].includes(k)) return "Dgen";
  if (["perfmax", "pmax", "performancemax"].includes(k)) return "Perfmax";
  if (["shopping", "pla", "productshopping"].includes(k)) return "Shopping";
  if (["video", "youtube", "yt"].includes(k)) return "Video";
  if (["display", "gdn"].includes(k)) return "Display";
  return t;
}

const d = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? a / b : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The worked-out numbers of a line from the typed ones. Anything that cannot be worked out yet is null. */
export function derive(kind, v) {
  const x = (k) => num(v?.[k]);
  if (kind === "video") {
    const impressions = x("impressions"), cost = x("cost"), ctr = x("ctr"), views = x("videoViews");
    const clicks = impressions != null && ctr != null ? impressions * ctr : null;
    return { cost, impressions, reach: x("reach"), ctr, videoViews: views, cpv: d(cost, views), clicks, cpc: d(cost, clicks), cpm: impressions ? d(cost, impressions) * 1000 : null, vtr: d(views, impressions) };
  }
  const cost = x("cost"), cpc = x("cpc"), ctr = x("ctr"), aov = x("aov"), roas = x("roas");
  const clicks = d(cost, cpc), impressions = d(clicks, ctr), revenue = cost != null && roas != null ? cost * roas : null, orders = d(revenue, aov);
  return { cost, impressions, clicks, ctr, cpc, cpm: impressions ? d(cost, impressions) * 1000 : null, orders, aov, cpp: d(cost, orders), revenue, roas, soi: x("soi"), cvr: d(orders, clicks) };
}

/** Does every required typed number exist and is it positive? -> list of what is missing. */
export const missingInputs = (kind, v) => inputsOf(kind).filter((m) => !m.optional && !(num(v?.[m.key]) > 0)).map((m) => m.label);

/** Plan lines summed per ad unit (several lines may share one): { SERP: { cost, impressions, clicks, orders, revenue }, ... } for the report. */
export function plannedByUnit(lines) {
  const out = {};
  for (const l of lines || []) {
    const u = l.labels?.adUnit || "Other";
    const a = (out[u] ||= { cost: 0, impressions: 0, clicks: 0, orders: 0, revenue: 0, videoViews: 0, reach: 0 });
    const v = l.values || {};
    a.cost += v.cost || 0; a.impressions += v.impressions || 0; a.clicks += v.clicks || 0; a.orders += v.orders || 0; a.revenue += v.revenue || 0; a.videoViews += v.videoViews || 0; a.reach += v.reach || 0;
  }
  return out;
}
