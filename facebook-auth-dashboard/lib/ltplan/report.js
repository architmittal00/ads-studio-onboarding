import { METRICS, METRIC_BY_KEY, lineKind, OBJECTIVE_LABEL } from "./metrics";
import { totalPlan } from "../mediaPlan";

// The "Meta reporting for LT" report: what the saved media plan promised for a month next to what Meta delivered so far. Pure functions.
// A plan line holds the 19 plan values (METRICS); delivered numbers come as raw totals { spend, impressions, linkClicks, lpv, atc, ic, purchases, revenue }.

const div = (a, b) => (b > 0 && Number.isFinite(a) && Number.isFinite(b) ? a / b : null);

/** The same 19 columns as the plan, worked out from delivered totals. */
export function deliveredMetrics(t) {
  if (!t) return null;
  return {
    cost: t.spend, impressions: t.impressions, clicks: t.linkClicks, ctr: div(t.linkClicks, t.impressions), cpc: div(t.spend, t.linkClicks),
    cpm: div(t.spend, t.impressions) != null ? (t.spend / t.impressions) * 1000 : null,
    lpv: t.lpv, clickToLpv: div(t.lpv, t.linkClicks), atc: t.atc, clickToAtc: div(t.atc, t.linkClicks), ic: t.ic, atcToIc: div(t.ic, t.atc),
    icToPur: div(t.purchases, t.ic), purchases: t.purchases, revenue: t.revenue, roas: div(t.revenue, t.spend), cpp: div(t.spend, t.purchases),
    aov: div(t.revenue, t.purchases), cvr: div(t.purchases, t.linkClicks),
  };
}

const iso = (d) => d.toISOString().slice(0, 10);
/** Today's date in India (where the team works), as YYYY-MM-DD. */
export const todayIST = (now = new Date()) => iso(new Date(now.getTime() + 5.5 * 3600 * 1000));

/**
 * The days a report covers for a plan month ("2026-11"): from the 1st up to YESTERDAY (today is not over, so its numbers are partial), or to the month's end once
 * the month is over. Before the month has a complete day (before it starts, or on the 1st) there is nothing to report yet.
 */
export function reportRange(month, now = new Date()) {
  const since = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const end = iso(new Date(Date.UTC(y, m, 0)));
  const today = todayIST(now);
  const yesterday = iso(new Date(new Date(`${today}T00:00:00Z`).getTime() - 86400000));
  const monthDays = Number(end.slice(8));
  if (yesterday < since) return { since, until: end, through: null, state: "not_started", days: 0, monthDays };
  const through = yesterday < end ? yesterday : end;
  return { since, until: end, through, state: yesterday < end ? "running" : "complete", days: Number(through.slice(8)), monthDays };
}

/**
 * The report: plan lines, the plan total, delivered (the whole account for the days covered) and the summary figures.
 * One plan line: delivered sits beside it. Several lines: Meta cannot tell which line a campaign belongs to, so delivered is compared on the total only.
 */
export function buildMetaLtReport({ plan: savedPlan, delivered, range, accountName, month }) {
  // No saved plan (a brand's first month, or someone who wants only the raw numbers): a delivered-only report with nothing planned in it.
  if (!savedPlan) {
    const dm = delivered ? deliveredMetrics(delivered) : null;
    return {
      type: "meta_lt", title: "Meta reporting for LT", accountName, month, hasPlan: false, fileName: null, uploadedBy: null, uploadedAt: null,
      range, lines: [], perLineDelivered: false, total: { planned: null, delivered: dm },
      summary: { plannedBudget: null, plannedOrders: null, plannedCpo: null, deliveredOrders: dm?.purchases ?? null, deliveredCpo: dm?.cpp ?? null, budgetConsumed: null, revenueAchieved: null, projectedSpend: null },
    };
  }
  const plan = savedPlan;
  const lines = plan.lines.map((l) => ({ labels: l.labels || {}, planned: l.values }));
  const plannedTotal = lines.length === 1 ? lines[0].planned : totalPlan(lines.map((l) => l.planned));
  const dm = delivered ? deliveredMetrics(delivered) : null;
  if (dm && lines.length === 1) lines[0].delivered = dm;
  const pct = (a, b) => (a != null && b > 0 ? a / b : null);
  return {
    type: "meta_lt", title: "Meta reporting for LT", accountName, month: plan.month, hasPlan: true, fileName: plan.fileName || null, uploadedBy: plan.uploadedBy || null, uploadedAt: plan.uploadedAt || null,
    range, lines, perLineDelivered: lines.length === 1,
    total: { planned: plannedTotal, delivered: dm },
    summary: {
      plannedBudget: plannedTotal.cost, plannedOrders: plannedTotal.purchases, plannedCpo: plannedTotal.cpp,
      deliveredOrders: dm?.purchases ?? null, deliveredCpo: dm?.cpp ?? null,
      budgetConsumed: dm ? pct(dm.cost, plannedTotal.cost) : null, revenueAchieved: dm ? pct(dm.revenue, plannedTotal.revenue) : null,
      // where the month ends if spend keeps this pace (a hint, not a promise)
      projectedSpend: dm && range.days > 0 && range.state === "running" ? (dm.cost / range.days) * range.monthDays : null,
    },
  };
}

const sumOf = (list, k) => { const v = list.map((x) => x[k]).filter((x) => typeof x === "number" && Number.isFinite(x)); return v.length ? v.reduce((t, x) => t + x, 0) : null; };
const ratio = (a, b) => (a != null && b > 0 ? a / b : null);
/** The planned side of a TOF or MOF group: amounts added over its lines, ratios worked out again from the sums. */
export function reachTotals(list) {
  const cost = sumOf(list, "cost"), impressions = sumOf(list, "impressions"), clicks = sumOf(list, "clicks"), lpv = sumOf(list, "lpv"), reach = sumOf(list, "reach");
  return { cost, impressions, clicks, ctr: ratio(clicks, impressions), cpc: ratio(cost, clicks), cpm: impressions > 0 ? (cost / impressions) * 1000 : null, lpv, clickToLpv: ratio(lpv, clicks), reach, frequency: ratio(impressions, reach) };
}
/** The delivered side of a TOF or MOF group, from raw totals. */
export function reachDelivered(t) {
  const m = deliveredMetrics(t);
  return m ? { cost: m.cost, impressions: m.impressions, clicks: m.clicks, ctr: m.ctr, cpc: m.cpc, cpm: m.cpm, lpv: m.lpv, clickToLpv: m.clickToLpv } : null;
}

/**
 * The MTD report (Shesha Ayurveda - MTD report): the conversion plan against the delivered numbers of every campaign WITHOUT TOF / MOF in its name, and apart from
 * it the TOF and MOF plan lines against the campaigns that carry those letters. `delivered` is { conversion, tof, mof, daily? } (fetchDeliveredBuckets).
 * It keeps the fields the page already reads (lines, total, summary, hasPlan, range) for the conversion side and adds `reach` (TOF / MOF groups) and `daily`.
 */
export function buildMtdReport({ plan, delivered, range, accountName, month, dod = false }) {
  const all = plan?.lines || [];
  const conv = all.filter((l) => lineKind(l) === "conversion");
  const base = buildMetaLtReport({ plan: conv.length ? { ...plan, lines: conv } : null, delivered: delivered?.conversion || null, range, accountName, month });
  const groups = ["tof", "mof"].map((kind) => {
    const ls = all.filter((l) => lineKind(l) === kind);
    const d = delivered?.[kind];
    if (!ls.length && !(d && d.spend > 0)) return null;
    return { kind, label: OBJECTIVE_LABEL[kind], lines: ls.map((l) => ({ labels: l.labels || {}, planned: l.values })), planned: ls.length ? reachTotals(ls.map((l) => l.values)) : null, delivered: d ? reachDelivered(d) : null };
  }).filter(Boolean);
  const tofMofPlanned = sumOf(groups.map((g) => g.planned || {}), "cost");
  const tofMofDelivered = groups.length && delivered ? groups.reduce((t, g) => t + (g.delivered?.cost || 0), 0) : null;
  return {
    ...base, type: dod ? "meta_mtd_dod" : "meta_mtd", title: dod ? "Meta MTD report (day on day)" : "Meta MTD report", dod,
    hasPlan: all.length > 0, hasConversionPlan: base.hasPlan,
    summary: { ...base.summary, tofMofPlanned, tofMofDelivered },
    reach: { groups },
    daily: dod ? (delivered?.daily || []) : null,
  };
}

/** The report types a person can choose. One today; each says which plan it reads and builds its own report and workbook. */
export const REPORT_TYPES = [
  { id: "meta_lt", label: "Meta reporting for LT", platform: "meta", description: "Planned vs delivered for a month: Summary, Media Plan and Meta Report sheets. Without a saved plan: delivered numbers only." },
  { id: "meta_mtd", label: "Meta MTD report (with TOF / MOF)", platform: "meta", mtd: true, dod: false, description: "Summary, Media Plan and Meta Report sheets, with TOF and MOF campaigns (told by their name) reported apart from conversion campaigns." },
  { id: "meta_mtd_dod", label: "Meta MTD report + day on day", platform: "meta", mtd: true, dod: true, description: "The MTD report plus a Meta Funnel sheet with the conversion campaigns' numbers for every day (slower to make)." },
  { id: "combined_lt", label: "Meta reporting for LT + Google", platform: "meta", combined: true, description: "The basic Meta reporting for LT workbook with the paired Google Ads account added as Google Summary, Google_Report, Google Media Plan and Raw_Google sheets." },
  { id: "combined_mtd", label: "Meta + Google MTD report", platform: "meta", mtd: true, dod: false, combined: true, description: "One workbook for a brand on Meta and Google: Summary (Meta, Google and total), Media Plan, Meta_Report, Google_Report and Raw_Google. Google comes from the paired Google Ads account (Account pairs); a brand without one gets the Meta report only. A Planned column only appears where a plan was saved." },
  { id: "combined_mtd_dod", label: "Meta + Google MTD report + day on day", platform: "meta", mtd: true, dod: true, combined: true, description: "The Meta + Google report plus the Meta Funnel sheet with the conversion campaigns' numbers for every day (slower to make)." },
];
export const reportType = (id) => REPORT_TYPES.find((t) => t.id === id) || null;
export { METRICS, METRIC_BY_KEY };
