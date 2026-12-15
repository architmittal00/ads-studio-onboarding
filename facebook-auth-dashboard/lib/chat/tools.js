import { readPage } from "./pageReader";
import { capturePage } from "./screenshot";
import { reviewScreens } from "./vision";
import { saveFact, saveImage } from "./chatDb";
import { DIMENSIONS, INCREMENTS, LEVELS, METRIC_HELP, runQuery, validateSpec } from "./query";
import { FACT_KEYS, FACT_KEY_IDS, cleanFactValue } from "./accountContext";
import { extractLandingPageLabel, fetchAdDetails, fetchPostLandingUrls } from "../adCreativeDetails";
import { WEEKDAYS, creativeGrid, heatmap, weekdayOf } from "./widgets";
import { createdIn, nameHas, rankCartCohorts } from "./engine/guards";
import { RANK_METRICS, metricById } from "./metrics";
import { contextColumns, rankRows, valueOf } from "./resultset";
import { BENCH, DELIVERY_KPI, STAGES, barList, dataTable, detectBreak, driverBridge, fmt, kpiCompare, movers, quadrant, segmentCards, statusOf, trend } from "./visuals";
import { graphGet, graphGetAllPages, graphGetInsights } from "../facebookGraph";
import { fetchActivities } from "../activityLog";
import { describeChangeDetail } from "../activityChangeDetail";
import { BREAKDOWN_GROUPS, aggregateRowMetrics, deriveRowMetrics, getMetric, resolveGraphFields } from "../insightsMetrics";

// The compact, read-only tools an RCA agent gets. Each returns a SMALL summary (never raw
// tables) and does the arithmetic in code: models are unreliable at date maths and at maths over many rows.

const FUNNEL_KEYS = ["spend", "impressions", "clicks", "inline_link_clicks", "ctr", "cpc", "cpm", "frequency", "reach", "landing_page_views", "add_to_cart", "initiate_checkout", "add_payment_info", "purchases", "revenue", "roas", "cost_per_purchase", "aov", "lpv_rate", "cart_rate", "ic_rate", "ic_to_purchase_rate", "cvr_rate"];
const ROW_KEYS = ["spend", "impressions", "reach", "clicks", "inline_link_clicks", "ctr", "cpc", "cpm", "frequency", "purchases", "revenue", "roas", "cost_per_purchase", "aov", "landing_page_views", "add_to_cart", "initiate_checkout"];
const NAME_FIELD = { campaign: "campaign_name", adset: "adset_name", ad: "ad_name" };
const ID_FIELD = { campaign: "campaign_id", adset: "adset_id", ad: "ad_id" };
const MAX_TOOL_CHARS = 9000;

const round = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : v ?? null);
const roundObj = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));


/**
 * Audience overlap between campaigns, measured: the unique reach of two campaigns TOGETHER (one Insights query filtered to both, which Meta de-duplicates) against their reach one by one.
 * overlap = reachA + reachB - reach(A and B). -> pairs, biggest overlap share first.
 */
export function rankOverlaps(singles, unions) {
  const out = [];
  for (const u of unions) {
    const a = singles[u.a]; const b = singles[u.b];
    if (!a || !b || !(u.reach > 0)) continue;
    const overlap = Math.max(0, a.reach + b.reach - u.reach);
    const smaller = Math.min(a.reach, b.reach);
    out.push({ a: a.name, b: b.name, a_id: u.a, b_id: u.b, reach_a: a.reach, reach_b: b.reach, reach_together: u.reach, overlap_reach: overlap, overlap_pct_of_smaller: smaller > 0 ? Math.round((overlap / smaller) * 1000) / 10 : null, overlap_pct_of_a: a.reach > 0 ? Math.round((overlap / a.reach) * 1000) / 10 : null, overlap_pct_of_b: b.reach > 0 ? Math.round((overlap / b.reach) * 1000) / 10 : null });
  }
  return out.sort((x, y) => (y.overlap_pct_of_smaller || 0) - (x.overlap_pct_of_smaller || 0));
}

/** Short, still distinguishable labels for long names that share a prefix / suffix ("SR1503_Shesha_All Products_2026_..."): the shared words are dropped, each name is cut to `max` characters. */
export function distinctLabels(names, max = 36) {
  const uniq = [...new Set(names.map((n) => String(n || "")))];
  const toks = uniq.map((n) => n.split(/(?<=[_\s])/));
  // a word that most of the names contain says nothing about which one is which
  const count = new Map(); for (const t of toks) for (const w of new Set(t.map((x) => x.trim().toLowerCase()))) count.set(w, (count.get(w) || 0) + 1);
  const shared = (w) => uniq.length > 2 && (count.get(w.trim().toLowerCase()) || 0) >= Math.ceil(uniq.length * 0.75);
  const out = new Map();
  uniq.forEach((n, i) => {
    const keep = toks[i].filter((w) => !shared(w));
    const t = (keep.length >= 2 ? keep.join("") : toks[i].join("")).replace(/^[_\s]+|[_\s]+$/g, "");
    out.set(n, t.length > max ? `${t.slice(0, max - 1).trim()}…` : t);
  });
  return (n) => out.get(String(n || "")) || String(n || "").slice(0, max);
}

/** Today in the ad account's own time zone (Meta's "yesterday" is the account's), as YYYY-MM-DD. */
export function todayIn(timeZone) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** "Last N days" = N complete days ending yesterday. The model never does date maths itself. */
function periodOf(args, today, which = "a") {
  const n = Math.min(Math.max(Number(args.last_n_days) || 7, 1), 90);
  const yesterday = addDays(today, -1);
  if (which === "a") return args.since && args.until ? { since: args.since, until: args.until } : { since: addDays(yesterday, -(n - 1)), until: yesterday };
  const a = periodOf(args, today, "a");
  const len = Math.round((new Date(`${a.until}T00:00:00Z`) - new Date(`${a.since}T00:00:00Z`)) / 86400000) + 1;
  return { since: addDays(a.since, -len), until: addDays(a.since, -1) };
}

// The same report asked twice within a few minutes (a follow-up, the verifier's retry, two skills reading the same period) is read from Meta once. Reports only (never statuses or settings), kept per warm server instance, copied on the way out.
const REPORT_TTL_MS = 180000;
const reportCache = new Map();
async function insightRows(ctx, level, period, opts = {}) {
  const o = opts || {};
  const key = JSON.stringify([ctx.accountId, level, period?.since, period?.until, o.breakdown || "none", o.keys || null, !!o.daily, o.campaignIds || null, o.adsetIds || null, o.entityIds || null, !!o.allStatuses, o.topBySpend || 0]);
  const hit = reportCache.get(key);
  if (hit && Date.now() - hit.at < REPORT_TTL_MS) return structuredClone(hit.rows);
  const rows = await insightRowsRaw(ctx, level, period, o);
  if (Array.isArray(rows)) {
    if (reportCache.size > 120) reportCache.delete(reportCache.keys().next().value);
    reportCache.set(key, { at: Date.now(), rows: structuredClone(rows) });
  }
  return rows;
}
async function insightRowsRaw(ctx, level, period, { breakdown = "none", keys = ROW_KEYS, daily = false, campaignIds = null, adsetIds = null, entityIds = null, allStatuses = false, topBySpend = 0 } = {}) {
  // Meta already answered "service temporarily unavailable" for this question: the next reads fail at once instead of each waiting out four more attempts (which ran past the function's time limit).
  if (ctx.metaDown) throw new Error("Service temporarily unavailable: Meta is not answering right now [skipped]");
  const group = BREAKDOWN_GROUPS.find((g) => g.value === breakdown) || BREAKDOWN_GROUPS[0];
  const fields = resolveGraphFields(keys, [], level === "account" ? "account" : level);
  const params = { level: level === "account" ? "account" : level, fields: fields.join(","), time_range: { since: period.since, until: period.until }, limit: 500 };
  if (group.breakdowns.length) params.breakdowns = group.breakdowns.join(",");
  if (daily) params.time_increment = 1;
  const filters = [];
  if (campaignIds?.length) filters.push({ field: "campaign.id", operator: "IN", value: campaignIds });
  if (adsetIds?.length) filters.push({ field: "adset.id", operator: "IN", value: adsetIds });
  // Meta leaves deleted and archived items out of a level report unless asked: a campaign's own total then includes spend its listed ads do not add up to.
  if (allStatuses && level !== "account") filters.push({ field: `${level}.effective_status`, operator: "IN", value: ["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"] });
  if (filters.length) params.filtering = filters;
  if (entityIds?.length && level !== "account") params.filtering = [{ field: `${level}.id`, operator: "IN", value: entityIds }];
  // The biggest spenders first, one page: a ranking over a whole account's ads must not read thousands of rows. The caller says how much of the spend that covers.
  if (topBySpend) {
    params.sort = ["spend_descending"]; params.limit = topBySpend;
    const first = await graphGet(`/${ctx.accountId}/insights`, ctx.token, params);
    if (!first?.report_run_id) return first?.data || [];
    delete params.sort; params.limit = 500;
  }
  try {
    const json = await graphGetInsights(`/${ctx.accountId}/insights`, ctx.token, params);
    return json.data || [];
  } catch (e) {
    // A big account's ad / ad set report sometimes fails as a whole ("reduce the amount of data", a generic Meta error). Ask again for only the biggest spenders, smaller each time, instead of giving the person nothing.
    if (e?.name === "Cancelled") throw e;
    const serviceError = /temporarily unavailable|intermittent error|\bcode 2\b/i.test(String(e?.message));
    // Meta's "intermittent error" is often a heavy ad / ad set report: ask for fewer rows first. Only when the smaller reads fail too is Meta treated as down for this turn.
    if (level === "account") { if (serviceError) ctx.metaDown = true; throw e; }
    let last = e;
    for (const limit of [150, 60]) {
      try {
        const json = await graphGet(`/${ctx.accountId}/insights`, ctx.token, { ...params, sort: ["spend_descending"], limit });
        if (json?.data?.length) { (ctx.softGaps ||= []).push(`Meta could not return every ${level} for this window, so only the ${json.data.length} biggest spenders were read.`); return json.data; }
      } catch (e2) { last = e2; }
    }
    if (/temporarily unavailable|intermittent error|\bcode 2\b/i.test(String(last?.message))) ctx.metaDown = true;
    throw last;
  }
}

const labelOf = (raw, level, group) => {
  const base = level === "account" ? "Account" : raw[NAME_FIELD[level]] || raw[ID_FIELD[level]] || "?";
  const parts = [];
  for (const b of (BREAKDOWN_GROUPS.find((g) => g.value === group) || {}).breakdowns || []) parts.push(raw[b]);
  return parts.length ? `${base} | ${parts.join(" / ")}` : base;
};

const RATE_METRICS = new Set(["ctr", "cpm", "cpc", "roas", "cost_per_purchase", "aov", "frequency"]);

function topRows(raws, level, { keys, top_n = 12, sort_by = "spend", breakdown = "none" }) {
  let derived = raws.map((raw) => ({ label: labelOf(raw, level, breakdown), id: level !== "account" && breakdown === "none" ? raw[ID_FIELD[level]] : undefined, date: raw.date_start, m: deriveRowMetrics(raw, keys, []) }));
  const sortKey = keys.includes(sort_by) ? sort_by : "spend";
  // A ranking by a RATE (CTR, ROAS, cost per purchase...) is meaningless on tiny rows (1 impression, 1700% CTR): require real volume.
  if (RATE_METRICS.has(sortKey) && keys.includes("impressions")) {
    const total = derived.reduce((t, d) => t + (Number(d.m.impressions) || 0), 0);
    const floor = Math.max(1000, total * 0.001);
    const kept = derived.filter((d) => (Number(d.m.impressions) || 0) >= floor && (Number(d.m.spend) || 0) > 0);
    if (kept.length) derived = kept;
  }
  derived.sort((a, b) => (Number(b.m[sortKey]) || 0) - (Number(a.m[sortKey]) || 0));
  return derived.slice(0, Math.min(Math.max(Number(top_n) || 12, 1), 25)).map((d) => ({ name: d.label, ...(d.id ? { id: String(d.id) } : {}), ...(d.date ? { date: d.date } : {}), ...roundObj(d.m) }));
}

function totalsOf(raws, keys) {
  return roundObj(aggregateRowMetrics(raws.map((row) => ({ row, customEvents: [] })), keys, []));
}

// A big account has thousands of ads: asking Meta for all of them in two periods does not finish in time. Ad and ad set
// questions are scoped to the highest-spending campaigns, and the answer says so (and how much of the spend that covers).
async function scopeFor(ctx, level, period, n = 6) {
  if (level === "campaign" || level === "account") return { campaignIds: null, scope: null };
  const camps = await insightRows(ctx, "campaign", period, { keys: ["spend"] });
  const sorted = camps.map((c) => ({ id: c.campaign_id, spend: Number(c.spend) || 0 })).sort((x, y) => y.spend - x.spend);
  const total = sorted.reduce((t, c) => t + c.spend, 0);
  const top = sorted.slice(0, n);
  const covered = top.reduce((t, c) => t + c.spend, 0);
  return { campaignIds: top.map((c) => c.id), scope: `${level}s inside the ${top.length} highest-spend campaigns of ${sorted.length} (${total ? Math.round((covered / total) * 100) : 0}% of spend in this period)` };
}

// The agent may only open web addresses a person gave in this conversation, or that the account's own ads send traffic to.
// (A model left alone guesses addresses from the brand name, and opens the wrong site.)
export const hostOf = (u) => { try { return new URL(String(u)).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
export const urlsIn = (text) => String(text || "").match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
function assertAllowedUrl(ctx, url) {
  const host = hostOf(url);
  if (host && ctx.allowedHosts?.has(host)) return;
  throw new Error("That web address was not given by the person and is not one of the pages this account's ads send traffic to, so I will not open it. Call get_landing_pages to find the real pages, or ask the person for their website address.");
}

// A visual is registered on the turn and the model is told its id, so it can place it in the answer with [[v1]].
export const addVisual = (ctx, visual, what) => {
  const id = `v${ctx.visuals.length + 1}`;
  const scope = ctx.refreshTag;
  const tagged = scope ? { ...visual, id, refresh: { tool: scope.tool, args: scope.args, pick: { type: visual.type, n: (scope.seen[visual.type] = (scope.seen[visual.type] ?? -1) + 1) }, days: scope.days } } : { ...visual, id };
  ctx.visuals.push(tagged);
  (ctx.listed ||= []).push({ id, what });
  return id;
};
const takeListed = (ctx) => { const l = ctx.listed || []; ctx.listed = []; return l; };

const pctChange = (a, b) => (typeof a === "number" && typeof b === "number" && b !== 0 ? round(((a - b) / Math.abs(b)) * 100) : null);

export const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "get_performance",
      description: "Performance of the ad account for one period, as totals plus the top rows. Use for 'what is happening' questions, breakdowns (age, placement, region…) and daily trends. Dates are handled for you: give last_n_days (N complete days ending yesterday) or since/until.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["account", "campaign", "adset", "ad"] },
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 7." },
          since: { type: "string", description: "YYYY-MM-DD (optional, with until)" },
          until: { type: "string", description: "YYYY-MM-DD (optional)" },
          breakdown: { type: "string", enum: BREAKDOWN_GROUPS.map((g) => g.value), description: "Slice the rows by this dimension. Default none." },
          daily: { type: "boolean", description: "One row per day (a trend chart of spend, ROAS, purchases, CPM). Default false." },
          mark_dates: { type: "array", description: "With daily: dates to mark on the chart, e.g. changes the person told you about.", items: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD" }, label: { type: "string" } }, required: ["date"] } },
          sort_by: { type: "string", description: "Metric to rank rows by. Default spend." },
          top_n: { type: "integer", description: "Rows to return, max 25. Default 12." },
        },
        required: ["level"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "compare_periods",
      description: "The main RCA tool. Compares the last N days with the N days before them and does the maths in code: account totals and funnel for both periods with % change, plus the entities (campaign/adset/ad, optionally by breakdown) that moved the most in spend, purchases and revenue, each with its own period A vs B ROAS, cost per purchase, CTR, CPM.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["campaign", "adset", "ad"], description: "Which entities to rank. Default campaign." },
          last_n_days: { type: "integer", description: "Length of each period, 1-90. Default 7. Period A ends yesterday; period B is the same length just before it." },
          since: { type: "string", description: "YYYY-MM-DD: start of period A (optional, with until). Period B is the same length just before it. Use for 'since the 23rd' style questions." },
          until: { type: "string", description: "YYYY-MM-DD: end of period A (optional)." },
          breakdown: { type: "string", enum: BREAKDOWN_GROUPS.map((g) => g.value), description: "Optional: compare by age_gender, platform_placement, region, impression_device…" },
          top_n: { type: "integer", description: "Entities to return, max 15. Default 8." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_funnel",
      description: "The conversion funnel (impressions, clicks, landing page views, add to cart, initiate checkout, purchases) for a period, with every stage rate, the benchmark, a healthy/acceptable/problem status, the biggest leak ranked, and the money wasted on the click→page-view leak. Optionally the same funnel for the previous period of equal length, and a split by campaign or device. Use it for conversion/CRO questions.",
      parameters: {
        type: "object",
        properties: {
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 14." },
          since: { type: "string", description: "YYYY-MM-DD (optional, with until)" },
          until: { type: "string", description: "YYYY-MM-DD (optional)" },
          compare: { type: "boolean", description: "Also return the previous period of equal length. Default true." },
          split_by: { type: "string", enum: ["none", "campaign", "device"], description: "Show each stage rate per campaign or per device. Default none." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "count_items",
      description: "HOW MANY campaigns, ad sets or ads there are: mode 'delivered' counts the items that had spend in a period (live on a day, over a week); mode 'active_now' counts the items whose status is ACTIVE right now (and gives the counts of every status). A real count of everything, not the length of a ranked list.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["campaign", "adset", "ad"] },
          mode: { type: "string", enum: ["delivered", "active_now"] },
          last_n_days: { type: "integer", description: "1-90, ending yesterday (delivered mode). Default 1." },
          since: { type: "string" }, until: { type: "string" },
        },
        required: ["level", "mode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_metric_trend",
      description: "How ONE metric moved over a period, for the whole account or for one campaign / ad set / ad: its value day by day or week by week, the first and last value, the change, and the best and worst point. Use it for 'how has my ROAS trended', 'show CTR day by day for campaign X'.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["account", "campaign", "adset", "ad"] },
          id: { type: "string", description: "Numeric id (not for the account)." },
          metric: { type: "string", enum: [...RANK_METRICS, "aov"] },
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 30." }, since: { type: "string" }, until: { type: "string" },
          bucket: { type: "string", enum: ["day", "week"], description: "Default week for periods over 14 days, else day." },
        },
        required: ["metric"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_entity_metrics",
      description: "The numbers of ONE campaign, ad set or ad (given its id) for a period: each asked metric now, in the equal period before, and for the whole account in the same period (so it can be compared). Use it for 'how is campaign X doing', 'what is its CPA', 'how does it compare to the account'.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["campaign", "adset", "ad"] },
          id: { type: "string", description: "Numeric id of the item." },
          metrics: { type: "array", items: { type: "string", enum: [...RANK_METRICS, "aov"] }, description: "1-6 metrics." },
          last_n_days: { type: "integer" }, since: { type: "string" }, until: { type: "string" },
        },
        required: ["level", "id", "metrics"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_account_metrics",
      description: "The whole ad account's own numbers for a period (ROAS, cost per purchase, spend, CTR, CPM, purchases, revenue, frequency, reach, impressions, AOV, cart-to-purchase rate), each with the equal period before it. Use it for 'what was my ROAS / cost per purchase / spend ... (for the account, last week, 1-7 Dec)'.",
      parameters: {
        type: "object",
        properties: {
          metrics: { type: "array", items: { type: "string", enum: [...RANK_METRICS, "aov"] }, description: "1-4 metrics." },
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 7." },
          since: { type: "string", description: "YYYY-MM-DD (with until)" }, until: { type: "string" },
        },
        required: ["metrics"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "rank_entities",
      description: "Rank campaigns, ad sets or ads (inside one campaign or ad set when an id is given, else across the whole account) by any ranking metric, including derived ratios such as cart-to-purchase rate (purchases per add to cart). Items with too little volume are left out of the ranking and counted. Use it for 'which ads in campaign X have the worst / best <metric>' and for any ranking inside a named scope.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["campaign", "adset", "ad"], description: "What to rank." },
          campaign_id: { type: "string", description: "Only items inside this campaign (numeric id)." },
          adset_id: { type: "string", description: "Only items inside this ad set (numeric id)." },
          metric: { type: "string", enum: RANK_METRICS },
          order: { type: "string", enum: ["asc", "desc"], description: "asc = lowest first. Default desc." },
          top_n: { type: "integer", description: "1-25. Default 8." },
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 14." },
          since: { type: "string" }, until: { type: "string" },
        },
        required: ["level", "metric"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_cart_leak",
      description: "WHERE people add to cart but do not buy: the cart-to-purchase rate (purchases per add to cart) of every cohort (device, age, gender, placement, campaign, ad set) against the account's own rate, ranked by how many purchases each cohort is missing versus that rate. Cohorts with too few carts are left out of the ranking. Use it for 'who adds to cart but does not buy', cart abandonment, ATC to purchase questions, which audience or ad set leaks carts.",
      parameters: {
        type: "object",
        properties: {
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 14." },
          since: { type: "string", description: "YYYY-MM-DD (optional, with until)" },
          until: { type: "string", description: "YYYY-MM-DD (optional)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_breakdown",
      description: "The metric set (impressions share, CTR, CPM, spend, purchases, ROAS, AOV, cost per purchase) cut by ONE dimension for the whole account (device, age, gender, placement, region or country), aggregated across all campaigns, with each segment's share of impressions, CTR, CPM, spend, purchases, ROAS, cost per purchase, and (optionally) the change versus the previous period and how much each segment contributed to the account's CTR change (rate effect vs mix effect). Tiny segments are reported separately, never ranked. Use for 'break down X by device / age / placement / region' and 'is the change specific to one segment'.",
      parameters: {
        type: "object",
        properties: {
          dimension: { type: "string", enum: ["device", "age", "gender", "placement", "region", "country"] },
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 14." },
          since: { type: "string", description: "YYYY-MM-DD (optional, with until)" },
          until: { type: "string", description: "YYYY-MM-DD (optional)" },
          compare: { type: "boolean", description: "Also the previous period of equal length. Default true." },
        },
        required: ["dimension"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_segment_trend",
      description: "How metrics MOVE OVER TIME for segments (a device, an age group, a placement, a region): weekly (or daily) ROAS, AOV, CTR, CPM, cost per purchase, spend and purchases for the segments asked for (e.g. iphone vs android), as a time series with first-to-last change, drawn as lines. Use for 'trend', 'week by week', 'over the last N days', 'has X improved' questions about a segment. Names are matched loosely ('android' covers android_smartphone and android_tablet).",
      parameters: {
        type: "object",
        properties: {
          dimension: { type: "string", enum: ["device", "age", "gender", "placement", "country"] },
          segments: { type: "array", items: { type: "string" }, description: "Names to follow, e.g. [\"iphone\", \"android\"]. Empty = the three biggest by spend." },
          last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 30." },
          bucket: { type: "string", enum: ["week", "day"], description: "Default week (day for 14 days or less)." },
          metrics: { type: "array", items: { type: "string", enum: ["roas", "aov", "ctr", "cpm"] }, description: "Which metrics to DRAW (the numbers for all are returned). Default roas." },
        },
        required: ["dimension"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_insights",
      description: "The general-purpose data question: any metric at any level, split by any dimension, over any period, by day / week / month, with name filters and an optional comparison with the previous period. Ratios are recomputed from sums. Use it for any data question the specific tools do not already cover.",
      parameters: {
        type: "object",
        properties: {
          level: { type: "string", enum: LEVELS },
          metrics: { type: "array", items: { type: "string", enum: Object.keys(METRIC_HELP) } },
          breakdown: { type: "string", enum: Object.keys(DIMENSIONS), description: "none, device, age, gender, age_gender, placement, country, region, hour" },
          time: { type: "object", properties: { last_n_days: { type: "integer" }, since: { type: "string" }, until: { type: "string" }, increment: { type: "string", enum: INCREMENTS } } },
          compare_previous: { type: "boolean", description: "Also the previous period of equal length (not with a time step)." },
          filter: { type: "object", properties: { campaign_name_contains: { type: "string" }, adset_name_contains: { type: "string" }, ad_name_contains: { type: "string" } } },
          sort_by: { type: "string" }, order: { type: "string", enum: ["asc", "desc"] }, top_n: { type: "integer" }, min_impressions: { type: "integer" },
        },
        required: ["level", "metrics"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_changes",
      description: "Edits people made in the ad account (budget edits, status changes, new/edited ads, targeting edits), oldest first, over the last N days or a window of dates, with who and what changed from/to. Meta's own automatic events are counted, not listed. The result's `coverage` says how many edits fell in the window and per day: only say a change did not happen if the window covers its date.",
      parameters: { type: "object", properties: { last_n_days: { type: "integer", description: "1-60. Default 7." }, since: { type: "string", description: "YYYY-MM-DD (with until): a window of dates instead of the last N days" }, until: { type: "string" }, limit: { type: "integer", description: "Max events listed, up to 80." }, focus_date: { type: "string", description: "YYYY-MM-DD: when more edits exist than fit, list those nearest this date" }, name_contains: { type: "string", description: "only edits on a campaign, ad set or ad whose name contains this text" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "remember_fact",
      description: "Save one business fact the PERSON told you in this conversation to the account's shared context, so no teammate is asked again (website address, what they sell, main market, target ROAS, offers and pricing, shipping/COD, a change made to the site with its date, a competitor). Pass `evidence`: the person's own words, copied exactly from their message. Never save a guess, something you only inferred from data, or personal details. Call it right after the person gives the fact.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", enum: FACT_KEY_IDS, description: FACT_KEY_IDS.map((k) => `${k} = ${FACT_KEYS[k].label}`).join("; ") },
          value: { type: "string", description: "The fact, short and plain. For website: the address." },
          event_date: { type: "string", description: "YYYY-MM-DD, only for site_change (when it happened)." },
          evidence: { type: "string", description: "The person's exact words that state this fact." },
        },
        required: ["key", "value", "evidence"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_landing_pages",
      description: "The pages this account's ads actually send traffic to (the store's landing, collection and product pages), grouped by URL with spend, purchases and ROAS for the period, best spend first. Use it to find the website to review when the person asks about their website, a page, CRO or conversion and has not given a URL. Never guess a web address: take it from here.",
      parameters: { type: "object", properties: { last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 30." }, top_n: { type: "integer", description: "Pages to return, max 15. Default 8." }, order_by: { type: "string", enum: ["spend", "ads", "purchases", "roas"], description: "What to rank the pages by. Default spend." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "get_format_breakdown",
      description: "How each creative FORMAT performs: Video, Image (static), Carousel, Catalog and Partnership ads, grouped from the ads' real creatives, with ads, spend, share of spend, purchases, ROAS and cost per purchase for the period. Use it for 'which creative format / type works best', 'video vs static vs carousel', 'do partnership ads beat normal ads'.",
      parameters: { type: "object", properties: { last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 30." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "get_audience_split",
      description: "Splits the account's spend, revenue, purchases and ROAS between RETARGETING (ad sets aimed at the brand's own people: website visitors, engagers, customer lists, or named retargeting / RT) and PROSPECTING (lookalikes, interests, broad / Advantage+ with no custom audience), classified per ad set from its real targeting, with each side's share of revenue and of spend and its top ad sets. Use it for 'how much revenue comes from retargeting vs prospecting', 'cold vs warm', 'new vs existing customers', 'how much do I spend on retargeting'.",
      parameters: { type: "object", properties: { last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 7." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_overlap",
      description: "MEASURED audience overlap between campaigns: for the biggest campaigns (or the ones you name), the unique reach of each pair together against their reach separately, so overlap = reach A + reach B - reach together. Returns the pairs ranked by overlap share of the smaller campaign's reach. Use it for 'which campaigns overlap most', 'are these two campaigns competing for the same people', 'how much do A and B overlap'. Meta has no overlap report in the API: this is the way to measure it, so never answer an overlap question from targeting alone.",
      parameters: { type: "object", properties: { last_n_days: { type: "integer", description: "1-90, ending yesterday. Default 30." }, campaign_ids: { type: "array", items: { type: "string" }, description: "2 to 5 campaign ids from find_campaigns. Omit to use the 5 biggest spenders." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "read_landing_page",
      description: "Reads one public web page (a landing, collection or product page the ads send people to) and returns its title, headings, button texts, prices and what trust/offer elements appear in its text. Use it for conversion-rate (CRO) questions when the person gives a URL. Text only: it cannot see design, images, speed or JavaScript-added content.",
      parameters: { type: "object", properties: { url: { type: "string", description: "Full https:// address" } }, required: ["url"] },
    },
  },
  {
    type: "function",
    function: {
      name: "review_page_visually",
      description: "Opens a public page in a real browser, takes phone and desktop screenshots (shown to the person in the answer) and has a vision specialist review them for conversion: above the fold, offer clarity, trust, product info, friction, mobile layout. Use it whenever the person gives a landing/collection/product page URL, or for CRO questions where the page matters. Slower than read_landing_page (about 30-60 seconds), so call it once per page and at most two pages per answer.",
      parameters: { type: "object", properties: { url: { type: "string", description: "Full https:// address" } }, required: ["url"] },
    },
  },
  {
    type: "function",
    function: {
      name: "list_entities",
      description: "The structure of the account: campaigns, ad sets or ads with status, objective, budget and the day each was CREATED. Use to find ids/names, check what is active, or list what was LAUNCHED in a window (created_since / created_until, every status, newest first).",
      parameters: { type: "object", properties: { level: { type: "string", enum: ["campaign", "adset", "ad"] }, only_active: { type: "boolean", description: "Default true." }, name_contains: { type: "string" }, created_since: { type: "string", description: "YYYY-MM-DD: list what was created from this date" }, created_until: { type: "string", description: "YYYY-MM-DD, default today" }, ids: { type: "array", items: { type: "string" }, description: "only these ids (every status)" }, names: { type: "array", items: { type: "string" }, description: "only these exact names" } }, required: ["level"] },
    },
  },
];

// Tools whose charts can be re-run for another period right on the chart (no model call): the page posts the tool name and its
// arguments back to /api/chat/widget with a new number of days.
export const REFRESHABLE = new Set(["get_metric_trend", "get_entity_metrics", "get_account_metrics", "rank_entities", "get_performance", "get_breakdown", "compare_periods", "get_funnel", "get_heatmap", "get_creatives"]);
// Which tool call a chart is being built for: several calls run side by side on one turn, so each gets its own view of the turn's context
// (same shared list of visuals, its own list of "listed" charts and its own recipe) and addVisual stamps the recipe on the chart.
export async function runTool(name, args, ctx) {
  if (!REFRESHABLE.has(name)) return runToolInner(name, args, ctx);
  const { since, until, ...keep } = args || {};
  const days = since && until ? null : Math.min(Math.max(Number(args?.last_n_days) || (name === "get_funnel" || name === "get_creatives" ? 14 : name === "get_heatmap" ? 28 : 7), 1), 90);
  return runToolInner(name, args, { ...ctx, listed: [], refreshTag: { tool: name, args: keep, days, seen: {} } });
}

async function runToolInner(name, args, ctx) {
  const a = args || {};
  if (name === "get_performance") {
    const level = ["account", "campaign", "adset", "ad"].includes(a.level) ? a.level : "campaign";
    const period = periodOf(a, ctx.today);
    // Named entities (ids from an earlier answer) are fetched directly: the "highest-spend campaigns" scope would hide the ones outside it.
    const entityIds = Array.isArray(a.ids) ? a.ids.map(String).filter((x) => /^\d+$/.test(x)).slice(0, 40) : null;
    const { campaignIds, scope } = entityIds?.length ? { campaignIds: null, scope: null } : await scopeFor(ctx, level, period);
    const raws = await insightRows(ctx, level, period, { breakdown: a.breakdown, keys: level === "account" && !a.breakdown ? FUNNEL_KEYS : ROW_KEYS, daily: !!a.daily, campaignIds, entityIds });
    const keys = level === "account" && !a.breakdown ? FUNNEL_KEYS : ROW_KEYS;
    const rows = topRows(raws, level, { keys, top_n: a.top_n, sort_by: a.sort_by, breakdown: a.breakdown || "none" });
    const cur = ctx.currency;
    if (a.daily) {
      // one point per day (sum across rows of the same day), so a campaign-level daily pull still plots the account trend
      const byDay = new Map();
      for (const raw of raws) { const d = raw.date_start; (byDay.get(d) || byDay.set(d, []).get(d)).push(raw); }
      const days = [...byDay.keys()].sort();
      const DAILY = { spend: ["Spend", "money"], roas: ["ROAS", "x"], purchases: ["Purchases", "num"], cpm: ["CPM", "money"], impressions: ["Impressions", "num"], frequency: ["Frequency (that day)", "num"], ctr: ["CTR", "pct"], reach: ["People reached (that day)", "num"] };
      const wanted = (Array.isArray(a.daily_metrics) ? a.daily_metrics : []).filter((k) => DAILY[k]).slice(0, 4);
      const lines = wanted.length ? wanted : ["spend", "roas", "purchases", "cpm"];
      const daily = days.map((d) => ({ d, m: (() => { const list = byDay.get(d); const m = aggregateRowMetrics(list.map((row) => ({ row, customEvents: [] })), [...new Set(["spend", "revenue", "purchases", "roas", "cpm", "ctr", "impressions"])], []); if (list.length === 1) { m.frequency = Number(list[0].frequency) || null; m.reach = Number(list[0].reach) || null; } return m; })() }));
      const mk = (name, key, kind) => ({ name, key, fmt: kind, points: daily.map((x) => ({ x: x.d, y: Number.isFinite(Number(x.m[key])) ? Math.round(Number(x.m[key]) * 100) / 100 : null })) });
      const markers = (Array.isArray(a.mark_dates) ? a.mark_dates : []).filter((m) => /^\d{4}-\d{2}-\d{2}$/.test(String(m?.date))).slice(0, 8).map((m) => ({ date: m.date, label: String(m.label || "").slice(0, 40) }));
      const breakKey = lines[0] === "spend" && !wanted.length ? "roas" : lines.includes("roas") ? "roas" : lines[0];
      const brk = a.mark_break === false ? null : detectBreak(daily.map((x) => Number(x.m[breakKey])));
      const breakName = (DAILY[breakKey] || [breakKey])[0].replace(/ \(that day\)/, "");
      const withBreak = brk ? [...markers, { date: daily[brk.index].d, label: `${breakName} ${brk.effectPct > 0 ? "up" : "down"} ${Math.abs(brk.effectPct)}% from here`, kind: "break" }] : markers;
      const id = addVisual(ctx, trend(`Day by day, ${period.since} to ${period.until}`, lines.map((k) => mk(DAILY[k][0], k, DAILY[k][1])), withBreak), `Daily trend of ${lines.map((k) => DAILY[k][0].toLowerCase()).join(", ")}, with the detected break point and the dates you gave`);
      return { period, level, breakdown: a.breakdown || "none", days: days.length, ...(brk ? { detected_break: { metric: breakKey, date: daily[brk.index].d, change_pct: brk.effectPct } } : {}), totals: totalsOf(raws, keys), daily: daily.map((x) => ({ date: x.d, ...Object.fromEntries(lines.map((k) => [k, round(x.m[k])])) })), visuals: takeListed(ctx), visual_ids: [id] };
    }
    const sortKey = a.sort_by && keys.includes(a.sort_by) ? a.sort_by : "spend";
    const metricKind = { roas: "x", ctr: "pct", cpm: "money", cpc: "money", cost_per_purchase: "money", aov: "money", spend: "money", revenue: "money" }[sortKey] || "num";
    const bars = barList(`${level === "account" ? "Account" : level[0].toUpperCase() + level.slice(1) + "s"} by ${sortKey.replace(/_/g, " ")}${a.breakdown && a.breakdown !== "none" ? `, by ${String(a.breakdown).replace(/_/g, " ")}` : ""}`, rows.slice(0, 12).map((r) => ({ label: r.name, value: Number(r[sortKey]) || 0, text: fmt(metricKind, r[sortKey], cur) })), { note: scope || `${period.since} to ${period.until}` });
    // A ranking by a delivery metric shows the delivery columns (reach, impressions, frequency) instead of the results columns.
    const delivery = ["reach", "impressions", "frequency"].includes(sortKey);
    const tbl = dataTable("Detail", delivery
      ? [{ key: "name", label: "Name" }, { key: "reach", label: "People reached", align: "right" }, { key: "impressions", label: "Impressions", align: "right" }, { key: "frequency", label: "Frequency", align: "right" }, { key: "spend", label: "Spend", align: "right" }, { key: "cpm", label: "CPM", align: "right" }, { key: "roas", label: "ROAS", align: "right" }]
      : [{ key: "name", label: "Name" }, { key: "spend", label: "Spend", align: "right" }, { key: "roas", label: "ROAS", align: "right" }, { key: "purchases", label: "Purchases", align: "right" }, { key: "cpa", label: "Cost / purchase", align: "right" }, { key: "ctr", label: "CTR", align: "right" }, { key: "cpm", label: "CPM", align: "right" }],
      rows.slice(0, 15).map((r) => ({ name: r.name, reach: fmt("num", r.reach), impressions: fmt("num", r.impressions), frequency: fmt("num", r.frequency), spend: fmt("money", r.spend, cur), roas: fmt("x", r.roas), purchases: fmt("num", r.purchases), cpa: fmt("money", r.cost_per_purchase, cur), ctr: fmt("pct", r.ctr), cpm: fmt("money", r.cpm, cur) })), scope || `${period.since} to ${period.until}`);
    const ids = [addVisual(ctx, bars, `Ranking chart of the ${rows.length} rows`), addVisual(ctx, tbl, "Table with spend, ROAS, purchases, cost per purchase, CTR, CPM")];
    const map = (level !== "account" && (!a.breakdown || a.breakdown === "none")) ? quadrant(`Scale / fix / cut map of ${level}s: spend against ROAS`, rows.map((r) => ({ name: r.name, spend: Number(r.spend), roas: Number(r.roas) })), { avgRoas: Number(totalsOf(raws, keys).roas), currency: cur }) : null;
    if (map) ids.push(addVisual(ctx, map, `Scatter of ${level}s by spend and ROAS with scale / protect / fix / cut quadrants`));
    return { period, level, ...(scope ? { scope } : {}), breakdown: a.breakdown || "none", rows_in_data: raws.length, totals: totalsOf(raws, keys), rows, visuals: takeListed(ctx), visual_ids: ids };
  }
  if (name === "compare_periods") {
    const level = ["campaign", "adset", "ad"].includes(a.level) ? a.level : "campaign";
    const pa = periodOf(a, ctx.today, "a");
    const pb = periodOf(a, ctx.today, "b");
    const breakdown = a.breakdown || "none";
    const { campaignIds, scope } = await scopeFor(ctx, level, pa);
    const [accA, accB, rowsA, rowsB] = await Promise.all([
      insightRows(ctx, "account", pa, { keys: FUNNEL_KEYS }),
      insightRows(ctx, "account", pb, { keys: FUNNEL_KEYS }),
      insightRows(ctx, level, pa, { breakdown, campaignIds }),
      insightRows(ctx, level, pb, { breakdown, campaignIds }),
    ]);
    // Reach and frequency cannot be added up across rows (people overlap), so they are only reported when Meta gave ONE account-level row for the period.
    const withDelivery = (t, raws) => (raws.length === 1 ? { ...t, reach: round(Number(raws[0].reach) || 0) || null, frequency: round(Number(raws[0].frequency) || 0) || null } : t);
    const tA = withDelivery(totalsOf(accA, FUNNEL_KEYS), accA);
    const tB = withDelivery(totalsOf(accB, FUNNEL_KEYS), accB);
    const change = Object.fromEntries(FUNNEL_KEYS.map((k) => [k, pctChange(tA[k], tB[k])]));
    const idx = (raws) => new Map(raws.map((raw) => [labelOf(raw, level, breakdown), deriveRowMetrics(raw, ROW_KEYS, [])]));
    const mA = idx(rowsA);
    const mB = idx(rowsB);
    const names = new Set([...mA.keys(), ...mB.keys()]);
    const entities = [...names].map((n) => {
      const x = mA.get(n) || {}; const y = mB.get(n) || {};
      const d = (k) => (Number(x[k]) || 0) - (Number(y[k]) || 0);
      return { name: n, spend_a: round(x.spend || 0), spend_b: round(y.spend || 0), spend_delta: round(d("spend")), purchases_a: round(x.purchases || 0), purchases_b: round(y.purchases || 0), revenue_delta: round(d("revenue")), roas_a: round(x.roas), roas_b: round(y.roas), cpa_a: round(x.cost_per_purchase), cpa_b: round(y.cost_per_purchase), ctr_a: round(x.ctr), ctr_b: round(y.ctr), cpm_a: round(x.cpm), cpm_b: round(y.cpm), freq_a: round(x.frequency), freq_b: round(y.frequency), impr_a: round(x.impressions), impr_b: round(y.impressions), _size: Math.abs(d("spend")) + Math.abs(d("revenue")) * 0.1 };
    }).sort((p, q) => q._size - p._size).slice(0, Math.min(Math.max(Number(a.top_n) || 8, 1), 15)).map(({ _size, ...rest }) => rest);
    const cur = ctx.currency;
    const withCvr = (t) => ({ ...t, cvr: Number(t.inline_link_clicks) > 0 ? (Number(t.purchases) / Number(t.inline_link_clicks)) * 100 : null });
    const ids = [];
    ids.push(addVisual(ctx, kpiCompare(`Account, ${pa.since} to ${pa.until} vs ${pb.since} to ${pb.until}`, withCvr(tA), withCvr(tB), cur, [`${pa.since} to ${pa.until}`, `${pb.since} to ${pb.until}`], a.focus === "delivery" ? DELIVERY_KPI : undefined), "Headline KPIs for both periods with % change"));
    const bridge = driverBridge(tA, tB);
    if (bridge && a.focus !== "delivery") ids.push(addVisual(ctx, bridge.visual, "Bar chart splitting the ROAS change between AOV, click→purchase rate, CTR and CPM"));
    const cell = (now, before, f, lower = false) => ({ now, before, nowText: fmt(f, now, cur), beforeText: fmt(f, before, cur), delta: pctChange(now, before), good: lower ? "lower" : "higher" });
    const mrows = entities.map((e) => ({ name: e.name, values: { spend: cell(e.spend_a, e.spend_b, "money"), roas: cell(e.roas_a, e.roas_b, "x"), cpa: cell(e.cpa_a, e.cpa_b, "money", true), ctr: cell(e.ctr_a, e.ctr_b, "pct"), cpm: cell(e.cpm_a, e.cpm_b, "money", true), freq: cell(e.freq_a, e.freq_b, "num", true), impr: cell(e.impr_a, e.impr_b, "num") } }));
    ids.push(addVisual(ctx, movers(`What moved most (${level}${breakdown !== "none" ? `, by ${breakdown.replace(/_/g, " ")}` : ""})`, (a.focus === "delivery" ? [{ key: "spend", label: "Spend" }, { key: "impr", label: "Impressions" }, { key: "freq", label: "Frequency" }, { key: "cpm", label: "CPM" }, { key: "ctr", label: "CTR" }, { key: "roas", label: "ROAS" }] : [{ key: "spend", label: "Spend" }, { key: "roas", label: "ROAS" }, { key: "cpa", label: "Cost / purchase" }, { key: "ctr", label: "CTR" }, { key: "cpm", label: "CPM" }, { key: "freq", label: "Frequency" }]), mrows, `${pa.since} to ${pa.until} against ${pb.since} to ${pb.until}${scope ? `. ${scope}` : ""}`), "Table of what moved most, now vs before, with coloured changes"));
    return { period_a: pa, period_b: pb, account_a: tA, account_b: tB, account_pct_change_a_vs_b: change, ...(bridge ? { roas_change_drivers_pp: bridge.contributions_pp, roas_change_total_pct: bridge.total_roas_change_pct } : { roas_change_drivers_pp: "not computable (a period has no purchases)" }), level, ...(scope ? { scope } : {}), breakdown, biggest_movers: entities, entities_seen: names.size, visuals: takeListed(ctx), visual_ids: ids };
  }
  if (name === "get_funnel") {
    const pa = periodOf({ ...a, last_n_days: a.last_n_days || 14 }, ctx.today, "a");
    const pb = periodOf({ ...a, last_n_days: a.last_n_days || 14 }, ctx.today, "b");
    const cur = ctx.currency;
    const keys = ["impressions", "inline_link_clicks", "landing_page_views", "add_to_cart", "initiate_checkout", "purchases", "spend", "cpc"];
    const stageRates = (t) => {
      const v = (k) => Number(t[k]) || 0;
      const rate = (n, d) => (d > 0 ? Math.round((n / d) * 10000) / 100 : null);
      const hasLpv = v("landing_page_views") > 0;
      const r = { ctr: rate(v("inline_link_clicks"), v("impressions")), click_lpv: hasLpv ? rate(v("landing_page_views"), v("inline_link_clicks")) : null, lpv_atc: rate(v("add_to_cart"), hasLpv ? v("landing_page_views") : v("inline_link_clicks")), atc_ic: rate(v("initiate_checkout"), v("add_to_cart")), ic_purchase: rate(v("purchases"), v("initiate_checkout")), overall_click_to_purchase: rate(v("purchases"), v("inline_link_clicks")) };
      return { hasLpv, r };
    };
    const tidy = (t) => { const o = {}; for (const k of keys) o[k] = round(Number(t[k]) || 0); return o; };
    const accA = totalsOf(await insightRows(ctx, "account", pa, { keys: FUNNEL_KEYS }), FUNNEL_KEYS);
    const { hasLpv, r } = stageRates(accA);
    const accB = a.compare === false ? null : totalsOf(await insightRows(ctx, "account", pb, { keys: FUNNEL_KEYS }), FUNNEL_KEYS);
    const prev = accB ? stageRates(accB).r : null;
    const stageDefs = [["ctr", "impressions", "inline_link_clicks"], ["click_lpv", "inline_link_clicks", "landing_page_views"], ["lpv_atc", hasLpv ? "landing_page_views" : "inline_link_clicks", "add_to_cart"], ["atc_ic", "add_to_cart", "initiate_checkout"], ["ic_purchase", "initiate_checkout", "purchases"]];
    const leaks = stageDefs.filter(([k]) => r[k] !== null).map(([k]) => {
      const b = BENCH[k];
      const gap = Math.max(b.healthy - r[k], 0) / b.healthy; // how far below healthy, relative
      return { stage: b.label, rate_pct: r[k], previous_rate_pct: prev ? prev[k] : null, benchmark: b.text, status: statusOf(r[k], b), severity: Math.round(gap * 100) };
    }).sort((x, y) => y.severity - x.severity);
    const wasted = hasLpv ? round(((Number(accA.inline_link_clicks) || 0) - (Number(accA.landing_page_views) || 0)) * (Number(accA.cpc) || (Number(accA.spend) / Math.max(Number(accA.inline_link_clicks) || 1, 1)))) : null;
    const stagesViz = STAGES.filter((s) => s.key !== "landing_page_views" || hasLpv).map((s, i, arr) => {
      const rateKey = { inline_link_clicks: "ctr", landing_page_views: "click_lpv", add_to_cart: "lpv_atc", initiate_checkout: "atc_ic", purchases: "ic_purchase" }[s.key];
      return { label: s.label, value: Number(accA[s.key]) || 0, text: fmt("num", accA[s.key]), rate: rateKey ? fmt("pct", r[rateKey]) : "", benchmark: rateKey ? BENCH[rateKey].text : "", status: rateKey ? statusOf(r[rateKey], BENCH[rateKey]) : "" };
    });
    const ids = [];
    ids.push(addVisual(ctx, { type: "funnel", title: `Conversion funnel, ${pa.since} to ${pa.until}`, stages: stagesViz, note: hasLpv ? undefined : "Landing page views are not tracked on this account, so the click → page view step is left out." }, "Funnel chart with stage rates, benchmarks and status"));
    let splitInfo = null;
    const split = a.split_by === "campaign" || a.split_by === "device" ? a.split_by : "none";
    if (split !== "none") {
      const raws = split === "campaign" ? await insightRows(ctx, "campaign", pa, { keys }) : await insightRows(ctx, "account", pa, { keys, breakdown: "impression_device" });
      const rows = raws.map((raw) => { const t = aggregateRowMetrics([{ row: raw, customEvents: [] }], keys, []); const sr = stageRates(t); return { name: split === "campaign" ? raw.campaign_name : raw.impression_device, spend: Number(t.spend) || 0, clicks: Number(t.inline_link_clicks) || 0, r: sr.r, purchases: Number(t.purchases) || 0 }; }).filter((x) => x.spend > 0).sort((p, q) => q.spend - p.spend).slice(0, 12);
      splitInfo = rows.map((x) => ({ name: x.name, spend: round(x.spend), clicks: x.clicks, ctr: x.r.ctr, click_to_lpv: x.r.click_lpv, lpv_to_atc: x.r.lpv_atc, atc_to_checkout: x.r.atc_ic, checkout_to_purchase: x.r.ic_purchase, purchases: x.purchases }));
      ids.push(addVisual(ctx, dataTable(`Funnel by ${split}`, [{ key: "name", label: split === "campaign" ? "Campaign" : "Device" }, { key: "spend", label: "Spend", align: "right" }, { key: "ctr", label: "CTR", align: "right" }, { key: "clk", label: "Click → page view", align: "right" }, { key: "atc", label: "Page view → cart", align: "right" }, { key: "ic", label: "Cart → checkout", align: "right" }, { key: "pur", label: "Checkout → purchase", align: "right" }], rows.map((x) => ({ name: x.name, spend: fmt("money", x.spend, cur), ctr: fmt("pct", x.r.ctr), clk: fmt("pct", x.r.click_lpv), atc: fmt("pct", x.r.lpv_atc), ic: fmt("pct", x.r.atc_ic), pur: fmt("pct", x.r.ic_purchase) }))), `Funnel stage rates for each ${split}`));
    }
    return { period: pa, previous_period: accB ? pb : null, volumes: tidy(accA), previous_volumes: accB ? tidy(accB) : null, stage_rates_pct: r, previous_stage_rates_pct: prev, landing_page_views_tracked: hasLpv, leaks_ranked_worst_first: leaks, money_wasted_between_click_and_page_view: wasted, ...(splitInfo ? { split_by: split, split: splitInfo } : {}), visuals: takeListed(ctx), visual_ids: ids };
  }
  if (name === "count_items") {
    const level = ["campaign", "adset", "ad"].includes(a.level) ? a.level : "ad";
    const noun = { campaign: "campaigns", adset: "ad sets", ad: "ads" }[level];
    if (a.mode === "active_now") {
      const res = await graphGetAllPages(`/${ctx.accountId}/${level}s`, ctx.token, { fields: "id,effective_status", limit: 500 });
      const by = {};
      for (const e of res.data || []) by[e.effective_status] = (by[e.effective_status] || 0) + 1;
      const total = (res.data || []).length;
      const active = by.ACTIVE || 0;
      const id = addVisual(ctx, { type: "kpis", title: `${noun[0].toUpperCase()}${noun.slice(1)} in the account right now`, labels: ["now", ""], items: [{ label: `Active ${noun}`, value: fmt("num", active), prev: "–", delta_pct: null, good: null }, { label: `All ${noun} (any status)`, value: fmt("num", total), prev: "–", delta_pct: null, good: null }] }, `Counts of ${noun} by status`);
      return { mode: "active_now", level, active, total_in_account: total, by_status: by, visuals: takeListed(ctx), visual_ids: [id] };
    }
    const period = periodOf({ last_n_days: a.last_n_days || 1, since: a.since, until: a.until }, ctx.today, "a");
    const rows = await insightRows(ctx, level, period, { keys: ["spend", "impressions"], allStatuses: true });
    const live = rows.filter((r) => (Number(r.spend) || 0) > 0 || (Number(r.impressions) || 0) > 0);
    const spend = live.reduce((t, r) => t + (Number(r.spend) || 0), 0);
    const same = period.since === period.until;
    const id = addVisual(ctx, { type: "kpis", title: `${noun[0].toUpperCase()}${noun.slice(1)} that delivered, ${same ? period.since : `${period.since} to ${period.until}`}`, labels: [same ? period.since : `${period.since} to ${period.until}`, ""], items: [{ label: `${noun[0].toUpperCase()}${noun.slice(1)} with delivery`, value: fmt("num", live.length), prev: "–", delta_pct: null, good: null }, { label: "Spend", value: fmt("money", spend, ctx.currency), prev: "–", delta_pct: null, good: null }] }, `Count of ${noun} that delivered in the period`);
    return { mode: "delivered", level, period, delivered: live.length, spend: round(spend), definition: "an item counts when it had spend or impressions in the period", visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "get_metric_trend") {
    const def = metricById(a.metric);
    if (!def) throw new Error(`Cannot trend ${a.metric}`);
    const level = ["campaign", "adset", "ad"].includes(a.level) && /^\d{5,}$/.test(String(a.id || "")) ? a.level : "account";
    const period = periodOf({ last_n_days: a.last_n_days || 30, since: a.since, until: a.until }, ctx.today, "a");
    const rows = await insightRows(ctx, level, period, { keys: FUNNEL_KEYS, daily: true, ...(level === "account" ? {} : { entityIds: [String(a.id)], allStatuses: true }) });
    const byDay = new Map();
    for (const r of rows) (byDay.get(r.date_start) || byDay.set(r.date_start, []).get(r.date_start)).push(r);
    const days = [...byDay.keys()].sort();
    if (days.length < 2) throw new Error("Not enough days with data to show a trend");
    const bucket = a.bucket || (days.length > 14 ? "week" : "day");
    const groups = [];
    if (bucket === "week") for (let i = 0; i < days.length; i += 7) groups.push(days.slice(i, i + 7)); else for (const d of days) groups.push([d]);
    const series = groups.map((g) => { const t = totalsOf(g.flatMap((d) => byDay.get(d)), FUNNEL_KEYS); const v = valueOf(def.id, t); return { x: bucket === "week" ? `${g[0]} to ${g[g.length - 1]}` : g[0], y: v === null ? null : Math.round(v * 100) / 100 }; }).filter((p) => p.y !== null);
    if (series.length < 2) throw new Error("Not enough data to show a trend");
    const first = series[0]; const last = series[series.length - 1];
    const better = (x, y) => (def.dir === -1 ? x.y < y.y : x.y > y.y);
    const best = series.reduce((m, p) => (better(p, m) ? p : m), series[0]); const worst = series.reduce((m, p) => (better(m, p) ? p : m), series[0]);
    const id = addVisual(ctx, trend(`${def.label}${level === "account" ? "" : ` for ${a.name || "this item"}`}, ${bucket} by ${bucket}, ${period.since} to ${period.until}`, [{ name: def.label, key: def.id, fmt: def.kind, points: series.map((p) => ({ x: p.x.slice(0, 10), y: p.y })) }]), `${def.label} over the period`);
    return { period, level, metric: def.id, bucket, points: series.length, first, last, change_pct: first.y ? Math.round(((last.y - first.y) / Math.abs(first.y)) * 1000) / 10 : null, best, worst, visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "get_entity_metrics") {
    const level = ["campaign", "adset", "ad"].includes(a.level) ? a.level : "campaign";
    if (!/^\d{5,}$/.test(String(a.id || ""))) throw new Error("No item to read");
    const asked = (Array.isArray(a.metrics) ? a.metrics : []).map((m) => metricById(m)).filter(Boolean).slice(0, 6);
    if (!asked.length) throw new Error("No metric to report");
    const pa = periodOf({ last_n_days: a.last_n_days || 7, since: a.since, until: a.until }, ctx.today, "a");
    const pb = periodOf({ last_n_days: a.last_n_days || 7, since: a.since, until: a.until }, ctx.today, "b");
    const [A, B, ACC] = await Promise.all([
      insightRows(ctx, level, pa, { keys: FUNNEL_KEYS, entityIds: [String(a.id)], allStatuses: true }),
      insightRows(ctx, level, pb, { keys: FUNNEL_KEYS, entityIds: [String(a.id)], allStatuses: true }),
      insightRows(ctx, "account", pa, { keys: FUNNEL_KEYS }),
    ]);
    if (!A.length) throw new Error("This item had no delivery in the period");
    // reach is not additive: a single row carries the reach and frequency Meta computed for the period
    const deliveryOf = (t, raws) => (raws.length === 1 ? { ...t, reach: Number(raws[0].reach) || null, frequency: Number(raws[0].frequency) || (Number(raws[0].reach) ? Number(t.impressions) / Number(raws[0].reach) : null) } : t);
    const tA = deliveryOf(totalsOf(A, FUNNEL_KEYS), A); const tB = B.length ? deliveryOf(totalsOf(B, FUNNEL_KEYS), B) : null; const tAcc = deliveryOf(totalsOf(ACC, FUNNEL_KEYS), ACC);
    const r2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
    const metrics = asked.map((m) => { const now = r2(valueOf(m.id, tA)); const before = tB ? r2(valueOf(m.id, tB)) : null; const account = r2(valueOf(m.id, tAcc)); return { id: m.id, label: m.label, now, before, change_pct: now !== null && before ? Math.round(((now - before) / Math.abs(before)) * 1000) / 10 : null, account, vs_account_pct: now !== null && account ? Math.round(((now - account) / Math.abs(account)) * 1000) / 10 : null }; });
    const spec = Object.fromEntries(asked.map((m) => [m.id, [m.label, m.kind, m.dir === -1]]));
    const va = Object.fromEntries(asked.map((m) => [m.id, valueOf(m.id, tA)])); const vb = Object.fromEntries(asked.map((m) => [m.id, tB ? valueOf(m.id, tB) : null]));
    const id = addVisual(ctx, kpiCompare(`${a.name || "This item"}, ${pa.since} to ${pa.until} against ${pb.since} to ${pb.until}`, va, vb, ctx.currency, [`${pa.since} to ${pa.until}`, `${pb.since} to ${pb.until}`], spec), "Tiles with the item's numbers for the period and the change against the period before");
    return { period: pa, previous_period: pb, level, id: String(a.id), metrics, visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "get_account_metrics") {
    const asked = (Array.isArray(a.metrics) ? a.metrics : []).map((m) => metricById(m)).filter(Boolean).slice(0, 4);
    if (!asked.length) throw new Error("No metric to report");
    const pa = periodOf({ last_n_days: a.last_n_days || 7, since: a.since, until: a.until }, ctx.today, "a");
    const pb = periodOf({ last_n_days: a.last_n_days || 7, since: a.since, until: a.until }, ctx.today, "b");
    const [A, B] = await Promise.all([insightRows(ctx, "account", pa, { keys: FUNNEL_KEYS }), insightRows(ctx, "account", pb, { keys: FUNNEL_KEYS })]);
    // reach is not additive (the same person is counted once): the account's own row carries it, with the frequency Meta computed for that period
    const delivery = (t, raws) => (raws.length === 1 ? { ...t, reach: Number(raws[0].reach) || null, frequency: Number(raws[0].frequency) || (Number(raws[0].reach) ? Number(t.impressions) / Number(raws[0].reach) : null) } : t);
    const tA = delivery(totalsOf(A, FUNNEL_KEYS), A); const tB = delivery(totalsOf(B, FUNNEL_KEYS), B);
    const cur = ctx.currency;
    const round2 = (v) => (v === null ? null : Math.round(v * 100) / 100);
    const metrics = asked.map((m) => { const now = round2(valueOf(m.id, tA)); const before = round2(valueOf(m.id, tB)); return { id: m.id, label: m.label, now, before, change_pct: now !== null && before ? Math.round(((now - before) / Math.abs(before)) * 1000) / 10 : null }; });
    const withValue = metrics.filter((m) => m.now !== null);
    if (!withValue.length) throw new Error("The account has no data for this period");
    const spec = Object.fromEntries(asked.map((m) => [m.id, [m.label, m.kind, m.dir === -1]]));
    const va = Object.fromEntries(asked.map((m) => [m.id, valueOf(m.id, tA)])); const vb = Object.fromEntries(asked.map((m) => [m.id, valueOf(m.id, tB)]));
    const id = addVisual(ctx, kpiCompare(`Account, ${pa.since} to ${pa.until} against ${pb.since} to ${pb.until}`, va, vb, cur, [`${pa.since} to ${pa.until}`, `${pb.since} to ${pb.until}`], spec), "Tiles with the account's numbers for the period and the change against the period before");
    return { period: pa, previous_period: pb, level: "account", metrics, spend: round2(Number(tA.spend) || null), visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "rank_entities") {
    const level = ["campaign", "adset", "ad"].includes(a.level) ? a.level : "ad";
    const def = metricById(a.metric);
    if (!def || !RANK_METRICS.includes(def.id)) throw new Error(`Cannot rank by ${a.metric}`);
    const order = a.order === "asc" ? "asc" : "desc";
    const period = periodOf({ last_n_days: a.last_n_days || 14, since: a.since, until: a.until }, ctx.today, "a");
    const id = (x) => (/^\d+$/.test(String(x || "")) ? [String(x)] : null);
    const scopeLevel = a.adset_id ? "adset" : a.campaign_id ? "campaign" : null;
    // no scope: the whole account. Campaigns are few; ad sets and ads are read as the 300 biggest spenders, and the answer says how much of the spend that covers.
    const wide = !scopeLevel && level !== "campaign";
    const WIDE_CAP = 300;
    const [raws, scopeRows] = await Promise.all([
      insightRows(ctx, level, period, { keys: ROW_KEYS, campaignIds: id(a.campaign_id), adsetIds: id(a.adset_id), allStatuses: !!scopeLevel, topBySpend: wide ? WIDE_CAP : 0 }),
      scopeLevel ? insightRows(ctx, scopeLevel, period, { keys: ["spend", "add_to_cart", "purchases"], campaignIds: id(a.campaign_id), adsetIds: id(a.adset_id), allStatuses: true }).catch(() => []) : wide ? insightRows(ctx, "account", period, { keys: ["spend", "add_to_cart", "purchases"] }).catch(() => []) : Promise.resolve([]),
    ]);
    const scopeTotals = scopeRows.length ? totalsOf(scopeRows, ["spend", "add_to_cart", "purchases"]) : null;
    const rows = raws.map((raw) => ({ id: raw[ID_FIELD[level]], name: raw[NAME_FIELD[level]] || raw[ID_FIELD[level]], parent: (level === "ad" ? raw.adset_name : raw.campaign_name) || null, base: deriveRowMetrics(raw, ROW_KEYS, []) })).filter((r) => r.id && Number(r.base.spend) > 0);
    const rs = rankRows(rows, { metric: def.id, order, topN: Number(a.top_n) || 8 });
    if (!rows.length) throw new Error(`No ${{ campaign: "campaigns", adset: "ad sets", ad: "ads" }[level]} with spend inside this scope in ${period.since} to ${period.until} (Meta returned ${raws.length} rows)`);
    if (!rs.ranked.length) throw new Error(`Nothing in this scope has enough volume to rank: ${rows.length} ${level}s had spend, ${rs.rows_in_scope} in scope, rule: ${rs.floor || "none"}, carts in the listed ${level}s ${Math.round(rows.reduce((t, r) => t + (Number(r.base.add_to_cart) || 0), 0))}${scopeTotals ? ` against ${Math.round(Number(scopeTotals.add_to_cart) || 0)} on the ${scopeLevel === "adset" ? "ad set" : "campaign"} itself` : ""}`);
    const listedSpend = rows.reduce((t, r) => t + (Number(r.base.spend) || 0), 0);
    const coveragePct = scopeTotals && Number(scopeTotals.spend) > 0 ? Math.round((listedSpend / Number(scopeTotals.spend)) * 100) : null;
    const cur = ctx.currency;
    const kind = def.kind;
    const ids = [];
    ids.push(addVisual(ctx, barList(`${{ campaign: "Campaigns", adset: "Ad sets", ad: "Ads" }[level]} ranked by ${def.label.toLowerCase()} (${order === "asc" ? "lowest" : "highest"} first), ${period.since} to ${period.until}`, rs.ranked.map((r) => ({ label: r.name, value: Number(r.value) || 0, text: fmt(kind, r.value, cur) })), { note: `${rs.baseline !== null ? `Whole scope: ${fmt(kind, rs.baseline, cur)}. ` : ""}${rs.floor ? `Only items with ${rs.floor} are ranked${rs.left_out_small ? ` (${rs.left_out_small} left out)` : ""}.` : ""}` }), `Ranking of ${level}s by ${def.label}`));
    const colLabel = { add_to_cart: "Add to cart", purchases: "Purchases", cart_to_purchase: "Cart → purchase", cost_per_purchase: "Cost / purchase", spend: "Spend", roas: "ROAS", ctr: "CTR", cpm: "CPM", frequency: "Frequency", impressions: "Impressions", reach: "People reached", revenue: "Revenue" };
    const cols = contextColumns(def.id);
    ids.push(addVisual(ctx, dataTable("Detail", [{ key: "name", label: "Name" }, ...cols.map((c) => ({ key: c, label: colLabel[c] || c, align: "right" })), ...(def.id === "cart_to_purchase" ? [{ key: "missing", label: "Purchases missing", align: "right" }] : [])], rs.ranked.map((r) => ({ name: r.name, ...Object.fromEntries(cols.map((c) => { const v = valueOf(c, r.base); const k = metricById(c)?.kind || "num"; return [c, v === null ? "-" : fmt(k, v, cur)]; })), ...(def.id === "cart_to_purchase" ? { missing: String(r.missing_purchases) } : {}) })), `${period.since} to ${period.until}`), `Table of the ranked ${level}s with the numbers behind the ranking`));
    return { period, level, scope: { campaign_id: a.campaign_id || null, adset_id: a.adset_id || null }, metric: def.id, order, baseline: rs.baseline, floor: rs.floor, rows_in_scope: rs.rows_in_scope, left_out_small: rs.left_out_small, scope_totals: scopeTotals ? { spend: scopeTotals.spend, add_to_cart: scopeTotals.add_to_cart, purchases: scopeTotals.purchases } : null, listed_items_cover_pct_of_scope_spend: coveragePct, list_is_capped_not_a_total: wide && raws.length >= WIDE_CAP ? WIDE_CAP : null, ranked: rs.ranked.map((r) => ({ id: String(r.id), name: r.name, parent: r.parent, value: r.value, vs_baseline_pct: r.vs_baseline_pct, ...(r.gap_pp !== undefined ? { gap_pp: r.gap_pp, missing_purchases: r.missing_purchases } : {}), carts: r.base.add_to_cart, purchases: r.base.purchases, spend: r.base.spend, cost_per_purchase: r.base.cost_per_purchase, roas: r.base.roas })), visuals: takeListed(ctx), visual_ids: ids };
  }
  if (name === "get_cart_leak") {
    const period = periodOf({ last_n_days: a.last_n_days || 14, since: a.since, until: a.until }, ctx.today, "a");
    const keys = ["add_to_cart", "purchases", "spend"];
    const num0 = (v) => Number(v) || 0;
    const aggregate = (raws, kind, labelFn, idFn) => {
      const by = new Map();
      for (const raw of raws) { const name = labelFn(raw); if (!name) continue; const m = deriveRowMetrics(raw, keys, []); const g = by.get(name) || { kind, name, ...(idFn ? { id: idFn(raw) } : {}), carts: 0, purchases: 0, spend: 0 }; g.carts += num0(m.add_to_cart); g.purchases += num0(m.purchases); g.spend += num0(m.spend); by.set(name, g); }
      return [...by.values()];
    };
    const camp = await scopeFor(ctx, "adset", period, 10);
    const [acct, dev, ageGender, plc, camps, adsets] = await Promise.all([
      insightRows(ctx, "account", period, { keys }),
      insightRows(ctx, "account", period, { breakdown: "impression_device", keys }),
      insightRows(ctx, "account", period, { breakdown: "age_gender", keys }),
      insightRows(ctx, "account", period, { breakdown: "platform_placement", keys }),
      insightRows(ctx, "campaign", period, { keys }),
      insightRows(ctx, "adset", period, { keys, campaignIds: camp.campaignIds }),
    ]);
    const tot = totalsOf(acct, keys);
    const account = { carts: num0(tot.add_to_cart), purchases: num0(tot.purchases) };
    const cohorts = [
      ...aggregate(dev, "device", (r) => r.impression_device),
      ...aggregate(ageGender, "age", (r) => r.age),
      ...aggregate(ageGender, "gender", (r) => r.gender),
      ...aggregate(plc, "placement", (r) => [r.publisher_platform, r.platform_position].filter(Boolean).join(" / ")),
      ...aggregate(camps, "campaign", (r) => r.campaign_name || r.campaign_id, (r) => r.campaign_id),
      ...aggregate(adsets, "adset", (r) => (r.adset_name || r.adset_id) && `${r.adset_name || r.adset_id}${r.campaign_name ? ` (in ${r.campaign_name})` : ""}`, (r) => r.adset_id),
    ];
    const ranked = rankCartCohorts(cohorts, account);
    if (ranked.account_rate_pct === null) throw new Error("No add to cart events in this period");
    const kindLabel = { device: "Device", age: "Age", gender: "Gender", placement: "Placement", campaign: "Campaign", adset: "Ad set" };
    const top = ranked.ranked.filter((c) => c.excess_abandoned > 0).slice(0, 10);
    const ids = [];
    if (top.length) ids.push(addVisual(ctx, dataTable(`Where carts turn into purchases worst, ${period.since} to ${period.until}`, [{ key: "kind", label: "Cohort" }, { key: "name", label: "Name" }, { key: "carts", label: "Carts", align: "right" }, { key: "buy", label: "Purchases", align: "right" }, { key: "rate", label: "Cart → purchase", align: "right" }, { key: "miss", label: "Purchases missing", align: "right" }], top.map((c) => ({ kind: kindLabel[c.kind], name: c.name, carts: fmt("num", c.carts), buy: fmt("num", c.purchases), rate: `${c.rate_pct}%`, miss: fmt("num", c.excess_abandoned) })), `Account: ${ranked.account_rate_pct}% of carts end in a purchase. "Purchases missing" = purchases the cohort would have had at the account's own rate, minus what it had. Cohorts with very few carts are left out (${ranked.small_left_out}).${camp.scope ? ` Ad sets: ${camp.scope}.` : ""}`), "Cohorts that lose the most carts"));
    const by = (kind) => ranked.ranked.filter((c) => c.kind === kind).slice(0, 4).map((c) => ({ name: c.name, carts: c.carts, purchases: c.purchases, rate_pct: c.rate_pct, gap_pp: c.gap_pp, excess_abandoned: c.excess_abandoned }));
    return { period, account: { carts: account.carts, purchases: account.purchases, cart_to_purchase_pct: ranked.account_rate_pct, carts_without_purchase: account.carts - account.purchases }, worst_overall: top.map((c) => ({ kind: c.kind, name: c.name, ...(c.id ? { id: String(c.id) } : {}), carts: c.carts, purchases: c.purchases, rate_pct: c.rate_pct, gap_pp: c.gap_pp, excess_abandoned: c.excess_abandoned, carts_per_purchase: c.carts_per_purchase })), by_kind: { device: by("device"), age: by("age"), gender: by("gender"), placement: by("placement"), campaign: by("campaign"), adset: by("adset") }, cohorts_too_small_to_rank: ranked.small_left_out, adset_scope: camp.scope, visuals: takeListed(ctx), visual_ids: ids };
  }
  if (name === "get_breakdown") {
    const DIMS = { device: ["impression_device", ["impression_device"]], age: ["age_gender", ["age"]], gender: ["age_gender", ["gender"]], placement: ["platform_placement", ["publisher_platform", "platform_position"]], region: ["region", ["region"]], country: ["country", ["country"]] };
    const dim = DIMS[a.dimension] ? a.dimension : "device";
    const [group, fields] = DIMS[dim];
    const pa = periodOf({ ...a, last_n_days: a.last_n_days || 14 }, ctx.today, "a");
    const pb = periodOf({ ...a, last_n_days: a.last_n_days || 14 }, ctx.today, "b");
    const compare = a.compare !== false;
    const cur = ctx.currency;
    const keys = ["impressions", "inline_link_clicks", "spend", "purchases", "revenue"];
    const aggregate = async (period) => {
      const raws = await insightRows(ctx, "account", period, { breakdown: group, keys });
      const bySeg = new Map();
      for (const raw of raws) {
        const label = fields.map((f) => raw[f]).filter(Boolean).join(" / ") || "unknown";
        const m = deriveRowMetrics(raw, keys, []);
        const g = bySeg.get(label) || { segment: label, impressions: 0, inline_link_clicks: 0, spend: 0, purchases: 0, revenue: 0 };
        for (const k of keys) g[k] += Number(m[k]) || 0;
        bySeg.set(label, g);
      }
      const rows = [...bySeg.values()];
      const total = rows.reduce((t, r) => t + r.impressions, 0);
      for (const r of rows) {
        r.share = total ? r.impressions / total : 0;
        r.ctr = r.impressions ? (r.inline_link_clicks / r.impressions) * 100 : null;
        r.cpm = r.impressions ? (r.spend / r.impressions) * 1000 : null;
        r.roas = r.spend ? r.revenue / r.spend : null;
        r.cpa = r.purchases ? r.spend / r.purchases : null;
        r.aov = r.purchases ? r.revenue / r.purchases : null;
      }
      return { rows, total };
    };
    const [A, B] = await Promise.all([aggregate(pa), compare ? aggregate(pb) : Promise.resolve(null)]);
    const bMap = new Map((B?.rows || []).map((r) => [r.segment, r]));
    // Segments below 1% of impressions (and under 1,000) are too small to read a rate from: reported, never ranked.
    const big = A.rows.filter((r) => r.share >= 0.01 || r.impressions >= 1000).sort((x, y) => y.impressions - x.impressions);
    const small = A.rows.filter((r) => !big.includes(r));
    const accCtrA = A.total ? (A.rows.reduce((t, r) => t + r.inline_link_clicks, 0) / A.total) * 100 : null;
    const accCtrB = B && B.total ? (B.rows.reduce((t, r) => t + r.inline_link_clicks, 0) / B.total) * 100 : null;
    const out = big.slice(0, 12).map((r) => {
      const p = bMap.get(r.segment);
      const row = { segment: r.segment, impressions: Math.round(r.impressions), share_of_impressions_pct: round(r.share * 100), spend: round(r.spend), ctr_pct: round(r.ctr), cpm: round(r.cpm), purchases: round(r.purchases), roas: round(r.roas), cost_per_purchase: round(r.cpa), aov: round(r.aov) };
      if (p) {
        const shareB = p.share; const ctrA = r.ctr || 0; const ctrB = p.ctr || 0;
        Object.assign(row, { previous: { spend: round(p.spend), roas: round(p.roas), aov: round(p.aov), cpm: round(p.cpm), cost_per_purchase: round(p.cpa), purchases: round(p.purchases) }, change_pct: { spend: pctChange(r.spend, p.spend), roas: pctChange(r.roas, p.roas), aov: pctChange(r.aov, p.aov), cpm: pctChange(r.cpm, p.cpm), cost_per_purchase: pctChange(r.cpa, p.cpa), purchases: pctChange(r.purchases, p.purchases) }, previous_share_pct: round(shareB * 100), previous_ctr_pct: round(p.ctr), ctr_change_pp: round(ctrA - ctrB), rate_effect_pp: round(r.share * (ctrA - ctrB)), mix_effect_pp: round((r.share - shareB) * ctrB) });
      }
      return row;
    });
    let summary = null;
    if (B) {
      const totalAbsRate = out.reduce((t, r) => t + Math.abs(r.rate_effect_pp || 0), 0);
      const lead = [...out].sort((x, y) => Math.abs(y.rate_effect_pp || 0) - Math.abs(x.rate_effect_pp || 0))[0];
      summary = { account_ctr_now_pct: round(accCtrA), account_ctr_before_pct: round(accCtrB), account_ctr_change_pp: round((accCtrA || 0) - (accCtrB || 0)), biggest_rate_effect_segment: lead?.segment || null, its_share_of_all_rate_effects_pct: totalAbsRate ? Math.round((Math.abs(lead.rate_effect_pp) / totalAbsRate) * 100) : null, reading: "rate_effect = the segment's own CTR moved; mix_effect = more or fewer impressions went to the segment. A change is segment-specific only when one segment holds most of the rate effect." };
    }
    const label = { device: "Device", age: "Age", gender: "Gender", placement: "Placement", region: "Region", country: "Country" }[dim];
    const ids = [];
    ids.push(addVisual(ctx, barList(`CTR by ${label.toLowerCase()}, ${pa.since} to ${pa.until}`, out.map((r) => ({ label: r.segment, value: Number(r.ctr_pct) || 0, text: `${fmt("pct", r.ctr_pct)} · ${fmt("num", r.share_of_impressions_pct)}% of impressions` })), { note: small.length ? `${small.length} tiny segment${small.length === 1 ? "" : "s"} (under 1% of impressions) left out of the ranking.` : undefined }), `CTR by ${label.toLowerCase()}`));
    if (B) ids.push(addVisual(ctx, { type: "bars", title: `What moved CTR (${fmt("pct", summary.account_ctr_before_pct)} → ${fmt("pct", summary.account_ctr_now_pct)}): each ${label.toLowerCase()}'s own CTR change, weighted by its share (percentage points)`, diverging: true, unit: "pp", items: out.filter((r) => r.rate_effect_pp !== undefined).map((r) => ({ label: r.segment, value: Number(r.rate_effect_pp) || 0, text: `${r.rate_effect_pp > 0 ? "+" : ""}${r.rate_effect_pp}` })), note: "Rate effect only (the segment's own CTR moving). Shifts in where impressions went are in the table as mix effect." }, `What moved CTR, by ${label.toLowerCase()}`));
    if (B) { const top3 = out.filter((r) => r.change_pct).slice(0, 3); if (top3.length) ids.push(addVisual(ctx, segmentCards(`${label} compared with the period before`, top3.map((r) => ({ title: r.segment, sub: `${fmt("num", r.share_of_impressions_pct)}% of impressions`, metrics: [{ label: "ROAS", value: fmt("x", r.roas), delta: r.change_pct.roas, good: "higher" }, { label: "CTR", value: fmt("pct", r.ctr_pct), delta: pctChange(r.ctr_pct, r.previous_ctr_pct), good: "higher" }, { label: "Cost / purchase", value: fmt("money", r.cost_per_purchase, cur), delta: r.change_pct.cost_per_purchase, good: "lower" }, { label: "AOV", value: fmt("money", r.aov, cur), delta: r.change_pct.aov, good: "higher" }] })), `${pa.since} to ${pa.until} against ${pb.since} to ${pb.until}`), `Cards for the biggest ${label.toLowerCase()} segments with their changes`)); }
    ids.push(addVisual(ctx, dataTable(`${label} detail`, [{ key: "segment", label }, { key: "share", label: "Impressions", align: "right" }, { key: "spend", label: "Spend", align: "right" }, { key: "ctr", label: B ? "CTR now (before)" : "CTR", align: "right" }, { key: "cpm", label: "CPM", align: "right" }, { key: "pur", label: "Purchases", align: "right" }, { key: "roas", label: B ? "ROAS now (before)" : "ROAS", align: "right" }, { key: "aov", label: B ? "AOV now (before)" : "AOV", align: "right" }], out.map((r) => ({ segment: r.segment, share: `${fmt("num", r.share_of_impressions_pct)}%`, spend: fmt("money", r.spend, cur), ctr: B ? `${fmt("pct", r.ctr_pct)} (${fmt("pct", r.previous_ctr_pct)})` : fmt("pct", r.ctr_pct), cpm: fmt("money", r.cpm, cur), pur: fmt("num", r.purchases), roas: B ? `${fmt("x", r.roas)} (${fmt("x", r.previous?.roas)})` : fmt("x", r.roas), aov: B ? `${fmt("money", r.aov, cur)} (${fmt("money", r.previous?.aov, cur)})` : fmt("money", r.aov, cur) }))), `${label} table`));
    return { dimension: dim, period: pa, previous_period: B ? pb : null, segments: out, small_segments: { count: small.length, impressions: Math.round(small.reduce((t, r) => t + r.impressions, 0)) }, ...(summary ? { summary } : {}), visuals: takeListed(ctx), visual_ids: ids };
  }
  if (name === "get_segment_trend") {
    const DIMS = { device: ["impression_device", ["impression_device"]], age: ["age_gender", ["age"]], gender: ["age_gender", ["gender"]], placement: ["platform_placement", ["publisher_platform", "platform_position"]], country: ["country", ["country"]] };
    const dim = DIMS[a.dimension] ? a.dimension : "device";
    const [group, fields] = DIMS[dim];
    const days = Math.min(Math.max(Number(a.last_n_days) || 30, 2), 90);
    const period = periodOf({ last_n_days: days }, ctx.today, "a");
    const bucket = a.bucket === "day" || (a.bucket !== "week" && days <= 14) ? "day" : "week";
    const cur = ctx.currency;
    const raws = await insightRows(ctx, "account", period, { breakdown: group, keys: ["impressions", "inline_link_clicks", "spend", "purchases", "revenue"], daily: true });
    const slug2 = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const labelOfRaw = (raw) => fields.map((f) => raw[f]).filter(Boolean).join(" / ") || "unknown";
    const totals = new Map();
    for (const raw of raws) totals.set(labelOfRaw(raw), (totals.get(labelOfRaw(raw)) || 0) + (Number(deriveRowMetrics(raw, ["spend"], []).spend) || 0));
    const labels = [...totals.keys()];
    // each requested name groups every segment that matches it ("android" = android_smartphone + android_tablet)
    let groups = (Array.isArray(a.segments) ? a.segments : []).map((t) => ({ name: String(t).slice(0, 40), match: labels.filter((l) => slug2(l).includes(slug2(t)) || slug2(t).includes(slug2(l))) })).filter((g) => g.match.length);
    if (!groups.length) groups = [...labels].sort((x, y) => totals.get(y) - totals.get(x)).slice(0, 3).map((l) => ({ name: l, match: [l] }));
    const lastDay = new Date(`${period.until}T00:00:00Z`).getTime();
    const idxOf = (iso) => { const d = Math.round((lastDay - new Date(`${iso}T00:00:00Z`).getTime()) / 86400000); return bucket === "week" ? Math.floor(d / 7) : d; };
    const acc = new Map(); // `${group}|${idx}` -> sums
    for (const raw of raws) {
      const lab = labelOfRaw(raw);
      const g = groups.find((x) => x.match.includes(lab));
      if (!g || !raw.date_start) continue;
      const m = deriveRowMetrics(raw, ["impressions", "inline_link_clicks", "spend", "purchases", "revenue"], []);
      const key = `${g.name}|${idxOf(raw.date_start)}`;
      const c = acc.get(key) || { impressions: 0, inline_link_clicks: 0, spend: 0, purchases: 0, revenue: 0, days: new Set() };
      for (const k of ["impressions", "inline_link_clicks", "spend", "purchases", "revenue"]) c[k] += Number(m[k]) || 0;
      c.days.add(raw.date_start);
      acc.set(key, c);
    }
    const buckets = [...new Set([...acc.keys()].map((k) => Number(k.split("|")[1])))].sort((x, y) => y - x); // oldest first
    const endOf = (idx) => new Date(lastDay - idx * (bucket === "week" ? 7 : 1) * 86400000).toISOString().slice(0, 10);
    const series = groups.map((g) => {
      const points = buckets.map((idx) => {
        const c = acc.get(`${g.name}|${idx}`);
        if (!c || (bucket === "week" && c.days.size < 4)) return null; // a part-week would look like a collapse
        return { x: endOf(idx), spend: round(c.spend), impressions: Math.round(c.impressions), purchases: round(c.purchases), roas: c.spend ? round(c.revenue / c.spend) : null, aov: c.purchases ? round(c.revenue / c.purchases) : null, ctr: c.impressions ? round((c.inline_link_clicks / c.impressions) * 100) : null, cpm: c.impressions ? round((c.spend / c.impressions) * 1000) : null, cost_per_purchase: c.purchases ? round(c.spend / c.purchases) : null };
      }).filter(Boolean);
      const first = points[0]; const last = points[points.length - 1];
      const chg = (k) => (first && last && points.length > 1 ? pctChange(last[k], first[k]) : null);
      return { segment: g.name, covers: g.match, points, first_to_last_change_pct: { roas: chg("roas"), aov: chg("aov"), ctr: chg("ctr"), cpm: chg("cpm"), cost_per_purchase: chg("cost_per_purchase"), spend: chg("spend"), purchases: chg("purchases") } };
    });
    const cardMetrics = (Array.isArray(a.metrics) && a.metrics.length ? a.metrics : ["roas"]).filter((m) => ["roas", "aov", "ctr", "cpm"].includes(m));
    const FMT = { roas: ["ROAS", "x"], aov: ["AOV", "money"], ctr: ["CTR", "pct"], cpm: ["CPM", "money"], cost_per_purchase: ["Cost per purchase", "money"], spend: ["Spend", "money"] };
    const ids = [];
    const drawn = (Array.isArray(a.metrics) ? a.metrics : []).filter((m) => ["roas", "aov", "ctr", "cpm"].includes(m));
    for (const k of (drawn.length ? drawn : ["roas"])) {
      const lines = series.filter((x) => x.points.length > 1).map((x) => ({ name: x.segment, key: k, fmt: FMT[k][1], group: FMT[k][0], points: x.points.map((p) => ({ x: p.x, y: p[k] })) }));
      if (lines.length) ids.push(addVisual(ctx, { ...trend(`${FMT[k][0]} ${bucket === "week" ? "week by week" : "day by day"}, ${period.since} to ${period.until}`, lines, [], bucket === "week" ? "Each point is one full 7-day block ending on that date; part-weeks are left out." : undefined), must: true }, `${FMT[k][0]} over time for ${series.map((x) => x.segment).join(" vs ")}`));
    }
    const trending = series.filter((x) => x.points.length > 1);
    const cardItems = trending.map((x) => ({
      title: x.segment,
      sub: `${x.points.length} ${bucket}s`,
      metrics: cardMetrics.map((k) => ({ label: FMT[k][0], value: fmt(FMT[k][1], x.points[x.points.length - 1][k], cur), delta: x.first_to_last_change_pct[k], good: k === "cpm" ? "lower" : "higher", sub: `from ${fmt(FMT[k][1], x.points[0][k], cur)}` })),
    }));
    const cardIds = cardItems.length ? [addVisual(ctx, segmentCards(`First ${bucket} to last, per segment`, cardItems), "Cards per segment: first full week to last, with the change")] : [];
    return { dimension: dim, period, bucket, segments: series, note: bucket === "week" ? "Weekly blocks end on the date shown; blocks with fewer than 4 days are dropped." : undefined, visuals: takeListed(ctx), visual_ids: [...ids, ...cardIds] };
  }
  if (name === "query_insights") {
    const v = validateSpec(a, ctx.today);
    if (!v.ok) throw new Error(`Invalid query: ${v.errors.join("; ")}`);
    return runQuery(v.spec, { ...ctx, addVisual: (vis, what) => addVisual(ctx, vis, what), takeListed: () => takeListed(ctx) });
  }
  if (name === "get_heatmap") {
    const kind = ["hour_weekday", "age_gender", "weekday_week"].includes(a.kind) ? a.kind : "hour_weekday";
    const metric = ["purchases", "roas", "ctr", "cpm", "cost_per_purchase", "spend"].includes(a.metric) ? a.metric : (kind === "age_gender" ? "roas" : "purchases");
    const days = Math.min(Math.max(Number(a.last_n_days) || (kind === "age_gender" ? 14 : 28), 7), 90);
    const period = periodOf({ last_n_days: days, since: a.since, until: a.until }, ctx.today, "a");
    const group = kind === "age_gender" ? "age_gender" : kind === "hour_weekday" ? "hourly_advertiser_tz" : "none";
    const raws = await insightRows(ctx, "account", period, { breakdown: group, keys: [...new Set([metric, "impressions", "spend", "revenue", "purchases"])], daily: kind !== "age_gender" });
    const agg = (list) => { const m = aggregateRowMetrics(list.map((row) => ({ row, customEvents: [] })), [metric, "impressions"], []); return { v: Number.isFinite(Number(m[metric])) ? Number(m[metric]) : null, n: Number(m.impressions) || 0 }; };
    const bucket = new Map();
    let rows; let cols; let rowOf; let colOf; let rowTitle; let colTitle;
    if (kind === "hour_weekday") {
      rows = WEEKDAYS; cols = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0")); rowTitle = "Day"; colTitle = "Hour";
      rowOf = (r) => weekdayOf(r.date_start); colOf = (r) => Number(String(r.hourly_stats_aggregated_by_advertiser_time_zone || "").slice(0, 2));
    } else if (kind === "age_gender") {
      const ages = [...new Set(raws.map((r) => r.age).filter(Boolean))].sort(); const genders = ["female", "male"];
      rows = ages; cols = genders.map((g) => g[0].toUpperCase() + g.slice(1)); rowTitle = "Age"; colTitle = "Gender";
      rowOf = (r) => ages.indexOf(r.age); colOf = (r) => genders.indexOf(String(r.gender || "").toLowerCase());
    } else {
      const monday = (iso) => addDays(iso, -weekdayOf(iso));
      const starts = [...new Set(raws.map((r) => monday(r.date_start)))].sort();
      const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      rows = WEEKDAYS; cols = starts.map((d) => `${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}`); rowTitle = "Day"; colTitle = "Week starting";
      rowOf = (r) => weekdayOf(r.date_start); colOf = (r) => starts.indexOf(monday(r.date_start));
    }
    for (const r of raws) { const ri = rowOf(r); const ci = colOf(r); if (ri < 0 || ci < 0 || ri >= rows.length || ci >= cols.length) continue; const k = `${ri}|${ci}`; (bucket.get(k) || bucket.set(k, []).get(k)).push(r); }
    const totalImpr = raws.reduce((t, r) => t + (Number(r.impressions) || 0), 0);
    const floor = Math.max(300, totalImpr / (rows.length * cols.length) / 8);
    const isCount = metric === "purchases" || metric === "spend";
    const cells = [];
    for (const [k, list] of bucket) { const [r, c] = k.split("|").map(Number); const { v, n } = agg(list); cells.push({ r, c, v: !isCount && n < floor ? null : v, n }); }
    const kindFmt = { purchases: "num", spend: "money", roas: "x", ctr: "pct", cpm: "money", cost_per_purchase: "money" }[metric];
    const label = { purchases: "Purchases", spend: "Spend", roas: "ROAS", ctr: "CTR", cpm: "CPM", cost_per_purchase: "Cost per purchase" }[metric];
    const hm = heatmap(`${label} by ${kind === "hour_weekday" ? "day and hour" : kind === "age_gender" ? "age and gender" : "weekday and week"}, ${period.since} to ${period.until}`, { rows, cols, cells, metric: label, kind: kindFmt, lowerBetter: ["cpm", "cost_per_purchase"].includes(metric), currency: ctx.currency, rowTitle, colTitle, note: isCount ? `Totals per cell over ${days} days.` : `Cells with very little volume are left blank. Rates are recomputed from sums.` });
    if (!hm) throw new Error("Not enough data in this period to fill a grid");
    const id = addVisual(ctx, { ...hm, must: true }, `${label} heatmap (${rowTitle} by ${colTitle})`);
    const ranked = hm.cells.filter((c) => c.v !== null).sort((x, y) => (hm.lowerBetter ? x.v - y.v : y.v - x.v));
    const nm = (c) => `${rows[c.r]} / ${cols[c.c]}`;
    return { period, kind, metric, best_cells: ranked.slice(0, 3).map((c) => ({ cell: nm(c), value: c.text })), worst_cells: ranked.slice(-3).reverse().map((c) => ({ cell: nm(c), value: c.text })), visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "get_creatives") {
    const sortKey = ["spend", "roas", "purchases"].includes(a.sort_by) ? a.sort_by : "spend";
    const period = periodOf({ last_n_days: a.last_n_days || 14, since: a.since, until: a.until }, ctx.today, "a");
    const raws = await insightRows(ctx, "ad", period, { keys: ROW_KEYS });
    const ads = raws.map((raw) => ({ id: raw.ad_id, name: raw.ad_name || raw.ad_id, m: deriveRowMetrics(raw, ROW_KEYS, []) })).filter((x) => x.id && Number(x.m.spend) > 0);
    const totalSpend = ads.reduce((t, x) => t + Number(x.m.spend), 0);
    const totalsAll = totalsOf(raws, ROW_KEYS);
    const pool = sortKey === "spend" ? ads : ads.filter((x) => Number(x.m.spend) >= 0.01 * totalSpend);
    const top = pool.sort((x, y) => (Number(y.m[sortKey]) || 0) - (Number(x.m[sortKey]) || 0)).slice(0, Math.min(Math.max(Number(a.top_n) || 8, 2), 12));
    let details = {};
    try { details = await fetchAdDetails(top.map((x) => x.id), ctx.token); } catch { /* the grid shows names and numbers without pictures */ }
    const grid = creativeGrid(`Your ads, by ${sortKey}, ${period.since} to ${period.until}`, top.map((x) => ({ id: x.id, name: x.name, thumb: details[x.id]?.thumbnailUrl || null, type: details[x.id]?.creativeType || "", spend: Number(x.m.spend), roas: Number(x.m.roas), ctr: Number(x.m.ctr), purchases: Number(x.m.purchases) })), { avgRoas: Number(totalsAll.roas), currency: ctx.currency, note: "Strong = ROAS 30%+ above the account average with at least 5 purchases; Weak = under half the average. Pictures are the ad's own thumbnail." });
    if (!grid) throw new Error("Fewer than two ads with spend in this period");
    const id = addVisual(ctx, { ...grid, must: true }, "Grid of ad creatives with spend, ROAS, CTR and purchases");
    return { period, sort_by: sortKey, account_roas: round(Number(totalsAll.roas)), ads: top.map((x) => ({ name: x.name, kind: details[x.id]?.creativeType || null, spend: round(Number(x.m.spend)), roas: round(Number(x.m.roas)), ctr: round(Number(x.m.ctr)), purchases: round(Number(x.m.purchases)) })), pictures_found: Object.values(details).filter((d) => d?.thumbnailUrl).length, visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "get_changes") {
    // A window of dates (since/until) or the last N days. Automatic events from Meta itself (an ad "delivered", a review result) are counted, not listed:
    // they are not edits anyone made and used to fill the list. The whole window is fetched; what is shown is the people's edits, oldest first, so a
    // question about an earlier date is answered from that date, and the result says plainly whether the list was cut.
    const today = ctx.today;
    let sinceD; let untilD;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(a.since || "")) && /^\d{4}-\d{2}-\d{2}$/.test(String(a.until || "")) && a.since <= a.until) { sinceD = a.since; untilD = a.until; }
    else { const n = Math.min(Math.max(Number(a.last_n_days) || 7, 1), 60); untilD = today; sinceD = addDays(today, -(n - 1)); }
    if (daysSpan(sinceD, untilD) > 62) sinceD = addDays(untilD, -61);
    const sinceUnix = Math.floor(new Date(`${sinceD}T00:00:00Z`).getTime() / 1000) - 19800; // the account's day starts earlier than UTC for IST accounts: widen by 5.5 h
    const untilUnix = Math.min(Math.floor(new Date(`${addDays(untilD, 1)}T00:00:00Z`).getTime() / 1000), Math.floor(Date.now() / 1000));
    const json = await fetchActivities(ctx.accountId, ctx.token, { sinceUnix, untilUnix, fields: "actor_name,event_type,event_time,object_id,object_name,object_type,extra_data,translated_event_type", limit: 200 });
    const seenEv = new Set();
    const all = (json.data || []).map((e) => ({ when: String(e.event_time || "").slice(0, 16).replace("T", " "), who: e.actor_name || "", what: e.translated_event_type || e.event_type, on: `${e.object_type || ""} ${e.object_name || e.object_id || ""}`.trim(), detail: describeChangeDetail(typeof e.extra_data === "string" ? safeJson(e.extra_data) : e.extra_data)?.text || "" })).filter((e) => { const k = `${e.when}|${e.who}|${e.what}|${e.on}`; if (seenEv.has(k)) return false; seenEv.add(k); return true; });
    const isSystem = (e) => /^(meta|facebook)$/i.test(e.who.trim()) || !e.who;
    const people = all.filter((e) => !isSystem(e) && (!a.name_contains || `${e.on} ${e.detail}`.toLowerCase().includes(String(a.name_contains).toLowerCase()))).sort((x, y) => String(x.when).localeCompare(String(y.when)));
    const systemCount = all.length - people.length;
    const cap = Math.min(Math.max(Number(a.limit) || 60, 10), 80);
    // When there are more edits than fit, keep the ones that can move delivery or results (budgets, bids, targeting, schedule, campaign and ad set status)
    // before individual ad edits, and among equals those nearest the date the question is about (else the most recent). Counts by kind cover them all.
    const kindOf = (e) => (/budget|bid|target|audience|schedule|optimi|placement|objective|spend limit/i.test(e.what) ? "budget_bid_targeting" : /^(campaign|adset|ad_set)/i.test(e.on) || /campaign|ad set/i.test(e.what) ? "campaign_or_ad_set" : "ads");
    const weight = { budget_bid_targeting: 3, campaign_or_ad_set: 2, ads: 1 };
    const kinds = { budget_bid_targeting: 0, campaign_or_ad_set: 0, ads: 0 };
    for (const e of people) kinds[kindOf(e)] += 1;
    const focus = /^\d{4}-\d{2}-\d{2}$/.test(String(a.focus_date || "")) ? new Date(`${a.focus_date}T00:00:00Z`).getTime() : null;
    const near = (e) => (focus === null ? -new Date(String(e.when).slice(0, 10)).getTime() : Math.abs(new Date(String(e.when).slice(0, 10)).getTime() - focus));
    const kept = people.length > cap ? [...people].sort((x, y) => weight[kindOf(y)] - weight[kindOf(x)] || near(x) - near(y)).slice(0, cap).sort((x, y) => String(x.when).localeCompare(String(y.when))) : people;
    // For the model: edits grouped by day, person and kind of change (a bulk edit of 12 ad set budgets is one line with a count and examples), ranked the
    // same way, so a long list cannot be cut off at its early dates by the evidence size limit.
    const gmap = new Map();
    for (const e of people) {
      const d = String(e.when).slice(0, 10); const k = `${d}|${e.who}|${e.what}`;
      const g = gmap.get(k) || { date: d, who: e.who, what: e.what, count: 0, kind: kindOf(e), times: [], examples: [] };
      g.count += 1; g.times.push(String(e.when).slice(11, 16));
      if (g.examples.length < 3) g.examples.push({ on: String(e.on).replace(/^(CAMPAIGN|ADSET|ADGROUP|AD) /i, "").slice(0, 60), ...(e.detail ? { detail: String(e.detail).slice(0, 90) } : {}) });
      gmap.set(k, g);
    }
    const nearG = (g) => (focus === null ? -new Date(g.date).getTime() : Math.abs(new Date(g.date).getTime() - focus));
    const groups = [...gmap.values()].sort((x, y) => weight[y.kind] - weight[x.kind] || nearG(x) - nearG(y)).slice(0, 36).sort((x, y) => x.date.localeCompare(y.date) || x.times[0].localeCompare(y.times[0]))
      .map((g) => ({ date: g.date, who: g.who, what: g.what, count: g.count, between: g.times.length > 1 ? `${[...g.times].sort()[0]}-${[...g.times].sort().slice(-1)[0]}` : g.times[0], examples: g.examples }));
    const byDay = {};
    for (const e of people) { const d = String(e.when).slice(0, 10); byDay[d] = (byDay[d] || 0) + 1; }
    const coverage = { since: sinceD, until: untilD, edits_by_people: people.length, edits_by_kind: kinds, automatic_meta_events_not_listed: systemCount, groups_listed: groups.length, listed: kept.length, cut: people.length > cap, edits_per_day: byDay };
    const id = addVisual(ctx, dataTable(`Changes made by people, ${sinceD} to ${untilD}`, [{ key: "when", label: "When" }, { key: "who", label: "Who" }, { key: "what", label: "What" }, { key: "on", label: "On" }, { key: "detail", label: "Detail" }], kept.slice(-25), `${people.length} edit${people.length === 1 ? "" : "s"} by people in this window${systemCount ? `; ${systemCount} automatic Meta events (ads delivered, review results) are not listed` : ""}${people.length > kept.length ? `; budget, bid, targeting and campaign edits come first, ${kept.length} of ${people.length} are listed` : ""}${kept.length > 25 ? `; the last 25 of those are shown here` : ""}.`), "Timeline table of the edits people made in the account");
    return { window: { since: sinceD, until: untilD }, coverage, edit_groups: groups, visuals: takeListed(ctx), visual_ids: [id] };
  }
  if (name === "remember_fact") {
    const c = cleanFactValue(a.key, a.value);
    if (!c.ok) throw new Error(c.error);
    const said = String(ctx.userText || "").toLowerCase().replace(/\s+/g, " ");
    const quote = String(a.evidence || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (quote.length < 3 || !said.includes(quote)) throw new Error("Not saved: `evidence` must be the person's own words, copied exactly from their messages. Ask them, then save what they say.");
    if (a.key === "website" && !ctx.allowedHosts?.has(hostOf(c.value))) throw new Error("Not saved: that address was not given by the person.");
    const fact = await saveFact(ctx.accountId, ctx.email, { key: a.key, value: c.value, eventDate: a.event_date });
    if (a.key === "website") (ctx.allowedHosts ||= new Set()).add(hostOf(c.value));
    (ctx.savedFacts ||= []).push(`${a.key}: ${fact.value}`);
    return { saved: true, key: a.key, value: fact.value, note: "Shared with everyone who uses this ad account." };
  }
  if (name === "get_landing_pages") {
    const period = periodOf({ last_n_days: a.last_n_days || 30 }, ctx.today, "a");
    const adRows = await insightRows(ctx, "ad", period, { keys: ["spend", "purchases", "revenue"], topBySpend: 200 });
    const rows = adRows.map((raw) => { const m = deriveRowMetrics(raw, ["spend", "purchases", "revenue"], []); return { id: raw.ad_id, spend: Number(m.spend) || 0, purchases: Number(m.purchases) || 0, revenue: Number(m.revenue) || 0 }; }).sort((x, y) => y.spend - x.spend).slice(0, 200);
    let details = {};
    try { details = await fetchAdDetails(rows.map((r) => r.id), ctx.token); } catch { /* landing pages stay unresolved */ }
    let postUrls = {};
    try { postUrls = await fetchPostLandingUrls([...new Set(Object.values(details).map((d) => d.postId).filter(Boolean))], ctx.token); } catch { /* soft fail */ }
    const byUrl = new Map();
    let catalogAds = 0; let unresolvedAds = 0; let tracedSpend = 0;
    const totalSpend = rows.reduce((t, r) => t + r.spend, 0);
    for (const r of rows) {
      const d = details[r.id];
      if (d?.creativeType === "Catalog") { catalogAds += 1; continue; }
      const raw = d?.landingUrl || (d?.postId ? postUrls[d.postId] : null);
      if (!raw) { unresolvedAds += 1; continue; }
      tracedSpend += r.spend;
      let clean = raw; try { const u = new URL(raw); clean = `${u.origin}${u.pathname}`.replace(/\/+$/, "") || u.origin; } catch { /* keep as is */ }
      if (!byUrl.has(clean)) byUrl.set(clean, { url: clean, label: extractLandingPageLabel(clean), ads: 0, spend: 0, purchases: 0, revenue: 0 });
      const g = byUrl.get(clean); g.ads += 1; g.spend += r.spend; g.purchases += r.purchases; g.revenue += r.revenue;
    }
    const orderBy = ["spend", "ads", "purchases", "roas"].includes(a.order_by) ? a.order_by : "spend";
    const keyOf = (g) => (orderBy === "roas" ? (g.spend >= 0.02 * tracedSpend && g.spend > 0 ? g.revenue / g.spend : -1) : g[orderBy]);
    const allPages = [...byUrl.values()];
    const topN = Math.min(Math.max(Number(a.top_n) || 8, 1), 15);
    const pages = [...byUrl.values()].sort((x, y) => keyOf(y) - keyOf(x) || y.spend - x.spend).slice(0, topN).map((g) => ({ ...g, spend: round(g.spend), revenue: round(g.revenue), roas: g.spend > 0 ? round(g.revenue / g.spend) : null, share_of_traced_spend_pct: tracedSpend > 0 ? round((g.spend / tracedSpend) * 100) : null }));
    ctx.found = pages.slice(0, 4).map((g) => `${g.url} (spend ${g.spend}, ROAS ${g.roas})`);
    for (const g of pages) { const h = hostOf(g.url); if (h) (ctx.allowedHosts ||= new Set()).add(h); }
    if (!pages.length) return { period, pages: [], note: "No landing page could be resolved from the ads (catalog or boosted-post ads, or none ran). Ask the person for their website address.", visuals: [], visual_ids: [] };
    const cur = ctx.currency;
    const id = addVisual(ctx, dataTable(`Pages the ads send traffic to, ${period.since} to ${period.until}`, [{ key: "page", label: "Page" }, { key: "ads", label: "Ads", align: "right" }, { key: "spend", label: "Spend", align: "right" }, { key: "purchases", label: "Purchases", align: "right" }, { key: "roas", label: "ROAS", align: "right" }], pages.map((g) => ({ page: g.url.replace(/^https?:\/\//, "").slice(0, 70), ads: String(g.ads), spend: fmt("money", g.spend, cur), purchases: fmt("num", g.purchases), roas: fmt("x", g.roas) }))), "Table of the pages the ads send traffic to, with spend and ROAS");
    const orderLabel = { spend: "spend", ads: "number of ads", purchases: "purchases", roas: "ROAS" }[orderBy];
    const barId = addVisual(ctx, barList(`Pages ranked by ${orderLabel}, ${period.since} to ${period.until}`, pages.slice(0, 10).map((g) => ({ label: g.label || g.url.replace(/^https?:\/\//, ""), value: Number(orderBy === "ads" ? g.ads : orderBy === "purchases" ? g.purchases : orderBy === "roas" ? g.roas : g.spend) || 0, text: orderBy === "ads" ? `${g.ads} ads` : orderBy === "purchases" ? fmt("num", g.purchases) : orderBy === "roas" ? fmt("x", g.roas) : fmt("money", g.spend, cur) })), { note: `${Math.round(totalSpend > 0 ? (tracedSpend / totalSpend) * 100 : 0)}% of the ads' spend could be traced to a page.` }), `Ranking of the pages by ${orderLabel}`);
    const shownAds = pages.reduce((t, g) => t + g.ads, 0);
    const tracedAds = allPages.reduce((t, g) => t + g.ads, 0);
    const otherPages = allPages.length - pages.length;
    return { period, order_by: orderBy, pages, coverage: { ads_read: rows.length, ads_read_is_capped_at: rows.length >= 200 ? 200 : null, ads_on_the_pages_shown: shownAds, ads_on_other_pages_not_shown: tracedAds - shownAds, other_pages_not_shown: otherPages, catalog_ads_without_a_single_page: catalogAds, ads_whose_page_could_not_be_resolved: unresolvedAds, spend_traced_to_a_page_pct: totalSpend > 0 ? Math.round((tracedSpend / totalSpend) * 100) : null }, visuals: takeListed(ctx), visual_ids: [barId, id] };
  }
  if (name === "get_campaign_overlap") {
    const period = periodOf({ last_n_days: a.last_n_days || 30 }, ctx.today, "a");
    const t0 = Date.now();
    let picks = (Array.isArray(a.campaign_ids) ? a.campaign_ids : []).map(String).filter((x) => /^\d{8,}$/.test(x)).slice(0, 5);
    const names = new Map();
    if (picks.length < 2) {
      const rows = await insightRows(ctx, "campaign", period, { keys: ["spend", "reach"], topBySpend: 12 });
      const ranked = rows.map((raw) => ({ id: String(raw.campaign_id), name: raw.campaign_name || "?", spend: Number(raw.spend) || 0 })).sort((x, y) => y.spend - x.spend).slice(0, 5);
      picks = ranked.map((r) => r.id); for (const r of ranked) names.set(r.id, r.name);
    } else {
      const got = await graphGet("", ctx.token, { ids: picks.join(","), fields: "name" }).catch(() => ({}));
      for (const id of picks) names.set(id, got?.[id]?.name || id);
    }
    if (picks.length < 2) return { period, note: "Fewer than two campaigns delivered in this window, so there is nothing to compare." };
    const reachOf = async (ids) => {
      const r = await graphGet(`/${ctx.accountId}/insights`, ctx.token, { fields: "reach,spend", time_range: { since: period.since, until: period.until }, filtering: [{ field: "campaign.id", operator: "IN", value: ids }] });
      return { reach: Number(r?.data?.[0]?.reach) || 0, spend: Number(r?.data?.[0]?.spend) || 0 };
    };
    const singles = {};
    for (let i = 0; i < picks.length; i += 5) await Promise.all(picks.slice(i, i + 5).map(async (id) => { try { const r = await reachOf([id]); singles[id] = { name: names.get(id) || id, reach: r.reach, spend: r.spend }; } catch { /* left out */ } }));
    const ids = picks.filter((id) => singles[id]?.reach > 0);
    const pairs = []; for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i], ids[j]]);
    const unions = []; let skipped = 0;
    for (let i = 0; i < pairs.length; i += 5) {
      if (Date.now() - t0 > 22000) { skipped += pairs.length - i; break; }
      await Promise.all(pairs.slice(i, i + 5).map(async ([x, y]) => { try { const r = await reachOf([x, y]); unions.push({ a: x, b: y, reach: r.reach }); } catch { skipped += 1; } }));
    }
    const ranked = rankOverlaps(singles, unions);
    const short = distinctLabels(ranked.slice(0, 8).flatMap((p) => [p.a, p.b]));
    const id = ranked.length ? addVisual(ctx, barList(`Audience overlap between campaign pairs (share of the smaller one's reach), ${period.since} to ${period.until}`, ranked.slice(0, 8).map((p) => ({ label: `${short(p.a)} + ${short(p.b)}`, value: p.overlap_pct_of_smaller || 0, text: `${p.overlap_pct_of_smaller}%` })), { unit: "%", note: "Measured: reach together vs reach separately" }), "Measured overlap between campaign pairs") : null;
    return { period, campaigns: ids.map((x) => ({ id: x, name: singles[x].name, reach: singles[x].reach, spend: round(singles[x].spend) })), pairs: ranked.slice(0, 10), coverage: { campaigns_compared: ids.length, pairs_measured: unions.length, pairs_skipped_for_time: skipped }, note: "Overlap is measured from unique reach over the whole period (the same people counted once), not inferred from targeting. A high share on a pair means the two campaigns are reaching many of the same people.", visuals: [], visual_ids: id ? [id] : [] };
  }
  if (name === "get_format_breakdown") {
    const period = periodOf({ last_n_days: a.last_n_days || 14 }, ctx.today, "a");
    const adRows = await insightRows(ctx, "ad", period, { keys: ["spend", "purchases", "revenue"], topBySpend: 150 });
    const rows = adRows.map((raw) => { const m = deriveRowMetrics(raw, ["spend", "purchases", "revenue"], []); return { id: raw.ad_id, spend: Number(m.spend) || 0, purchases: Number(m.purchases) || 0, revenue: Number(m.revenue) || 0 }; });
    let details = {};
    try { details = await fetchAdDetails(rows.map((r) => r.id), ctx.token); } catch { /* formats stay unknown */ }
    const groups = new Map(); let unknown = 0;
    const totalSpend = rows.reduce((t, r) => t + r.spend, 0); const totalRev = rows.reduce((t, r) => t + r.revenue, 0);
    for (const r of rows) {
      const kind = details[r.id]?.kind;
      if (!kind) { unknown += 1; continue; }
      if (!groups.has(kind)) groups.set(kind, { format: kind, ads: 0, spend: 0, purchases: 0, revenue: 0 });
      const g = groups.get(kind); g.ads += 1; g.spend += r.spend; g.purchases += r.purchases; g.revenue += r.revenue;
    }
    const formats = [...groups.values()].sort((x, y) => y.spend - x.spend).map((g) => ({ ...g, spend: round(g.spend), revenue: round(g.revenue), share_of_spend_pct: totalSpend > 0 ? Math.round((g.spend / totalSpend) * 1000) / 10 : null, roas: g.spend > 0 ? round(g.revenue / g.spend) : null, cost_per_purchase: g.purchases > 0 ? round(g.spend / g.purchases) : null, thin_volume: g.purchases < 20 || g.spend < 0.02 * totalSpend }));
    return { period, formats, account: { spend: round(totalSpend), roas: totalSpend > 0 ? round(totalRev / totalSpend) : null }, coverage: { ads_read: rows.length, ads_read_is_capped_at: rows.length >= 150 ? 150 : null, ads_whose_format_is_unknown: unknown }, note: "Formats are grouped from the ads' creatives: Partnership (branded content) beats Catalog, then Carousel, Video, Image. A format with thin_volume has too few purchases or too little spend to call a winner." };
  }
  if (name === "get_audience_split") {
    const period = periodOf({ last_n_days: a.last_n_days || 7 }, ctx.today, "a");
    const raws = await insightRows(ctx, "adset", period, { keys: ["spend", "purchases", "revenue"], topBySpend: 300 });
    const rows = raws.map((raw) => { const m = deriveRowMetrics(raw, ["spend", "purchases", "revenue"], []); return { id: String(raw.adset_id), name: raw.adset_name || "?", campaign: raw.campaign_name || "?", spend: Number(m.spend) || 0, purchases: Number(m.purchases) || 0, revenue: Number(m.revenue) || 0 }; });
    const targeting = {};
    for (let i = 0; i < rows.length; i += 50) {
      try {
        const got = await graphGet("", ctx.token, { ids: rows.slice(i, i + 50).map((r) => r.id).join(","), fields: "targeting{custom_audiences,excluded_custom_audiences}" });
        for (const [id, o] of Object.entries(got || {})) targeting[id] = o?.targeting || {};
      } catch { /* those ad sets are classified by name only */ }
    }
    let audiences = [];
    try { audiences = (await graphGetAllPages(`/${ctx.accountId}/customaudiences`, ctx.token, { fields: "id,name,subtype", limit: 500 })).data || []; } catch { /* names only */ }
    const sub = new Map(audiences.map((x) => [String(x.id), { name: x.name, subtype: String(x.subtype || "").toUpperCase() }]));
    const NAME_RT = /\b(retarget\w*|re-?target\w*|remarket\w*|warm|abandon\w*|custom data|existing (customers?|buyers?)|past (buyers|purchasers)|(site |website |page )?(visitors?|viewers?|engagers?))\b|(^|[\s_|+-])RT([\s_|+-]|$)/i;
    const sides = { retargeting: { ad_sets: 0, spend: 0, revenue: 0, purchases: 0, list: [] }, prospecting: { ad_sets: 0, spend: 0, revenue: 0, purchases: 0, list: [] } };
    const basis = { by_audience: 0, by_name: 0, no_signal_counted_as_prospecting: 0 };
    for (const r of rows) {
      const inc = (targeting[r.id]?.custom_audiences || []).map((x) => sub.get(String(x.id))).filter(Boolean);
      const own = inc.filter((x) => x.subtype !== "LOOKALIKE");
      let side = "prospecting"; let why;
      if (own.length) { side = "retargeting"; why = `targets ${own.slice(0, 2).map((x) => x.name).join(", ")}`; basis.by_audience += 1; }
      else if (NAME_RT.test(`${r.name} ${r.campaign}`)) { side = "retargeting"; why = "named as retargeting"; basis.by_name += 1; }
      else if (!inc.length) { basis.no_signal_counted_as_prospecting += 1; }
      const g = sides[side]; g.ad_sets += 1; g.spend += r.spend; g.revenue += r.revenue; g.purchases += r.purchases; g.list.push({ ...r, why });
    }
    const totalSpend = sides.retargeting.spend + sides.prospecting.spend; const totalRev = sides.retargeting.revenue + sides.prospecting.revenue;
    const out = Object.fromEntries(Object.entries(sides).map(([k, g]) => [k, { ad_sets: g.ad_sets, spend: round(g.spend), share_of_spend_pct: totalSpend > 0 ? Math.round((g.spend / totalSpend) * 1000) / 10 : null, revenue: round(g.revenue), share_of_revenue_pct: totalRev > 0 ? Math.round((g.revenue / totalRev) * 1000) / 10 : null, purchases: g.purchases, roas: g.spend > 0 ? round(g.revenue / g.spend) : null, cost_per_purchase: g.purchases > 0 ? round(g.spend / g.purchases) : null, campaigns: Object.values(g.list.reduce((m, x) => { const c = (m[x.campaign] ||= { name: x.campaign, ad_sets: 0, spend: 0, revenue: 0 }); c.ad_sets += 1; c.spend += x.spend; c.revenue += x.revenue; return m; }, {})).sort((x, y) => y.revenue - x.revenue).slice(0, 8).map((c) => ({ name: c.name, ad_sets: c.ad_sets, spend: round(c.spend), revenue: round(c.revenue), roas: c.spend > 0 ? round(c.revenue / c.spend) : null })), top_ad_sets: g.list.sort((x, y) => y.revenue - x.revenue).slice(0, k === "retargeting" ? 8 : 3).map((x) => ({ name: x.name, campaign: x.campaign, revenue: round(x.revenue), roas: x.spend > 0 ? round(x.revenue / x.spend) : null, why: x.why })) }]));
    const cur = ctx.currency;
    const id = addVisual(ctx, barList(`Revenue by audience type, ${period.since} to ${period.until}`, [["Prospecting", "prospecting"], ["Retargeting", "retargeting"]].map(([l, k]) => ({ label: l, value: out[k].revenue || 0, text: `${fmt("money", out[k].revenue, cur)} (${out[k].share_of_revenue_pct ?? "–"}%)` })), { note: `Spend: prospecting ${out.prospecting.share_of_spend_pct ?? "–"}%, retargeting ${out.retargeting.share_of_spend_pct ?? "–"}%` }), "Revenue split, retargeting vs prospecting");
    return { period, ...out, account: { spend: round(totalSpend), revenue: round(totalRev), roas: totalSpend > 0 ? round(totalRev / totalSpend) : null }, coverage: { ad_sets_read: rows.length, ad_sets_read_is_capped_at: rows.length >= 300 ? 300 : null, classified_by: basis }, note: "Each ad set is retargeting when it targets a custom audience that is not a lookalike (visitors, engagers, customer lists) or is named as retargeting; everything else is prospecting, including broad / Advantage+ ad sets with no audience signal (Meta may still show those to existing customers). Retargeting ROAS is naturally high and limited by the size of the audience: judge it with frequency and audience size, not ROAS alone.", visuals: [], visual_ids: [id] };
  }
  if (name === "read_landing_page") { assertAllowedUrl(ctx, a.url); return readPage(a.url); }
  if (name === "review_page_visually") {
    assertAllowedUrl(ctx, a.url);
    (ctx.reviewed ||= []).push(String(a.url));
    if ((ctx.pagesReviewed = (ctx.pagesReviewed || 0) + 1) > 2) throw new Error("At most two pages can be reviewed in one answer");
    const shots = await capturePage(a.url);
    if (!shots.length) throw new Error("The page could not be opened in a browser (it may block automated visits or be down)");
    const ids = await Promise.all(shots.map((s) => saveImage(ctx.email, ctx.threadId, s.mime, s.buffer)));
    let review = null; let reviewError = "";
    try { review = await reviewScreens({ shots, url: a.url, context: ctx.cro || "", bill: ctx.bill }); } catch (e) { reviewError = String(e.message || e).slice(0, 160); }
    const visual = { type: "screenshots", title: `Page review: ${String(a.url).replace(/^https?:\/\//, "").slice(0, 70)}`, url: a.url, shots: shots.map((s, i) => ({ device: s.device, imageId: ids[i], width: s.width, height: s.height, truncated: s.truncated })), findings: review?.findings || [], note: review ? undefined : `The visual review was unavailable${reviewError ? ` (${reviewError.slice(0, 160)})` : ""}; the screenshots are still shown.` };
    const vid = addVisual(ctx, visual, "Phone and desktop screenshots of the page with the specialist's numbered findings");
    let text = null;
    try { const t = await readPage(a.url); text = { title: t.title, headings: t.headings?.slice(0, 10), buttons: t.buttons_and_links_text?.slice(0, 12), prices_seen: t.prices_seen, signals_present_in_text: t.signals_present_in_text }; } catch { /* the screenshots are the main evidence */ }
    return { url: a.url, screenshots_taken: shots.map((s) => s.device), first_impression: review?.first_impression, strengths: review?.strengths, findings: review?.findings, review_unavailable: reviewError || undefined, page_text: text, visuals: takeListed(ctx), visual_ids: [vid] };
  }
  if (name === "list_entities") {
    // Campaigns, ad sets or ads with their budgets, status and the day each was CREATED in the account. With created_since / created_until it lists what
    // was launched in that window (every status, newest first) and shows it as a table.
    const level = ["adset", "ad"].includes(a.level) ? a.level : "campaign";
    const fields = { campaign: "id,name,effective_status,objective,daily_budget,lifetime_budget,created_time", adset: "id,name,effective_status,campaign{name},daily_budget,lifetime_budget,optimization_goal,created_time", ad: "id,name,effective_status,adset{name},campaign{name},created_time" }[level];
    const res = await graphGetAllPages(`/${ctx.accountId}/${level}s`, ctx.token, { fields, limit: 200 });
    const windowed = /^\d{4}-\d{2}-\d{2}$/.test(String(a.created_since || ""));
    const wantIds = Array.isArray(a.ids) && a.ids.length ? new Set(a.ids.map(String)) : null;
    const wantNames = Array.isArray(a.names) && a.names.length ? new Set(a.names.map((x) => String(x).toLowerCase())) : null;
    const active = windowed || wantIds || wantNames ? false : a.only_active !== false;
    const named = (e) => nameHas(e.name, a.name_contains) && (!wantIds && !wantNames ? true : (wantIds && wantIds.has(String(e.id))) || (wantNames && wantNames.has(String(e.name).toLowerCase())));
    let items = (res.data || []).filter((e) => (!active || e.effective_status === "ACTIVE") && named(e)).map((e) => ({ id: e.id, name: e.name, status: e.effective_status, created: String(e.created_time || "").slice(0, 10), ...(e.objective ? { objective: e.objective } : {}), ...(e.campaign?.name ? { campaign: e.campaign.name } : {}), ...(e.adset?.name ? { ad_set: e.adset.name } : {}), ...(e.optimization_goal ? { goal: e.optimization_goal } : {}), budget: e.daily_budget ? `${Math.round(Number(e.daily_budget) / 100)}/day` : e.lifetime_budget ? `${Math.round(Number(e.lifetime_budget) / 100)} lifetime` : "set at campaign level" }));
    if (windowed) {
      const until = /^\d{4}-\d{2}-\d{2}$/.test(String(a.created_until || "")) ? a.created_until : ctx.today;
      items = createdIn(items, a.created_since, until);
      const label = { campaign: "Campaigns", adset: "Ad sets", ad: "Ads" }[level];
      const id = addVisual(ctx, dataTable(`${label} launched, ${a.created_since} to ${until}`, [{ key: "created", label: "Launched" }, { key: "name", label: "Name" }, { key: "status", label: "Status" }, { key: "campaign", label: "Campaign" }], items.slice(0, 25).map((e) => ({ created: e.created, name: e.name, status: String(e.status || "").toLowerCase().replace(/_/g, " "), campaign: e.campaign || e.ad_set || "" })), `The launch date is the day the ${level === "adset" ? "ad set" : level} was created in the account; a copy of an existing one gets the date of the copy.${items.length > 25 ? ` The latest 25 of ${items.length} are shown.` : ""}`), `Table of ${level}s created in the window`);
      // exact counts over ALL of them (the rows shown are capped): active, paused on their own, held down by a paused campaign, anything else
      const bucket = (st) => (st === "ACTIVE" ? "active" : st === "PAUSED" ? "paused on their own" : st === "CAMPAIGN_PAUSED" ? "paused by their campaign" : "other (archived, in review, ...)");
      const by_status = {}; for (const e of items) by_status[bucket(e.status)] = (by_status[bucket(e.status)] || 0) + 1;
      return { level, created_window: { since: a.created_since, until }, total_matching: items.length, by_status, items: items.slice(0, 60), visuals: takeListed(ctx), visual_ids: [id] };
    }
    return { level, total_matching: items.length, items: items.slice(0, wantIds || wantNames ? 60 : 50) };
  }
  throw new Error(`Unknown tool ${name}`);
}

const daysSpan = (x, y) => Math.round((new Date(`${y}T00:00:00Z`) - new Date(`${x}T00:00:00Z`)) / 86400000) + 1;
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

/** A tool result as the model sees it: compact JSON, cut to a size cap. */
export function forModel(result) {
  const text = JSON.stringify(result);
  return text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}…[truncated: ${text.length - MAX_TOOL_CHARS} more characters; ask for fewer rows]` : text;
}

// Name, currency and time zone of an ad account do not change from one question to the next: read once per warm server instance for ten minutes (it was a Meta call at the start of every turn, twice in some flows).
const metaCache = new Map();
export async function accountMeta(accountId, token) {
  const hit = metaCache.get(accountId);
  if (hit && Date.now() - hit.at < 600000) return hit.value;
  const m = await graphGet(`/${accountId}`, token, { fields: "name,currency,timezone_name" });
  const value = { name: m.name, currency: m.currency, timezone: m.timezone_name };
  metaCache.set(accountId, { at: Date.now(), value });
  return value;
}
export { getMetric };
