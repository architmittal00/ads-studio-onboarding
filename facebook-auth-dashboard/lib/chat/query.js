import { graphGetInsights } from "../facebookGraph";
import { BREAKDOWN_GROUPS, aggregateRowMetrics, getMetric, resolveGraphFields } from "../insightsMetrics";
import { barList, dataTable, fmt, trend } from "./visuals";

// One flexible, validated way to ask Meta's Insights anything we already have access to: any metric, at any level, split by any
// supported dimension, over any period, by day/week/month, with name filters and an optional comparison with the previous period.
// Code validates the request, fetches, sums correctly (ratios are always recomputed from sums, never averaged) and returns rows or a
// time series plus a fitting chart. Questions no fixed workflow covers go through here (see engine/plan.js).

export const LEVELS = ["account", "campaign", "adset", "ad"];
export const INCREMENTS = ["none", "day", "week", "month"];
// dimension -> [Insights breakdown group, the raw fields that name the segment]
export const DIMENSIONS = {
  none: [null, []],
  device: ["impression_device", ["impression_device"]],
  age: ["age_gender", ["age"]],
  gender: ["age_gender", ["gender"]],
  age_gender: ["age_gender", ["age", "gender"]],
  placement: ["platform_placement", ["publisher_platform", "platform_position"]],
  country: ["country", ["country"]],
  region: ["region", ["region"]],
  hour: ["hourly_advertiser_tz", ["hourly_stats_aggregated_by_advertiser_time_zone"]],
};
// What can be asked for, with plain meanings (the planner is shown this list).
export const METRIC_HELP = {
  spend: "money spent", impressions: "times ads were shown", reach: "people reached (not additive over time)", frequency: "impressions per person (not additive)",
  clicks: "all clicks", inline_link_clicks: "link clicks", ctr: "link clicks / impressions (the CTR shown in Custom Views)", cpc: "cost per click", cpm: "cost per 1,000 impressions",
  landing_page_views: "page views after the click", add_to_cart: "add to carts", initiate_checkout: "checkouts started", add_payment_info: "payment info added",
  purchases: "purchases", revenue: "purchase value", roas: "revenue / spend", aov: "revenue / purchases", cost_per_purchase: "spend / purchases",
  cvr_rate: "purchases / clicks", lpv_rate: "page views / clicks", cart_rate: "add to cart / page views", ic_rate: "checkouts / page views",
  atc_to_ic_rate: "checkout / add to cart", ic_to_purchase_rate: "purchase / checkout", leads: "leads",
  hook_rate: "3-second video views / impressions", hold_rate: "video completes / 3-second views", video_p25: "25% video views", video_p50: "50% video views", video_p75: "75% video views", video_p100: "100% video views",
};
const FMT = { spend: "money", revenue: "money", cpc: "money", cpm: "money", aov: "money", cost_per_purchase: "money", roas: "x", ctr: "pct", cvr_rate: "pct", lpv_rate: "pct", cart_rate: "pct", ic_rate: "pct", atc_to_ic_rate: "pct", ic_to_purchase_rate: "pct", hook_rate: "pct", hold_rate: "pct" };
const LABEL = (k) => getMetric(k)?.label || k.replace(/_/g, " ");

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const span = (since, until) => Math.round((new Date(`${until}T00:00:00Z`) - new Date(`${since}T00:00:00Z`)) / 86400000) + 1;
const round = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const pct = (a, b) => (typeof a === "number" && typeof b === "number" && b !== 0 ? Math.round(((a - b) / Math.abs(b)) * 1000) / 10 : null);

/** -> { ok, spec } or { ok: false, errors: [...] } with messages a planner can act on. */
export function validateSpec(raw, today) {
  const errors = [];
  const s = raw && typeof raw === "object" ? raw : {};
  const level = LEVELS.includes(s.level) ? s.level : (s.level ? (errors.push(`level must be one of ${LEVELS.join(", ")}`), "account") : "account");
  const metrics = [...new Set((Array.isArray(s.metrics) ? s.metrics : []).map((m) => String(m)))].filter((m) => {
    if (METRIC_HELP[m] !== undefined && getMetric(m)) return true;
    errors.push(`unknown metric "${m}"`); return false;
  }).slice(0, 8);
  if (!metrics.length) { errors.push("metrics is empty: name at least one"); }
  const breakdown = s.breakdown === undefined || s.breakdown === null || s.breakdown === "" ? "none" : s.breakdown;
  if (!DIMENSIONS[breakdown]) errors.push(`breakdown must be one of ${Object.keys(DIMENSIONS).join(", ")}`);
  const t = s.time && typeof s.time === "object" ? s.time : {};
  const increment = INCREMENTS.includes(t.increment) ? t.increment : (t.increment ? (errors.push(`time.increment must be one of ${INCREMENTS.join(", ")}`), "none") : "none");
  let since = /^\d{4}-\d{2}-\d{2}$/.test(String(t.since || "")) ? t.since : null;
  let until = /^\d{4}-\d{2}-\d{2}$/.test(String(t.until || "")) ? t.until : null;
  if (!since || !until) {
    const n = Math.min(Math.max(Math.round(Number(t.last_n_days) || 7), 1), 365);
    until = addDays(today, -1); since = addDays(until, -(n - 1));
  }
  if (since > until) errors.push("time.since is after time.until");
  if (until > today) until = addDays(today, -1);
  const days = since <= until ? span(since, until) : 0;
  if (days > 400) errors.push("the period is longer than 400 days");
  const filter = {};
  for (const k of ["campaign_name_contains", "adset_name_contains", "ad_name_contains"]) if (s.filter && typeof s.filter[k] === "string" && s.filter[k].trim()) filter[k] = s.filter[k].trim().slice(0, 80);
  // Guard against requests that would pull millions of rows.
  if ((level === "ad" || level === "adset") && increment !== "none" && !Object.keys(filter).length) errors.push(`${level}-level by ${increment} needs a name filter (campaign_name_contains / adset_name_contains / ad_name_contains) or a coarser level`);
  if ((level === "ad" || level === "adset") && breakdown !== "none" && increment !== "none") errors.push("an ad-level or ad-set-level query cannot have both a breakdown and a time step: drop one");
  if (level === "ad" && breakdown !== "none" && days > 31 && !Object.keys(filter).length) errors.push("ad-level with a breakdown is limited to 31 days without a name filter");
  if (increment === "day" && days > 120) errors.push("daily steps are limited to 120 days: use week or month");
  const sortBy = metrics.includes(s.sort_by) ? s.sort_by : metrics[0];
  const spec = {
    level, metrics, breakdown, time: { since, until, increment }, compare_previous: s.compare_previous === true && increment === "none",
    filter, sort_by: sortBy, order: s.order === "asc" ? "asc" : "desc", top_n: Math.min(Math.max(Math.round(Number(s.top_n) || 12), 1), 25),
    min_impressions: Math.max(0, Math.round(Number(s.min_impressions) || 0)),
  };
  return errors.length ? { ok: false, errors, spec } : { ok: true, spec };
}

async function fetchRows(spec, since, until, token, accountId) {
  const [group] = DIMENSIONS[spec.breakdown];
  const g = group ? BREAKDOWN_GROUPS.find((x) => x.value === group) : null;
  const fields = resolveGraphFields([...new Set([...spec.metrics, "impressions"])], [], spec.level);
  const params = { level: spec.level, fields: fields.join(","), time_range: { since, until }, limit: 500 };
  if (g?.breakdowns?.length) params.breakdowns = g.breakdowns.join(",");
  if (spec.time.increment === "day" || spec.time.increment === "week") params.time_increment = 1;
  if (spec.time.increment === "month") params.time_increment = "monthly";
  const filtering = [];
  if (spec.filter.campaign_name_contains) filtering.push({ field: "campaign.name", operator: "CONTAIN", value: spec.filter.campaign_name_contains });
  if (spec.filter.adset_name_contains) filtering.push({ field: "adset.name", operator: "CONTAIN", value: spec.filter.adset_name_contains });
  if (spec.filter.ad_name_contains) filtering.push({ field: "ad.name", operator: "CONTAIN", value: spec.filter.ad_name_contains });
  let json;
  try {
    json = await graphGetInsights(`/${accountId}/insights`, token, filtering.length ? { ...params, filtering } : params);
  } catch (e) {
    if (!filtering.length) throw e;
    json = await graphGetInsights(`/${accountId}/insights`, token, params); // the filter is then applied here, by name
  }
  let rows = json.data || [];
  const has = (v, q) => String(v || "").toLowerCase().includes(q.toLowerCase());
  if (spec.filter.campaign_name_contains) rows = rows.filter((r) => r.campaign_name === undefined || has(r.campaign_name, spec.filter.campaign_name_contains));
  if (spec.filter.adset_name_contains) rows = rows.filter((r) => r.adset_name === undefined || has(r.adset_name, spec.filter.adset_name_contains));
  if (spec.filter.ad_name_contains) rows = rows.filter((r) => r.ad_name === undefined || has(r.ad_name, spec.filter.ad_name_contains));
  return rows;
}

const entityOf = (spec, raw) => (spec.level === "account" ? null : spec.level === "campaign" ? raw.campaign_name : spec.level === "adset" ? raw.adset_name : raw.ad_name) || null;
const segmentOf = (spec, raw) => { const f = DIMENSIONS[spec.breakdown][1]; return f.length ? f.map((x) => raw[x]).filter(Boolean).join(" / ") || "unknown" : null; };

function aggregate(rawRows, metrics) {
  const m = aggregateRowMetrics(rawRows.map((row) => ({ row, customEvents: [] })), [...new Set([...metrics, "impressions"])], []);
  const out = {};
  for (const k of metrics) out[k] = typeof m[k] === "number" && Number.isFinite(m[k]) ? m[k] : null;
  out.__impressions = Number(m.impressions) || 0;
  return out;
}

function groupRows(spec, raws) {
  const groups = new Map();
  for (const raw of raws) {
    const entity = entityOf(spec, raw); const segment = segmentOf(spec, raw);
    const key = `${entity || ""}||${segment || ""}`;
    const g = groups.get(key) || { entity, segment, raws: [] };
    g.raws.push(raw); groups.set(key, g);
  }
  return [...groups.values()];
}

/** The whole thing: validate (done by the caller) -> fetch -> group -> metrics -> chart. */
export async function runQuery(spec, ctx) {
  const { since, until, increment } = spec.time;
  const cur = ctx.currency;
  const raws = await fetchRows(spec, since, until, ctx.token, ctx.accountId);
  const notes = [];
  if (!raws.length) return { spec, period: { since, until }, rows: [], notes: ["Meta returned no rows for this request (nothing ran, or the filter matched nothing)."], visuals: [], visual_ids: [] };
  const ids = [];
  const totals = aggregate(raws, spec.metrics);
  const keys = (g) => [g.entity, g.segment].filter(Boolean).join(" | ") || "Account";

  // ── over time ──
  if (increment !== "none") {
    const lastDay = new Date(`${until}T00:00:00Z`).getTime();
    const idxOf = (iso) => { const d = Math.round((lastDay - new Date(`${iso}T00:00:00Z`).getTime()) / 86400000); return increment === "week" ? Math.floor(d / 7) : d; };
    const groups = groupRows(spec, raws);
    const spendOf = (g) => aggregate(g.raws, ["spend"]).spend || 0;
    const chosen = groups.sort((a, b) => spendOf(b) - spendOf(a)).slice(0, 4);
    if (groups.length > 4) notes.push(`${groups.length} groups matched; the 4 with the most spend are shown.`);
    const series = chosen.map((g) => {
      const byBucket = new Map();
      for (const raw of g.raws) {
        const stamp = raw.date_start; if (!stamp) continue;
        const idx = increment === "month" ? stamp.slice(0, 7) : idxOf(stamp);
        const b = byBucket.get(idx) || { raws: [], days: new Set(), stamp };
        b.raws.push(raw); b.days.add(stamp); byBucket.set(idx, b);
      }
      const order = [...byBucket.keys()].sort((a, b) => (increment === "month" ? String(a).localeCompare(String(b)) : b - a));
      const points = order.map((idx) => {
        const b = byBucket.get(idx);
        if (increment === "week" && b.days.size < 4) return null; // a part-week would look like a collapse
        const x = increment === "month" ? `${idx}-01` : increment === "week" ? new Date(lastDay - idx * 7 * 86400000).toISOString().slice(0, 10) : b.stamp;
        const m = aggregate(b.raws, spec.metrics);
        const p = { x };
        for (const k of spec.metrics) p[k] = round(m[k]);
        return p;
      }).filter(Boolean);
      const first = points[0]; const last = points[points.length - 1];
      const change = {};
      for (const k of spec.metrics) change[k] = points.length > 1 ? pct(last?.[k], first?.[k]) : null;
      return { group: keys(g), points, first_to_last_change_pct: change };
    });
    if (increment === "week") notes.push("Weekly points are full 7-day blocks ending on the date shown; blocks with fewer than 4 days are dropped.");
    for (const k of spec.metrics.slice(0, 2)) {
      const lines = series.filter((x) => x.points.length > 1).map((x) => ({ name: x.group, key: k, fmt: FMT[k] || "num", group: LABEL(k), points: x.points.map((p) => ({ x: p.x, y: p[k] })) }));
      if (lines.length) ids.push(ctx.addVisual({ ...trend(`${LABEL(k)} ${increment === "day" ? "day by day" : increment === "week" ? "week by week" : "month by month"}, ${since} to ${until}`, lines, []), must: true }, `${LABEL(k)} over time`));
    }
    return { spec, period: { since, until }, mode: "series", totals: Object.fromEntries(spec.metrics.map((k) => [k, round(totals[k])])), series, notes, visuals: ctx.takeListed(), visual_ids: ids };
  }

  // ── rows ──
  const buildRows = (rawList) => groupRows(spec, rawList).map((g) => { const m = aggregate(g.raws, spec.metrics); return { key: keys(g), entity: g.entity, segment: g.segment, m, impressions: m.__impressions }; });
  let rows = buildRows(raws);
  const floor = Math.max(spec.min_impressions, ["ctr", "cpm", "cpc", "roas", "aov", "cost_per_purchase", "cvr_rate", "hook_rate"].includes(spec.sort_by) ? Math.max(1000, totals.__impressions * 0.001) : 0);
  const small = rows.filter((r) => r.impressions < floor);
  if (small.length && small.length < rows.length) { rows = rows.filter((r) => r.impressions >= floor); notes.push(`${small.length} row${small.length === 1 ? "" : "s"} with fewer than ${Math.round(floor).toLocaleString("en-IN")} impressions left out so tiny volumes cannot rank.`); }
  const dir = spec.order === "asc" ? 1 : -1;
  const val = (r) => r.m[spec.sort_by];
  rows.sort((p, q) => { const x = val(p); const y = val(q); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return dir * (x - y); });
  const shown = rows.slice(0, spec.top_n);
  let prev = null; let prevPeriod = null;
  if (spec.compare_previous) {
    const len = span(since, until);
    prevPeriod = { since: addDays(since, -len), until: addDays(since, -1) };
    const praws = await fetchRows(spec, prevPeriod.since, prevPeriod.until, ctx.token, ctx.accountId);
    prev = new Map(buildRows(praws).map((r) => [r.key, r]));
  }
  const outRows = shown.map((r) => {
    const row = { name: r.key };
    for (const k of spec.metrics) row[k] = round(r.m[k]);
    row.impressions = Math.round(r.impressions);
    if (prev) {
      const p = prev.get(r.key);
      if (p) { row.previous = Object.fromEntries(spec.metrics.map((k) => [k, round(p.m[k])])); row.change_pct = Object.fromEntries(spec.metrics.map((k) => [k, pct(r.m[k], p.m[k])])); }
    }
    return row;
  });
  if (rows.length > shown.length) notes.push(`Showing the top ${shown.length} of ${rows.length} rows by ${spec.sort_by}.`);
  const first = spec.sort_by;
  if (shown.length > 1) ids.push(ctx.addVisual(barList(`${LABEL(first)} by ${[spec.level !== "account" ? spec.level : "", spec.breakdown !== "none" ? spec.breakdown.replace(/_/g, " ") : ""].filter(Boolean).join(" and ") || "account"}, ${since} to ${until}`, shown.map((r) => ({ label: r.key, value: Math.abs(Number(r.m[first]) || 0), text: fmt(FMT[first] || "num", r.m[first], cur) })), { note: notes[0] }), `Ranking of ${LABEL(first)}`));
  const cols = [{ key: "name", label: spec.level !== "account" || spec.breakdown !== "none" ? "Group" : "Account" }, ...spec.metrics.map((k) => ({ key: k, label: LABEL(k), align: "right" }))];
  ids.push(ctx.addVisual(dataTable(`${spec.metrics.map(LABEL).join(", ")}, ${since} to ${until}`, cols, outRows.map((r) => { const o = { name: r.name }; for (const k of spec.metrics) o[k] = prev && r.previous ? `${fmt(FMT[k] || "num", r[k], cur)} (${fmt(FMT[k] || "num", r.previous[k], cur)})` : fmt(FMT[k] || "num", r[k], cur); return o; }), prev ? `Values in brackets are the previous period, ${prevPeriod.since} to ${prevPeriod.until}.` : undefined), "Table of the results"));
  return { spec, period: { since, until }, previous_period: prevPeriod, mode: "rows", totals: Object.fromEntries(spec.metrics.map((k) => [k, round(totals[k])])), rows: outRows, notes, visuals: ctx.takeListed(), visual_ids: ids };
}
