import { Cancelled, chat, parseJson, textOf } from "../llm";
import { CHAT_MODEL } from "../models";
import { DIMENSIONS, INCREMENTS, LEVELS, METRIC_HELP, validateSpec } from "../query";

// For questions no fixed workflow covers: one small call turns the question into 1-4 validated data queries (query_insights specs).
// Code checks every spec against what Meta can do; a bad spec gets ONE retry with the exact errors. The model chooses WHAT to ask for;
// code decides whether it is allowed, fetches it, and sums it.
const PROMPT = (today) => `You turn a marketer's question about their Meta ads account into data queries. Today is ${today}. Reply with ONE JSON object and nothing else:
{"queries": [ ... up to 4 query objects ... ], "modules": [], "ask": null, "unsupported": null}

A query object:
{"level": "${LEVELS.join("|")}", "metrics": [from the list], "breakdown": "${Object.keys(DIMENSIONS).join("|")}", "time": {"last_n_days": 14, "since": "YYYY-MM-DD", "until": "YYYY-MM-DD", "increment": "${INCREMENTS.join("|")}"}, "compare_previous": false, "filter": {"campaign_name_contains": "", "adset_name_contains": "", "ad_name_contains": ""}, "sort_by": "metric", "order": "desc|asc", "top_n": 12, "min_impressions": 0}
Use only the fields you need. "time" uses EITHER last_n_days OR since+until.

Modules (OPTIONAL extras, up to 3, ONLY when the question needs something a query cannot give; most questions need only queries):
{"module":"compare","level":"campaign|adset|ad","focus":"delivery|results","time":{"last_n_days":14,"since":"YYYY-MM-DD","until":"YYYY-MM-DD"}}  this period against the equal one before, side by side with the biggest movers (focus delivery = impressions, reach, frequency, CPM; results = ROAS and cost per purchase)
{"module":"daily","metrics":[up to 4 of impressions|frequency|cpm|spend|roas|purchases|ctr],"time":{...}}  the account day by day, with a marker at the day it shifted
{"module":"changes","time":{"since":"YYYY-MM-DD","until":"YYYY-MM-DD"}}  the edits people made in the account (budgets, bids, targeting, status) in a window of up to 60 days
{"module":"creatives","time":{...}}  the top ads with their pictures and numbers
{"module":"heatmap","kind":"hour_weekday|age_gender|weekday_week","metric":"purchases|roas|ctr|cpm|cost_per_purchase|spend","time":{...}}  a grid

Metrics (key: meaning):
${Object.entries(METRIC_HELP).map(([k, v]) => `${k}: ${v}`).join("; ")}

Rules:
- "trend", "over time", "week by week", "how has X moved" -> time.increment "week" (or "day" for 14 days or less), default 30 days. Several segments over time are ONE query with a breakdown; the system draws every segment, so never filter segments by name (names like iphone or android only matter for how you describe the answer).
- "lift", "change", "vs before", "improved", "dropped" with no time series -> compare_previous true with increment "none" (a time series already shows direction).
- A ranking by a rate (ctr, roas, aov, cost_per_purchase...) needs volume: set min_impressions (for example 2000) when ranking ads or ad sets.
- Name filters only for text the person quotes or clearly names ("campaigns with Khushi in the name").
- Prefer ONE query that answers everything over several; at most 4. ad or adset level with a breakdown or a time step needs a name filter and is limited, so use campaign or account level unless a name is given.
- Default period when none is given: 14 days for splits and comparisons, 30 for trends, 7 for plain rankings. "Current" or "now" is not a period.
- NOT available: orders, margins, profit, Shopify or Google Analytics data, audience overlap, creative content or thumbnails, competitor data, anything outside Meta ads numbers. If the question needs one of these, set "unsupported" to a short plain reason (and still add queries for the closest data that IS available when that helps).
- If something essential is missing (which campaign? which period for a date-less 'last time'?) set "ask" to ONE short question and leave queries empty. Do not ask when a sensible default exists.

Examples:
Q: CTR by age group week by week last month -> {"queries":[{"level":"account","metrics":["ctr"],"breakdown":"age","time":{"last_n_days":30,"increment":"week"}}],"ask":null,"unsupported":null}
Q: which ads with Khushi in the name have the best AOV in the last 14 days -> {"queries":[{"level":"ad","metrics":["aov","purchases","spend"],"time":{"last_n_days":14},"filter":{"ad_name_contains":"Khushi"},"sort_by":"aov","min_impressions":2000}],"ask":null,"unsupported":null}
Q: how did spend and ROAS change for each campaign versus the previous 14 days -> {"queries":[{"level":"campaign","metrics":["spend","roas"],"time":{"last_n_days":14},"compare_previous":true,"sort_by":"spend"}],"ask":null,"unsupported":null}
Q: did my ROAS or frequency change after the budget edits on 10 Nov, and who made them -> {"queries":[],"modules":[{"module":"compare","level":"campaign","focus":"results","time":{"since":"2026-11-10","until":"2026-12-07"}},{"module":"changes","time":{"since":"2026-11-03","until":"2026-12-07"}}],"ask":null,"unsupported":null}
Q: what is my profit margin per order -> {"queries":[],"ask":null,"unsupported":"Margins and order costs come from your store, not from Meta ads data, so I cannot see them."}`;

const dateOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
const timeOf = (t, dflt) => {
  const x = t && typeof t === "object" ? t : {};
  if (dateOk(x.since) && dateOk(x.until) && x.since <= x.until) return { since: x.since, until: x.until };
  return { last_n_days: Math.min(Math.max(Math.round(Number(x.last_n_days)) || dflt, 3), 90) };
};
const DAILY_OK = ["impressions", "frequency", "cpm", "spend", "roas", "purchases", "ctr"];
const HEAT_OK = ["purchases", "roas", "ctr", "cpm", "cost_per_purchase", "spend"];
/** The planner's optional modules, cleaned to a closed set with safe values (anything else is dropped). */
export function sanitizeModules(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, 3) : []) {
    const kind = m?.module;
    if (kind === "compare") out.push({ module: "compare", level: ["campaign", "adset", "ad"].includes(m.level) ? m.level : "campaign", focus: m.focus === "delivery" ? "delivery" : "results", time: timeOf(m.time, 14) });
    else if (kind === "daily") out.push({ module: "daily", metrics: [...new Set((Array.isArray(m.metrics) ? m.metrics : []).filter((k) => DAILY_OK.includes(k)))].slice(0, 4), time: timeOf(m.time, 30) });
    else if (kind === "changes") out.push({ module: "changes", time: timeOf(m.time, 30) });
    else if (kind === "creatives") out.push({ module: "creatives", time: timeOf(m.time, 14) });
    else if (kind === "heatmap") out.push({ module: "heatmap", kind: ["hour_weekday", "age_gender", "weekday_week"].includes(m.kind) ? m.kind : "hour_weekday", metric: HEAT_OK.includes(m.metric) ? m.metric : "purchases", time: timeOf(m.time, 28) });
  }
  return out;
}

/** -> { queries: [spec], modules, ask, unsupported, errors } (specs are validated and normalised) */
export async function planQueries({ question, today, tail = "", signal, bill }) {
  const messages = [{ role: "system", content: PROMPT(today) }, { role: "user", content: `${tail ? `Recent conversation (context only):\n${tail.slice(0, 900)}\n\n` : ""}Question: ${String(question).slice(0, 1200)}` }];
  const attempt = async (msgs) => {
    const json = await chat({ messages: msgs, model: CHAT_MODEL.id, maxTokens: 900, temperature: 0.1, signal, timeoutMs: 40000, fast: true });
    bill?.(json);
    return parseJson(textOf(json.choices?.[0]?.message)) || {};
  };
  let out = await attempt(messages);
  const check = (o) => {
    const good = []; const errors = [];
    for (const q of Array.isArray(o.queries) ? o.queries.slice(0, 4) : []) { const v = validateSpec(q, today); if (v.ok) good.push(v.spec); else errors.push(v.errors.join("; ")); }
    return { good, errors };
  };
  let { good, errors } = check(out);
  if (errors.length && !out.ask && !out.unsupported) {
    // one retry, with the exact reasons
    try {
      out = await attempt([...messages, { role: "assistant", content: JSON.stringify(out) }, { role: "user", content: `Some queries were rejected: ${errors.join(" | ")}. Return the corrected JSON object.` }]);
      ({ good, errors } = check(out));
    } catch (e) { if (e instanceof Cancelled) throw e; }
  }
  return { queries: good, modules: sanitizeModules(out.modules), ask: typeof out.ask === "string" && out.ask.trim() ? out.ask.trim().slice(0, 300) : null, unsupported: typeof out.unsupported === "string" && out.unsupported.trim() ? out.unsupported.trim().slice(0, 300) : null, errors };
}
