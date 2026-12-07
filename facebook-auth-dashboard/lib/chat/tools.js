import { readPage } from "./pageReader";
import { graphGet, graphGetAllPages, graphGetInsights } from "../facebookGraph";
import { fetchActivities } from "../activityLog";
import { describeChangeDetail } from "../activityChangeDetail";
import { BREAKDOWN_GROUPS, aggregateRowMetrics, deriveRowMetrics, getMetric, resolveGraphFields } from "../insightsMetrics";

// The compact, read-only tools an RCA agent gets. Each returns a SMALL summary (never raw
// tables) and does the arithmetic in code: models are unreliable at date maths and at maths over many rows.

const FUNNEL_KEYS = ["spend", "impressions", "clicks", "ctr", "cpc", "cpm", "frequency", "landing_page_views", "add_to_cart", "initiate_checkout", "add_payment_info", "purchases", "revenue", "roas", "cost_per_purchase", "aov", "lpv_rate", "cart_rate", "ic_rate", "ic_to_purchase_rate", "cvr_rate"];
const ROW_KEYS = ["spend", "impressions", "clicks", "ctr", "cpc", "cpm", "frequency", "purchases", "revenue", "roas", "cost_per_purchase", "aov", "landing_page_views", "add_to_cart", "initiate_checkout"];
const NAME_FIELD = { campaign: "campaign_name", adset: "adset_name", ad: "ad_name" };
const ID_FIELD = { campaign: "campaign_id", adset: "adset_id", ad: "ad_id" };
const MAX_TOOL_CHARS = 7000;

const round = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : v ?? null);
const roundObj = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));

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

async function insightRows(ctx, level, period, { breakdown = "none", keys = ROW_KEYS, daily = false, campaignIds = null } = {}) {
  const group = BREAKDOWN_GROUPS.find((g) => g.value === breakdown) || BREAKDOWN_GROUPS[0];
  const fields = resolveGraphFields(keys, [], level === "account" ? "account" : level);
  const params = { level: level === "account" ? "account" : level, fields: fields.join(","), time_range: { since: period.since, until: period.until }, limit: 500 };
  if (group.breakdowns.length) params.breakdowns = group.breakdowns.join(",");
  if (daily) params.time_increment = 1;
  if (campaignIds?.length) params.filtering = [{ field: "campaign.id", operator: "IN", value: campaignIds }];
  const json = await graphGetInsights(`/${ctx.accountId}/insights`, ctx.token, params);
  return json.data || [];
}

const labelOf = (raw, level, group) => {
  const base = level === "account" ? "Account" : raw[NAME_FIELD[level]] || raw[ID_FIELD[level]] || "?";
  const parts = [];
  for (const b of (BREAKDOWN_GROUPS.find((g) => g.value === group) || {}).breakdowns || []) parts.push(raw[b]);
  return parts.length ? `${base} | ${parts.join(" / ")}` : base;
};

function topRows(raws, level, { keys, top_n = 12, sort_by = "spend", breakdown = "none" }) {
  const derived = raws.map((raw) => ({ label: labelOf(raw, level, breakdown), date: raw.date_start, m: deriveRowMetrics(raw, keys, []) }));
  const sortKey = keys.includes(sort_by) ? sort_by : "spend";
  derived.sort((a, b) => (Number(b.m[sortKey]) || 0) - (Number(a.m[sortKey]) || 0));
  return derived.slice(0, Math.min(Math.max(Number(top_n) || 12, 1), 25)).map((d) => ({ name: d.label, ...(d.date ? { date: d.date } : {}), ...roundObj(d.m) }));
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
          daily: { type: "boolean", description: "One row per day (a trend). Default false." },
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
      name: "get_changes",
      description: "What was changed in the ad account (budget edits, status changes, new/edited ads, targeting edits) in the last N days, newest first, with who and what changed from/to.",
      parameters: { type: "object", properties: { last_n_days: { type: "integer", description: "1-30. Default 7." }, limit: { type: "integer", description: "Max events, up to 60. Default 40." } } },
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
      name: "list_entities",
      description: "The structure of the account: campaigns or ad sets with status, objective, budget. Use to find ids/names or check what is active.",
      parameters: { type: "object", properties: { level: { type: "string", enum: ["campaign", "adset"] }, only_active: { type: "boolean", description: "Default true." }, name_contains: { type: "string" } }, required: ["level"] },
    },
  },
];

export async function runTool(name, args, ctx) {
  const a = args || {};
  if (name === "get_performance") {
    const level = ["account", "campaign", "adset", "ad"].includes(a.level) ? a.level : "campaign";
    const period = periodOf(a, ctx.today);
    const { campaignIds, scope } = await scopeFor(ctx, level, period);
    const raws = await insightRows(ctx, level, period, { breakdown: a.breakdown, keys: level === "account" && !a.breakdown ? FUNNEL_KEYS : ROW_KEYS, daily: !!a.daily, campaignIds });
    const keys = level === "account" && !a.breakdown ? FUNNEL_KEYS : ROW_KEYS;
    return { period, level, ...(scope ? { scope } : {}), breakdown: a.breakdown || "none", rows_in_data: raws.length, totals: totalsOf(raws, keys), rows: topRows(raws, level, { keys, top_n: a.top_n, sort_by: a.sort_by, breakdown: a.breakdown || "none" }) };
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
    const tA = totalsOf(accA, FUNNEL_KEYS);
    const tB = totalsOf(accB, FUNNEL_KEYS);
    const change = Object.fromEntries(FUNNEL_KEYS.map((k) => [k, pctChange(tA[k], tB[k])]));
    const idx = (raws) => new Map(raws.map((raw) => [labelOf(raw, level, breakdown), deriveRowMetrics(raw, ROW_KEYS, [])]));
    const mA = idx(rowsA);
    const mB = idx(rowsB);
    const names = new Set([...mA.keys(), ...mB.keys()]);
    const entities = [...names].map((n) => {
      const x = mA.get(n) || {}; const y = mB.get(n) || {};
      const d = (k) => (Number(x[k]) || 0) - (Number(y[k]) || 0);
      return { name: n, spend_a: round(x.spend || 0), spend_b: round(y.spend || 0), spend_delta: round(d("spend")), purchases_a: round(x.purchases || 0), purchases_b: round(y.purchases || 0), revenue_delta: round(d("revenue")), roas_a: round(x.roas), roas_b: round(y.roas), cpa_a: round(x.cost_per_purchase), cpa_b: round(y.cost_per_purchase), ctr_a: round(x.ctr), ctr_b: round(y.ctr), cpm_a: round(x.cpm), cpm_b: round(y.cpm), _size: Math.abs(d("spend")) + Math.abs(d("revenue")) * 0.1 };
    }).sort((p, q) => q._size - p._size).slice(0, Math.min(Math.max(Number(a.top_n) || 8, 1), 15)).map(({ _size, ...rest }) => rest);
    return { period_a: pa, period_b: pb, account_a: tA, account_b: tB, account_pct_change_a_vs_b: change, level, ...(scope ? { scope } : {}), breakdown, biggest_movers: entities, entities_seen: names.size };
  }
  if (name === "get_changes") {
    const days = Math.min(Math.max(Number(a.last_n_days) || 7, 1), 30);
    const untilUnix = Math.floor(Date.now() / 1000);
    const json = await fetchActivities(ctx.accountId, ctx.token, { sinceUnix: untilUnix - days * 86400, untilUnix, fields: "actor_name,event_type,event_time,object_id,object_name,object_type,extra_data,translated_event_type", limit: 200 });
    const events = (json.data || []).slice(0, Math.min(Number(a.limit) || 40, 60)).map((e) => ({ when: String(e.event_time || "").slice(0, 16).replace("T", " "), who: e.actor_name, what: e.translated_event_type || e.event_type, on: `${e.object_type || ""} ${e.object_name || e.object_id || ""}`.trim(), detail: describeChangeDetail(typeof e.extra_data === "string" ? safeJson(e.extra_data) : e.extra_data) || undefined }));
    return { days, total_events_in_window: (json.data || []).length, shown: events.length, events };
  }
  if (name === "read_landing_page") return readPage(a.url);
  if (name === "list_entities") {
    const level = a.level === "adset" ? "adset" : "campaign";
    const fields = level === "campaign" ? "id,name,effective_status,objective,daily_budget,lifetime_budget" : "id,name,effective_status,campaign{name},daily_budget,lifetime_budget,optimization_goal";
    const res = await graphGetAllPages(`/${ctx.accountId}/${level}s`, ctx.token, { fields, limit: 200 });
    const active = a.only_active !== false;
    const items = (res.data || []).filter((e) => (!active || e.effective_status === "ACTIVE") && (!a.name_contains || String(e.name).toLowerCase().includes(String(a.name_contains).toLowerCase())));
    return { level, total_matching: items.length, items: items.slice(0, 50).map((e) => ({ id: e.id, name: e.name, status: e.effective_status, ...(e.objective ? { objective: e.objective } : {}), ...(e.campaign?.name ? { campaign: e.campaign.name } : {}), ...(e.optimization_goal ? { goal: e.optimization_goal } : {}), budget: e.daily_budget ? `${Number(e.daily_budget) / 100}/day` : e.lifetime_budget ? `${Number(e.lifetime_budget) / 100} lifetime` : "campaign-level" })) };
  }
  throw new Error(`Unknown tool ${name}`);
}

function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

/** A tool result as the model sees it: compact JSON, cut to a size cap. */
export function forModel(result) {
  const text = JSON.stringify(result);
  return text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}…[truncated: ${text.length - MAX_TOOL_CHARS} more characters; ask for fewer rows]` : text;
}

export async function accountMeta(accountId, token) {
  const m = await graphGet(`/${accountId}`, token, { fields: "name,currency,timezone_name" });
  return { name: m.name, currency: m.currency, timezone: m.timezone_name };
}
export { getMetric };
