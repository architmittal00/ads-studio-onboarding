import { addVisual, hostOf, runTool } from "../tools";
import { GRID_METRICS, RANK_METRICS, metricById } from "../metrics";
import { specFor } from "../skillspec";
import { factsForAccount, factsForCount, factsForEntity, factsForTrend, factsForDecision, factsForLanding, factsForRanking, factsForSplit, factsForFormats } from "./facts";
import { DECISION_RULES, decideEntity, premiseCheck } from "./analyzers";
import { dataTable, fmt } from "../visuals";
import { fatigueMeters, scorecard, whatIfSlider } from "../widgets";
import { detectBreak } from "../visuals";
import { Cancelled } from "../llm";
import { describe } from "./describe";
import { planQueries } from "./plan";
import { weekdayOf, nameHas, CART_LEAK_Q, DEFAULT_SHIFT_PCT, EVENT_Q, entityColumns, coverageOf, fitEvidence, matchEntities, periodArgs, scenarioMove, takeCount } from "./guards";

// Step 2 of a turn: a CODED workflow per intent. The fixed list of data steps runs in code (in parallel where it can); the model never
// chooses tools here. Each workflow returns an evidence bundle for the writer, or { ask } when a required input is missing.
// A step that fails becomes a "gap" the writer must mention, not a reason to stop.

const MAX_ITEM_CHARS = 6500;
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000) + 1;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** The period a question is about, as tool arguments, plus a window wide enough to show both halves of a comparison. */
function period(slots, dflt) {
  if (slots.since && slots.until && slots.since <= slots.until) {
    const len = daysBetween(slots.since, slots.until);
    return { cmp: { since: slots.since, until: slots.until }, wideSince: addDays(slots.since, -len), wideUntil: slots.until, days: len };
  }
  const n = slots.last_n_days || dflt;
  return { cmp: { last_n_days: n }, wide: { last_n_days: Math.min(n * 2, 90) }, days: n };
}

/** A period nobody named is a default: record it (the next question "what period did you use?" reads it) and tell the writer to say so. */
/** The window for launches and edits: stated dates, or "this week" (Monday to today), or the last n days up to today. */
function eventWindow(question, s, today, n) {
  if (s.since) return { since: s.since, until: s.until && s.until >= s.since ? s.until : today };
  if (/\bthis week\b|\bweek (so far|to date)\b/i.test(question)) return { since: addDays(today, -(weekdayOf(today) - 1)), until: today };
  return { since: addDays(today, -(n - 1)), until: today };
}
function defaultPeriod(run, days, stated) {
  if (stated) return;
  run.defaults.push(`the last ${days} days (no period was named)`);
  run.notes.push(`No period was named, so the last ${days} days were used (a default). Say so in one short line and offer to change it.`);
}

/** Run one tool for the writer. `quiet` runs on a throw-away visual list so supporting data never adds a chart to the answer. */
const TOOL_LIMIT_MS = 35000;
async function call(run, label, name, args, { quiet = false } = {}) {
  const t0 = Date.now();
  const id = `a${++run.seq}`;
  const actionText = describe(name, args);
  run.act?.({ id, label: actionText, state: "running" });
  const ctx = quiet ? { ...run.ctx, visuals: [], listed: [] } : run.ctx;
  let data = null; let error;
  // One slow source must not hold the whole answer: a tool that takes longer than TOOL_LIMIT_MS is left out and the answer says so (live: a "why" question ran past 110 s).
  let timer;
  try { data = await Promise.race([runTool(name, args, ctx), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`took longer than ${TOOL_LIMIT_MS / 1000} s and was left out`)), TOOL_LIMIT_MS); })]); } catch (e) { error = String(e?.message || e).slice(0, 220); } finally { clearTimeout(timer); }
  run.trace.push({ tool: name, args, ms: Date.now() - t0, error });
  if (!error && data) (run.results ||= []).push({ name, args, data });
  run.act?.({ id, label: actionText, state: error ? "error" : "done", ms: Date.now() - t0 });
  if (ctx.softGaps?.length) { for (const g of ctx.softGaps.splice(0)) if (!run.gaps.includes(g)) run.gaps.push(g); }
  if (error) { run.gaps.push(`${label}: ${error}`); return null; }
  const { visuals, visual_ids: visualIds, ...rest } = data || {};
  if (name === "get_landing_pages" && Array.isArray(rest.pages) && rest.pages.length) run.ctx.found = rest.pages.slice(0, 4).map((g) => `${g.url} (spend ${g.spend}, ROAS ${g.roas})`);
  // Everything this step found counts as "seen" (names the writer may quote); what goes to the writer is shortened by dropping the middle of
  // long lists, never by cutting the text off, and the ledger records what the step covered so claims can be checked against it.
  run.ctx.seen += JSON.stringify(rest);
  const fit = fitEvidence(rest, MAX_ITEM_CHARS);
  (run.ledger ||= []).push({ ...coverageOf(label, name, args, rest), compacted: fit.compacted.length > 0 });
  run.items.push({ label, tool: name, data: fit.text, charts: quiet ? [] : visuals || [] });
  return rest;
}

/** A step that happens in code (a calculation, a ranking): shown too, so the log is the whole truth. */
const local = (run, label) => run.act?.({ id: `l${++run.seq}`, label, state: "done", ms: 0 });

const top = (list, n) => [...list].slice(0, n);

// ── site audit ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function siteAudit(run, { emit }) {
  let url = run.slots.url;
  let how = url ? "given by the person" : "";
  if (!url) {
    const site = run.facts.find((f) => f.key === "website");
    if (site) { url = site.value; how = "saved in the account context"; }
  }
  if (!url) {
    const lp = await call(run, "Pages the ads send traffic to", "get_landing_pages", { last_n_days: 30, top_n: 12 });
    const pages = lp?.pages || [];
    const byHost = new Map();
    for (const p of pages) { const h = hostOf(p.url); if (h) byHost.set(h, (byHost.get(h) || 0) + num(p.spend)); }
    const total = [...byHost.values()].reduce((a, b) => a + b, 0);
    const ranked = [...byHost.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length && ranked[0][1] / total >= 0.6) {
      url = pages.find((p) => hostOf(p.url) === ranked[0][0]).url;
      how = `found from the pages your ads send traffic to (${Math.round((ranked[0][1] / total) * 100)}% of spend)`;
    } else if (ranked.length) {
      const first = pages.find((p) => hostOf(p.url) === ranked[0][0]).url;
      return { ask: { slot: "url", suggestion: first, question: `Your ads send traffic to more than one site (${ranked.slice(0, 3).map(([h, s]) => `${h}, ${Math.round((s / total) * 100)}% of spend`).join("; ")}). Which one should I audit? Reply with the address, or "yes" to use ${hostOf(first)}.` } };
    } else {
      return { ask: { slot: "url", question: "Which website should I audit? I could not find it from your ads (they may use catalog or boosted posts). Paste the address, for example https://yourstore.com, and I will review it and remember it for your team." } };
    }
  }
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const host = hostOf(url);
  if (host) (run.ctx.allowedHosts ||= new Set()).add(host);
  run.notes.push(`Website under review: ${url} (${how}).`);
  emit(0);
  const [shots, text, pages, funnel] = await Promise.all([
    call(run, "Screenshots and visual review of the page", "review_page_visually", { url }).then((r) => { emit(1); emit(2); return r; }),
    call(run, "What the page says (text)", "read_landing_page", { url }, { quiet: true }),
    call(run, "Pages the ads send traffic to", "get_landing_pages", { last_n_days: 30, top_n: 8 }, { quiet: true }),
    call(run, "How this traffic behaves by device (supporting context only)", "get_funnel", { last_n_days: 14, compare: false, split_by: "device" }, { quiet: true }),
  ]);
  emit(3);
  if (!shots) run.gaps.push("The page could not be screenshotted, so this review rests on the page text only.");
  if (shots && shots.review_unavailable) run.gaps.push(`The visual review model was unavailable (${shots.review_unavailable}); only the screenshots and the page text are available.`);
  void text; void pages; void funnel;
  run.brief = "site_audit";
}

/** What the change log covered, for the writer: so "nothing changed on that date" is only said when the window really included it. */
function noteChanges(run, ch) {
  const c = ch?.coverage;
  if (!c) return;
  run.computed.change_log_coverage = { window: `${c.since} to ${c.until}`, edits_by_people: c.edits_by_people, edits_by_kind: c.edits_by_kind, edits_per_day: c.edits_per_day, automatic_meta_events_not_listed: c.automatic_meta_events_not_listed, list_was_cut: c.cut };
  if (c.cut) run.gaps.push(`The change log had ${c.edits_by_people} edits in this window and only the latest ${c.listed} are listed in the table (budget, bid, targeting and campaign edits first, then the ones nearest the date asked about); the edit_groups cover the same ranking, grouped by day, person and kind.`);
  run.notes.push(`Change log: covers ${c.since} to ${c.until}. ${c.edits_by_people} edits by people (per day: ${JSON.stringify(c.edits_per_day)}) and ${c.automatic_meta_events_not_listed} automatic Meta events (ads delivered, review results) that are not edits and are not listed. Say a change did NOT happen only if its date lies inside this window and no edit appears for it.`);
}

// ── why did a metric change ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function whyChanged(run, { emit }) {
  const p = period(run.slots, 7);
  const stated = [...run.events, ...run.facts.filter((f) => f.key === "site_change" && f.eventDate).map((f) => ({ date: f.eventDate, text: f.value }))].map((e) => ({ date: e.date, label: e.text.slice(0, 40) }));
  const wide = p.wide || { since: p.wideSince, until: p.wideUntil };
  // The change history first: edits made in the account are drawn on the trend next to the dates the person gave.
  const yest = addDays(run.ctx.today, -1);
  const win = p.cmp.since ? { since: p.wideSince, until: p.wideUntil } : { since: addDays(yest, -(Math.min(p.days * 2, 60) - 1)), until: yest };
  const changes = await call(run, "Changes made in the account", "get_changes", { ...win, limit: 60, ...(p.cmp.since ? { focus_date: p.cmp.since } : stated[0]?.date ? { focus_date: stated[0].date } : {}) });
  noteChanges(run, changes);
  const byDay = new Map();
  for (const g of changes?.edit_groups || []) { if (/^\d{4}-\d{2}-\d{2}$/.test(g.date) && !byDay.has(g.date)) byDay.set(g.date, `${g.what || "Change"}${g.count > 1 ? ` x${g.count}` : g.examples?.[0]?.on ? `: ${String(g.examples[0].on).slice(0, 26)}` : ""}`); }
  const perDay = changes?.coverage?.edits_per_day || {};
  const editMarks = [...byDay.entries()].sort((x, y) => (perDay[y[0]] || 0) - (perDay[x[0]] || 0) || x[0].localeCompare(y[0])).slice(0, 4).map(([date, label]) => ({ date, label })).sort((x, y) => x.date.localeCompare(y.date));
  const marks = [...stated, ...editMarks].slice(0, 8);
  const [cmp] = await Promise.all([
    call(run, "Compare the two periods (account, by campaign)", "compare_periods", { level: "campaign", ...p.cmp, top_n: 10 }),
    call(run, "Day-by-day trend", "get_performance", { level: "account", daily: true, ...wide, mark_dates: marks }),
  ]);
  emit(0); emit(1);
  const drivers = cmp?.roas_change_drivers_pp;
  let driver = null;
  if (drivers && typeof drivers === "object") {
    driver = Object.entries(drivers).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]?.[0] || null;
    run.computed.top_driver = driver ? { driver, points: drivers[driver], all: drivers, total_roas_change_pct: cmp.roas_change_total_pct } : null;
  }
  // Drill where the biggest driver lives (decided in code from the numbers, never by a model).
  const DRIVER_NAME = { aov: "order value", conv: "click-to-purchase rate", ctr: "click-through", reach: "cost of reach (CPM)" };
  local(run, driver ? `The biggest driver is ${DRIVER_NAME[driver]}: looking where it comes from` : "No single driver stands out: looking at ad sets");
  const drill = [];
  if (driver === "reach" || driver === "ctr") {
    drill.push(call(run, "By placement", "compare_periods", { level: "campaign", breakdown: "platform_placement", ...p.cmp, top_n: 8 }));
    drill.push(call(run, "By ad", "compare_periods", { level: "ad", ...p.cmp, top_n: 8 }));
  } else if (driver === "conv") {
    drill.push(call(run, "Funnel, now vs before, by device", "get_funnel", { compare: true, split_by: "device", ...(p.cmp.since ? p.cmp : { last_n_days: p.days }) }));
    drill.push(call(run, "Funnel by campaign", "get_funnel", { compare: false, split_by: "campaign", ...(p.cmp.since ? p.cmp : { last_n_days: p.days }) }));
  } else {
    drill.push(call(run, "By ad set", "compare_periods", { level: "adset", ...p.cmp, top_n: 8 }));
  }
  await Promise.all(drill);
  emit(2); emit(3);
  if (stated.length) run.notes.push(`Changes the person told us about: ${stated.map((m) => `${m.date} ${m.label}`).join("; ")}.`);
}

// ── a follow-up about what the last answer showed ("which campaigns are these five ad sets in?") ──────────
async function entityFollowup(run, { emit }) {
  const refs = run.slots.refs;
  const level = refs.level;
  const items = takeCount(run.question, refs.items);
  const ids = items.map((x) => x.id).filter(Boolean);
  const names = items.filter((x) => !x.id).map((x) => x.name);
  const noun = { adset: "ad sets", ad: "ads", campaign: "campaigns" }[level] || "items";
  const n = run.slots.last_n_days || 14;
  const [list, perf] = await Promise.all([
    call(run, `Those ${noun}: campaign, status, budget and launch date`, "list_entities", { level, ...(ids.length ? { ids } : {}), ...(names.length ? { names } : {}) }),
    ids.length ? call(run, `How those ${noun} performed`, "get_performance", { level, ids, last_n_days: n, sort_by: "spend", top_n: 25 }, { quiet: true }) : Promise.resolve(null),
  ]);
  emit(0); emit(1);
  local(run, `Matching the ${items.length} ${noun} to the ones I showed`);
  const matched = matchEntities(items, list?.items || []);
  const perfById = new Map((perf?.rows || []).map((r) => [String(r.id), r]));
  const these = matched.map(({ n: i, ref, found }) => { const p = (ref.id && perfById.get(String(ref.id))) || null; return { n: i, name: ref.name, ...(ref.id ? { id: ref.id } : {}), found: !!found, campaign: found?.campaign || found?.ad_set || null, parent_campaign: found?.campaign || null, parent_ad_set: found?.ad_set || null, status: found?.status || null, budget: found?.budget || null, launched: found?.created || null, ...(p ? { spend: p.spend, roas: p.roas, purchases: p.purchases, cost_per_purchase: p.cost_per_purchase, ctr: p.ctr, cpm: p.cpm } : {}) }; });
  const parents = new Map();
  for (const t of these) if (t.campaign) { const g = parents.get(t.campaign) || { campaign: t.campaign, count: 0, names: [] }; g.count += 1; g.names.push(t.name); parents.set(t.campaign, g); }
  run.computed.these = these;
  run.computed.parent_groups = [...parents.values()];
  run.computed.entity_level = level;
  const missing = these.filter((t) => !t.found).length;
  if (missing) run.gaps.push(`${missing} of the ${these.length} ${noun} could not be found in the account any more (deleted or renamed).`);
  const parentNoun = level === "ad" ? "Ad set" : "Campaign";
  const wanted = entityColumns(run.question);
  const COL = { campaign: { key: "campaign", label: parentNoun }, status: { key: "status", label: "Status" }, launched: { key: "launched", label: "Launched" }, spend: { key: "spend", label: "Spend" }, roas: { key: "roas", label: "ROAS" } };
  // A table only for facts the question asks for (the written answer already covers "which are CBO / ABO"); never a fixed seven-column table.
  if (wanted.length) addVisual(run.ctx, dataTable(`The ${these.length} ${noun} you asked about`, [{ key: "n", label: "#" }, { key: "name", label: "Name" }, ...wanted.map((k) => COL[k])], these.map((t) => ({ n: String(t.n), name: t.name, campaign: t.campaign || "not found", status: String(t.status || "").toLowerCase().replace(/_/g, " "), launched: t.launched || "", spend: t.spend != null ? fmt("money", t.spend, run.ctx.currency) : "", roas: t.roas != null ? fmt("x", t.roas) : "" })), `The same ${noun} as in the previous answer, in the same order${ids.length ? ", matched by id" : ""}.${wanted.includes("spend") ? ` Performance: last ${n} days.` : ""}`), `Table of the ${noun} the person is asking about`);
  run.notes.push(`The question is about EXACTLY these ${these.length} ${noun} from the previous answer (see computed these and parent_groups). Answer about them only, in their order: no other ${level === "campaign" ? "campaigns" : "campaigns or ad sets"} may appear. Two entries can share a name: they are different ${noun}, tell them apart by ${parentNoun.toLowerCase()} and never merge them.`);
  emit(2);
}

// ── a decision about ONE named item (skill: decide pause / keep / scale) ─────────────────────────────────────────────────────────
async function entityDecision(run, { emit }) {
  const e = run.slots.entity;
  const n = run.slots.last_n_days || 14;
  defaultPeriod(run, n, !run.slots.period_defaulted);
  const yest = addDays(run.ctx.today, -1);
  const now = { since: addDays(yest, -(n - 1)), until: yest };
  const before = { since: addDays(now.since, -n), until: addDays(now.since, -1) };
  const one = { level: e.level, ids: [e.id], top_n: 1 };
  const [c, p, acct, d] = await Promise.all([
    call(run, `${e.name}: the last ${n} days`, "get_performance", { ...one, ...now }, { quiet: true }),
    call(run, `${e.name}: the ${n} days before`, "get_performance", { ...one, ...before }, { quiet: true }),
    call(run, "The whole account, for comparison", "get_performance", { level: "account", ...now }, { quiet: true }),
    call(run, `${e.name}: day by day`, "get_performance", { ...one, since: before.since, until: now.until, daily: true, daily_metrics: ["frequency", "ctr", "cpm", "roas"], mark_break: false }),
  ]);
  emit(0); emit(1); emit(2);
  local(run, "Applying the pause / keep / scale rules to this one item");
  const curRow = c?.rows?.[0] || null; const prevRow = p?.rows?.[0] || null; const account = acct?.totals || null;
  const daily = (d?.daily || []).filter((x) => x.date >= now.since);
  const pick = (r) => (r ? { spend: r.spend, impressions: r.impressions, reach: r.reach, frequency: r.frequency, ctr: r.ctr, cpm: r.cpm, purchases: r.purchases, roas: r.roas, cost_per_purchase: r.cost_per_purchase } : null);
  const decision = curRow ? decideEntity(curRow, prevRow, account) : { verdict: "not_enough_data", reasons: ["it had no delivery in the period"], volume_ok: false };
  run.computed.entity = { level: e.level, id: e.id, name: e.name, status: e.status, ...(e.campaign ? { campaign: e.campaign } : {}), ...(e.adset ? { ad_set: e.adset } : {}) };
  run.computed.decision = { ...decision, claims_checked: premiseCheck(run.slots.claims || [], curRow, prevRow, daily), period_now: now, period_before: before, now: pick(curRow), before: pick(prevRow), account: account ? { roas: account.roas, cost_per_purchase: account.cost_per_purchase, frequency: account.frequency, ctr: account.ctr } : null, rules: { min_purchases: DECISION_RULES.minPurchases, scale_step_pct: DECISION_RULES.scaleStepPct, review_after_hours: DECISION_RULES.reviewAfterHours } };
  run.facts = factsForDecision(run.computed.decision, run.ctx.currency);
  if (!curRow) run.gaps.push(`${e.name} had no delivery in the last ${n} days.`);
  run.notes.push(`The question is about ONE item: ${e.name} (${{ campaign: "campaign", adset: "ad set", ad: "ad" }[e.level]}). Answer the decision about it first, then whether each claim the person made holds (computed.decision.claims_checked, with numbers). Do not discuss other campaigns, ad sets or ads, and do not use account-level numbers as if they were this item's.`);
  emit(3);
}

// ── a ranking INSIDE one campaign or ad set (skill: rank within a scope, by any metric incl. derived ratios) ────────────────────────
async function rankedScope(run, { emit }) {
  const { scope, rank } = run.slots;
  const n = run.slots.last_n_days || 14;
  defaultPeriod(run, n, !run.slots.period_defaulted);
  const args = { level: rank.level, metric: rank.metric, order: rank.order, top_n: rank.top_n || 8, last_n_days: n, ...(scope.level === "campaign" ? { campaign_id: scope.id } : { adset_id: scope.id }) };
  const r = await call(run, `${{ ad: "Ads", adset: "Ad sets", campaign: "Campaigns" }[rank.level]} inside ${scope.name}, ranked by ${rank.metric.replace(/_/g, " ")}`, "rank_entities", args);
  emit(0); emit(1);
  local(run, "Reading the ranking against the whole scope");
  run.computed.scope = { level: scope.level, id: scope.id, name: scope.name };
  if (r) run.facts = factsForRanking(r, run.ctx.currency);
  if (r && r.listed_items_cover_pct_of_scope_spend !== null && r.listed_items_cover_pct_of_scope_spend !== undefined && r.listed_items_cover_pct_of_scope_spend < 90) run.gaps.push(`The ${rank.level}s Meta lists for this scope cover only ${r.listed_items_cover_pct_of_scope_spend}% of its spend (the rest belongs to items Meta no longer reports at this level), so this ranking describes that part only.`);
  if (r) run.computed.ranking = { level: rank.level, metric: rank.metric, order: rank.order, baseline_for_whole_scope: r.baseline, volume_rule: r.floor, items_in_scope: r.rows_in_scope, items_left_out_for_low_volume: r.left_out_small, period: r.period };
  run.notes.push(`The question is about the ${{ ad: "ads", adset: "ad sets", campaign: "campaigns" }[rank.level]} INSIDE ${scope.name} (a ${scope.level === "adset" ? "ad set" : scope.level}), ranked by ${rank.metric.replace(/_/g, " ")} (${rank.order === "asc" ? "lowest first" : "highest first"}). The ranked list and its numbers are in the data (ranked, with the whole-scope baseline). Do NOT write a table: the table and chart are drawn from the data. Name the first few items with their value against the baseline, say which rule left small items out, and never describe anything outside this scope.`);
  emit(2);
}

// ── the account's own number(s) for a period (skill: account metrics) ─────────────────────────────────────────────────────────
async function accountMetrics(run, { emit }) {
  const s = run.slots;
  const args = { metrics: [...new Set([...(s.metrics || []), ...(s.context || [])])].slice(0, 4), ...(s.since ? { since: s.since, until: s.until } : { last_n_days: s.last_n_days || 7 }) };
  defaultPeriod(run, s.last_n_days || 7, !!(s.since || s.last_n_days));
  const r = await call(run, "The account's numbers for the period", "get_account_metrics", args);
  emit(0); emit(1);
  if (r) {
    run.computed.account = { period: r.period, previous_period: r.previous_period, metrics: r.metrics };
    run.facts = factsForAccount(r, run.ctx.currency);
  }
  run.notes.push("The question asks for the ACCOUNT's own number(s). Answer with each asked metric's value for the period and how it moved against the period before; do not list or rank campaigns, ad sets or ads.");
  emit(2);
}


// ── revenue split by audience type, and by creative format (their own tools: never a ranking of campaigns) ────────────────────────
async function audienceSplit(run, { emit }) {
  const n = run.slots.last_n_days || 7;
  defaultPeriod(run, n, !!run.slots.last_n_days);
  const r = await call(run, "Splitting retargeting and prospecting", "get_audience_split", { last_n_days: n });
  emit(0); emit(1);
  if (r) {
    run.computed.audience_split = r;
    run.facts = factsForSplit(r, run.ctx.currency);
    if (r.coverage?.ad_sets_read_is_capped_at) run.gaps.push(`Only the ${r.coverage.ad_sets_read_is_capped_at} biggest-spending ad sets were read, so the split is of those.`);
    if ((r.coverage?.classified_by?.no_signal_counted_as_prospecting || 0) > 0) run.notes.push(`${r.coverage.classified_by.no_signal_counted_as_prospecting} ad sets have no audience signal (broad / Advantage+) and are counted as prospecting; Meta may still show them to existing customers, so say the retargeting share is a floor.`);
  }
  run.notes.push("The question is how revenue splits between RETARGETING and PROSPECTING. Answer with both shares of revenue (and of spend), each side's ROAS and cost per purchase, the top ad sets on each side, and how the ad sets were classified. If the person asked to LIST the retargeting (or prospecting) campaigns or ad sets, list every campaign and ad set of that side the facts give, each with its spend, revenue and ROAS, and say which campaign each ad set sits in; the same classification as the split, never a name search. Do not rank campaigns. Do not recommend more retargeting budget on ROAS alone: retargeting is capped by audience size; check frequency and audience size, and say prospecting feeds it.");
  emit(2);
}
async function formatBreakdown(run, { emit }) {
  const n = run.slots.last_n_days || 14;
  defaultPeriod(run, n, !!run.slots.last_n_days);
  const r = await call(run, "Comparing creative formats", "get_format_breakdown", { last_n_days: n });
  emit(0); emit(1);
  if (r) {
    run.computed.formats = r;
    run.facts = factsForFormats(r, run.ctx.currency);
    if (r.coverage?.ads_read_is_capped_at) run.gaps.push(`Only the ${r.coverage.ads_read_is_capped_at} biggest-spending ads were read, so the comparison is of those.`);
  }
  run.notes.push("The question is which creative FORMAT works best. Compare the formats on ROAS and cost per purchase together with their share of spend; call a winner only when its volume is not thin, and say which formats are too thin to judge. Do not rank single ads.");
  emit(2);
}

// ── the pages the ads send traffic to (skill: landing pages) ───────────────────────────────────────────────────────────────────
async function landingPages(run, { emit }) {
  const s = run.slots;
  defaultPeriod(run, s.last_n_days || 30, !!(s.since || s.last_n_days));
  const r = await call(run, "The pages your ads send traffic to", "get_landing_pages", { top_n: 10, order_by: s.orderBy || "spend", ...periodArgsDays(s, 30) });
  emit(0); emit(1);
  if (r) {
    run.computed.landing = { period: r.period, ranked_by: r.order_by, pages: (r.pages || []).slice(0, 10).map((g) => ({ url: g.url, label: g.label, ads: g.ads, spend: g.spend, share_of_traced_spend_pct: g.share_of_traced_spend_pct, purchases: g.purchases, roas: g.roas })), coverage: r.coverage };
    run.facts = factsForLanding(r, run.ctx.currency);
    if (r.coverage?.ads_read_is_capped_at) run.gaps.push(`Only the ${r.coverage.ads_read_is_capped_at} biggest-spending ads were read, so "most ads" is among those, not among every ad in the account.`);
    if (r.coverage && r.coverage.spend_traced_to_a_page_pct !== null && r.coverage.spend_traced_to_a_page_pct < 90) run.gaps.push(`Only ${r.coverage.spend_traced_to_a_page_pct}% of the ads' spend could be traced to a page (catalog ads and some posts have no single landing page), so this describes that part.`);
  }
  run.notes.push("The question is about the PAGES (web addresses) the ads send people to, not the placements (Instagram Reels, Feed...) they appear in. Do not discuss placements. If the pages found are few, say how many ads each takes. Reconcile the counts in one line: ads on the pages shown + ads on other pages not shown + catalog ads + ads whose page could not be found = ads read (use the facts), so the person can see why the shown counts do not add up to every ad.");
  emit(2);
}
// the landing-page tool reads a window in days (it has no date arguments): dates carried or written become the number of days they span, ending yesterday
function periodArgsDays(s, dflt) { return { last_n_days: s.last_n_days || dflt }; }

// ── a COUNT of campaigns / ad sets / ads (skill: count items) ─────────────────────────────────────────────────────────────────
async function countItems(run, { emit }) {
  const s = run.slots;
  const args = { level: s.level, mode: s.mode, ...(s.mode === "delivered" ? (s.since && s.until ? { since: s.since, until: s.until } : { last_n_days: s.last_n_days || 1 }) : {}) };
  if (s.mode === "delivered") defaultPeriod(run, s.last_n_days || 1, !!(s.since || s.last_n_days));
  const r = await call(run, s.mode === "delivered" ? "Counting the items that delivered" : "Counting the items by status", "count_items", args);
  emit(0); emit(1);
  if (r) {
    run.computed.count = r;
    run.facts = factsForCount({ ...r, spend: r.spend });
    run.notes.push(r.mode === "delivered" ? "A COUNT, not a ranking: say how many had delivery in the period (an item counts when it had spend or impressions), nothing about the top items. If the person did not name a period, say which one was used." : "A COUNT, not a ranking: say how many are active right now and, in one line, how many exist in total by status.");
  }
  emit(2);
}

// ── a question about the previous answer (skill: explain previous) ──────────────────────────────────────────────────────────────
async function explainPrevious(run, { emit }) {
  const pv = run.slots.provenance;
  emit(0);
  if (!pv) { run.gaps.push("There is no record of how the previous answer was built."); emit(1); return; }
  run.items.push({ label: "The record of the previous answer", data: null });
  run.computed.previous_answer = { question_it_answered: pv.question, kind_of_answer: pv.intent, period_covered: pv.periods, defaults: pv.defaults, data_steps: pv.tools, limits: pv.limits, scope: pv.scope };
  const lead = [...(pv.periods?.length ? [{ label: "the period the previous answer covered", text: pv.periods.join(" and ") }] : []), ...(pv.defaults || []).map((t) => ({ label: "a default that was used because no period was named", text: t })), ...(pv.limits || []).map((t) => ({ label: "a limit of the previous answer", text: t }))];
  run.facts = [...lead, ...(pv.facts || [])].map((f, i) => ({ id: `F${i + 1}`, label: f.label, text: f.text }));
  run.notes.push(`The person asks about HOW the previous answer was built: ${run.question}. Answer that, from computed.previous_answer and the facts. No new data.`);
  emit(1);
}

// ── the numbers of ONE item (skill: entity metrics) and two items against each other (entity compare) ───────────────────────────
const ENTITY_DEFAULT_METRICS = ["roas", "spend", "purchases", "cost_per_purchase"];
async function entityMetrics(run, { emit }) {
  const s = run.slots; const e = s.entity;
  defaultPeriod(run, s.last_n_days || 7, !!(s.since || s.last_n_days));
  const metrics = (s.metrics && s.metrics.length ? s.metrics : ENTITY_DEFAULT_METRICS).slice(0, 6);
  const r = await call(run, `${e.name}: the numbers`, "get_entity_metrics", { level: e.level, id: e.id, name: e.name, metrics, ...periodArgs(s, 7) });
  emit(0); emit(1);
  run.computed.entity = { level: e.level, id: e.id, name: e.name };
  if (r) { run.computed.entity_numbers = { period: r.period, previous_period: r.previous_period, metrics: r.metrics }; run.facts = factsForEntity(r, e.name, run.ctx.currency); }
  if (e.status) run.notes.push(`In Meta this ${{ campaign: "campaign", adset: "ad set", ad: "ad" }[e.level]} is ${e.status} right now. If it shows no spend in the period, say so plainly together with that status: an ACTIVE item with no spend is a delivery problem to check (budget, schedule, audience, review status), never assume it is paused.`);
  run.notes.push(`The question is about ONE ${{ campaign: "campaign", adset: "ad set", ad: "ad" }[e.level]}: ${e.name}. Say its asked numbers for the period and how they moved against the period before${s.compareAccount ? ", and say how they compare with the whole account (use the account figures in the facts)" : ""}. Never use account numbers as this item's.`);
  emit(2);
}
async function entityCompare(run, { emit }) {
  const s = run.slots; const [x, y] = s.entities;
  defaultPeriod(run, s.last_n_days || 7, !!s.last_n_days);
  const metrics = (s.metrics && s.metrics.length ? s.metrics : ["roas", "cost_per_purchase", "spend"]).slice(0, 4);
  const [rx, ry] = await Promise.all([x, y].map((e) => call(run, `${e.name}: the numbers`, "get_entity_metrics", { level: e.level, id: e.id, name: e.name, metrics, ...periodArgs(s, 7) }, { quiet: true })));
  emit(0); emit(1);
  run.computed.compare = { items: [{ name: x.name, level: x.level }, { name: y.name, level: y.level }], metrics };
  run.facts = [...factsForEntity(rx, x.name, run.ctx.currency), ...factsForEntity(ry, y.name, run.ctx.currency)].map((f, i) => ({ ...f, id: `F${i + 1}` }));
  run.items.push({ label: "The two items' numbers", data: null });
  run.notes.push(`The question compares TWO items: ${x.name} and ${y.name}. Say which is better on each asked metric, with both figures (use the facts), in the fewest words.`);
  emit(2);
}

// ── how ONE metric moved over a period (skill: metric trend) ──────────────────────────────────────────────────────────────────────
async function metricTrend(run, { emit }) {
  const s = run.slots; const e = s.entity || null;
  defaultPeriod(run, s.last_n_days || 30, !!(s.since || s.last_n_days));
  const r = await call(run, `${s.metric.replace(/_/g, " ")} over time${e ? ` for ${e.name}` : ""}`, "get_metric_trend", { metric: s.metric, ...(e ? { level: e.level, id: e.id, name: e.name } : { level: "account" }), ...(s.bucket ? { bucket: s.bucket } : {}), ...periodArgs(s, 30) });
  emit(0); emit(1);
  if (e) run.computed.entity = { level: e.level, id: e.id, name: e.name };
  if (r) { run.computed.trend = { metric: r.metric, bucket: r.bucket, first: r.first, last: r.last, change_pct: r.change_pct, best: r.best, worst: r.worst, period: r.period }; run.facts = factsForTrend(r, e?.name || null, run.ctx.currency); }
  run.notes.push(`The question is how ${s.metric.replace(/_/g, " ")} MOVED${e ? ` for ${e.name}` : " for the whole account"}. Say where it started, where it ended, the change, and the best and weakest point (use the facts).`);
  emit(2);
}

// ── what was said earlier in the conversation (skill: recall) ──────────────────────────────────────────────────────────────────────
async function recall(run, { emit }) {
  const { frame, memory } = run.slots;
  emit(0);
  const rec = memory?.recall || [];
  let picked = [];
  if (frame.kind === "first") picked = rec.slice(0, 1);
  else if (frame.kind === "all") picked = rec.slice(-6);
  else if (frame.kind === "metric") { const label = (metricById(frame.metric)?.label || frame.metric).toLowerCase(); picked = [...rec].reverse().filter((r) => r.facts.some((f) => f.label.toLowerCase().includes(label))).slice(0, 1); }
  else if (frame.kind === "about") picked = [...rec].reverse().filter((r) => nameHas(`${r.names.join(" ")} ${r.question}`, frame.about)).slice(0, 2).reverse();
  const facts = [];
  for (const r of picked) {
    facts.push({ label: `you asked (question ${r.turn})`, text: r.question });
    if (frame.kind === "metric") { const label = (metricById(frame.metric)?.label || frame.metric).toLowerCase(); for (const f of r.facts.filter((x) => x.label.toLowerCase().includes(label)).slice(0, 3)) facts.push({ label: f.label, text: f.text }); }
    else { facts.push({ label: `the answer to question ${r.turn}`, text: r.text }); for (const f of r.facts.slice(0, 3)) facts.push({ label: f.label, text: f.text }); }
  }
  run.facts = facts.map((f, i) => ({ id: `F${i + 1}`, label: f.label, text: f.text }));
  run.items.push({ label: "The conversation so far", data: null });
  if (!picked.length) run.gaps.push("Nothing earlier in this conversation matches that.");
  run.notes.push("The person asks what was said or asked EARLIER in this conversation. Answer from the facts only (the earlier questions, answers and figures); say plainly if nothing matches. No new data.");
  emit(1);
}

// ── when / by whom was something launched or changed ────────────────────────────────────────
async function lifecycle(run, { emit }) {
  const s = run.slots;
  const today = run.ctx.today;
  const thisWeek = /\bthis week\b|\bweek (so far|to date)\b/i.test(run.question);
  defaultPeriod(run, 30, !!(s.last_n_days || s.since));
  const n = s.last_n_days || 30;
  // edits and launches run up to TODAY: "this week" is Monday to today
  const win = eventWindow(run.question, s, today, n);
  const level = s.level || "adset";
  const named = s.name_contains ? { name_contains: s.name_contains } : {};
  // The edit log is the slow part (thousands of edits): it is read only when the question is about edits or who did something, never for "which ad sets were created since 10 Nov"
  const wantsEdits = /\b(chang\w*|edit\w*|who|updated?|modif\w*|budget|bid|targeting|by whom)\b/i.test(run.question);
  const [ents, changes] = await Promise.all([
    call(run, `${level === "adset" ? "Ad sets" : level === "ad" ? "Ads" : "Campaigns"} created in the window`, "list_entities", { level, created_since: win.since, created_until: win.until, ...named }),
    wantsEdits ? call(run, "Edits made in the account", "get_changes", { since: win.since, until: win.until, limit: 60, ...named }) : Promise.resolve(null),
  ]);
  emit(0); emit(1);
  noteChanges(run, changes);
  local(run, "Lining the launches up with who made them");
  run.notes.push(`The window is ${win.since} to ${win.until}${thisWeek ? " (this week = Monday to today)" : ""}. Use exactly this window in the answer; never describe another week or cite edits outside it.`);
  if (ents?.by_status) run.notes.push(`Status of ALL ${ents.total_matching} items in the window (exact counts, use these for totals, never count the rows shown): ${Object.entries(ents.by_status).map(([k, v]) => `${v} ${k}`).join(", ")}.`);
  if (ents) run.computed.launched = { level, window: `${win.since} to ${win.until}`, count: ents.total_matching, newest: ents.items?.[0] ? { name: ents.items[0].name, date: ents.items[0].created } : null };
  run.notes.push("Launch date = the day the entity was created in the account (a copy of an existing ad set gets the date of the copy). A date inside a name (for example '3 Nov') is a label, not a launch date. Match launches to the edit groups by name and day to say who made them; when a launch has no matching edit, give the date without a name. Newest first.");
  emit(2);
}

/** If the question needs a source the workflow did not read, fetch it: the writer cannot call tools, so a missing source would become "I cannot". */
export async function fillGaps(run) {
  const have = (t) => (run.ledger || []).some((l) => l.tool === t);
  if (EVENT_Q.test(run.question) && !have("get_changes") && !have("list_entities")) {
    const today = run.ctx.today;
    const s = run.slots || {};
    const n = Math.min(s.last_n_days || 30, 60);
    const win = eventWindow(run.question, s, today, n);
    const r = await call(run, "Edits made in the account", "get_changes", { ...win, limit: 60 });
    noteChanges(run, r);
    if (r) run.notes.push("The question is about when or by whom something happened, so the account's edit history was read as well: use it for dates and names.");
  }
}

// ── did delivery or frequency change ─────────────────────────────────────────────────────
async function deliveryCheck(run, { emit }) {
  const s = run.slots;
  const yest = addDays(run.ctx.today, -1);
  let since = s.since; let until = s.until && s.since && s.until >= s.since ? s.until : yest;
  if (since && since > yest) since = null;
  if (since && daysBetween(since, until) < 3) { run.notes.push(`Only ${daysBetween(since, until)} day(s) have passed since ${since}, so the comparison uses the 7 days ending ${until}.`); since = addDays(until, -6); }
  const n = s.last_n_days || 14;
  const cmp = since ? { since, until } : { last_n_days: n };
  const len = since ? daysBetween(since, until) : n;
  const wide = { since: addDays(since || addDays(yest, -(n - 1)), -Math.min(Math.max(len, 7), 28)), until };
  const wideEnd = since ? until : yest;
  const marks = since && s.since ? [{ date: s.since, label: "The date you named" }] : [];
  const [campaigns, , daily, changes] = await Promise.all([
    call(run, "Delivery by campaign, now vs before", "compare_periods", { level: "campaign", ...cmp, top_n: 10, focus: "delivery" }),
    call(run, "Delivery by ad set, now vs before", "compare_periods", { level: "adset", ...cmp, top_n: 8, focus: "delivery" }, { quiet: true }),
    call(run, "Impressions and frequency day by day", "get_performance", { level: "account", daily: true, ...wide, until: wideEnd, daily_metrics: ["impressions", "frequency", "cpm", "spend"], mark_dates: marks, ...(since && s.since ? { mark_break: false } : {}) }),
    call(run, "Edits made in the account", "get_changes", { since: wide.since, until: wideEnd, limit: 60, ...(s.since ? { focus_date: s.since } : {}) }),
  ]);
  emit(0); emit(1); emit(2);
  noteChanges(run, changes);
  local(run, "Finding the day delivery and frequency shifted");
  const series = daily?.daily || [];
  const mean = (xs) => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : null);
  if (since && series.length) {
    // The question names a date: compare the daily level before it with the daily level from it, and find the first day it stepped up and stayed up.
    const before = series.filter((x) => x.date < since); const after = series.filter((x) => x.date >= since);
    const keys = { impressions: 1.2, spend: 1.2, cpm: 1.1, frequency: 1.1 };
    const label = (k) => (k === "frequency" ? "frequency_on_a_single_day" : k);
    run.computed.daily_level_before_vs_from_named_date = { named_date: since, days_before: before.length, days_from: after.length, ...Object.fromEntries(Object.keys(keys).map((k) => { const b = mean(before.map((x) => Number(x[k])).filter(Number.isFinite)); const f = mean(after.map((x) => Number(x[k])).filter(Number.isFinite)); return [k === "frequency" ? "frequency_on_a_single_day" : k, { per_day_before: b === null ? null : Math.round(b * 100) / 100, per_day_from: f === null ? null : Math.round(f * 100) / 100, change_pct: b ? Math.round(((f - b) / b) * 1000) / 10 : null }]; })) };
    run.computed.first_day_stepped_up_and_stayed = Object.fromEntries(Object.entries(keys).map(([k, mult]) => { const b = mean(before.map((x) => Number(x[k])).filter(Number.isFinite)); if (!b) return [label(k), null]; const i = after.findIndex((_, j) => { const w = after.slice(j, j + 3).map((x) => Number(x[k])).filter(Number.isFinite); return w.length >= 2 && mean(w) >= mult * b; }); return [label(k), i >= 0 ? after[i].date : "no step up of that size"]; }));
    run.notes.push("FREQUENCY: the account's frequency is account_delivery.now / before (impressions per person over the whole period). A single day's frequency (frequency_on_a_single_day) is always much lower because people repeat across days: never call it the account-level frequency or compare it with the period figure.");
    run.notes.push(`Daily series: the level before ${since} (average per day over ${before.length} days) against the level from it; "first_day_stepped_up_and_stayed" is the first day from ${since} whose next three days average at least 20% above the earlier level (10% for CPM and frequency).`);
  } else {
    const brkOf = (k) => { const b = detectBreak(series.map((x) => Number(x[k]))); return b ? { from_date: series[b.index]?.date, average_level_change_pct: b.effectPct } : null; };
    run.computed.level_shift_days = { impressions: brkOf("impressions"), frequency_daily: brkOf("frequency"), cpm: brkOf("cpm"), spend: brkOf("spend") };
    run.notes.push("level_shift_days: the day each daily series changed LEVEL, with the change in its average level from that day: not a one-day jump.");
  }
  const c = campaigns;
  if (c?.account_a) run.computed.account_delivery = { now: { impressions: c.account_a.impressions, reach: c.account_a.reach, frequency: c.account_a.frequency, cpm: c.account_a.cpm, spend: c.account_a.spend }, before: { impressions: c.account_b.impressions, reach: c.account_b.reach, frequency: c.account_b.frequency, cpm: c.account_b.cpm, spend: c.account_b.spend }, pct_change: { impressions: c.account_pct_change_a_vs_b.impressions, reach: c.account_pct_change_a_vs_b.reach, frequency: c.account_pct_change_a_vs_b.frequency, cpm: c.account_pct_change_a_vs_b.cpm, spend: c.account_pct_change_a_vs_b.spend } };
  run.notes.push("Learning-phase and delivery-status history are not available here: delivery is judged from impressions, people reached, frequency, CPM and spend. Frequency at account level is impressions per person over the whole period; the daily series shows each day's own frequency.");
  emit(3);
}

// ── account health ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function accountHealth(run, { emit }) {
  const p = period(run.slots, 30);
  const [, perf] = await Promise.all([
    call(run, "Account, this period vs the one before", "compare_periods", { level: "campaign", ...p.cmp, top_n: 8 }),
    call(run, "Campaigns by spend", "get_performance", { level: "campaign", ...(p.cmp.since ? p.cmp : { last_n_days: p.days }), sort_by: "spend", top_n: 15 }),
    call(run, "Funnel", "get_funnel", { compare: true, ...(p.cmp.since ? p.cmp : { last_n_days: Math.min(p.days, 30) }) }),
    call(run, "Ads, now vs before (creative fatigue)", "compare_periods", { level: "ad", ...p.cmp, top_n: 10 }),
  ]);
  emit(0); emit(1); emit(2);
  // Waste and winners are computed here, with the product's own thresholds: judged against the account average, with a data gate.
  const rows = perf?.rows || []; const t = perf?.totals || {};
  const avg = num(t.roas); const spend = num(t.spend); const avgCpa = num(t.cost_per_purchase);
  local(run, "Finding what to scale and what to stop (against the account average)");
  if (rows.length && avg > 0 && spend > 0) {
    const meaningful = rows.filter((r) => num(r.spend) >= 0.01 * spend);
    run.computed.account_average_roas = avg;
    run.computed.top3_share_of_spend_pct = Math.round((top(rows, 3).reduce((a, r) => a + num(r.spend), 0) / spend) * 100);
    run.computed.scale_candidates = meaningful.filter((r) => num(r.roas) >= 1.3 * avg && num(r.purchases) >= 5).map((r) => ({ name: r.name, roas: r.roas, spend: r.spend, purchases: r.purchases })).slice(0, 5);
    run.computed.waste_candidates = meaningful.filter((r) => (num(r.roas) <= 0.5 * avg || num(r.purchases) === 0) && num(r.spend) >= 3 * (avgCpa || 0)).map((r) => ({ name: r.name, roas: r.roas, spend: r.spend, purchases: r.purchases })).slice(0, 5);
  }
  emit(3);
  // The scorecard and the fatigue meters are drawn from the numbers just fetched (nothing new is requested).
  const got = (name, level) => run.results.find((r) => r.name === name && (!level || r.args.level === level))?.data;
  const cmpC = got("compare_periods", "campaign"); const cmpAd = got("compare_periods", "ad"); const fun = got("get_funnel");
  const meters = cmpAd?.biggest_movers ? fatigueMeters(cmpAd.biggest_movers, run.ctx.currency) : null;
  if (meters) addVisual(run.ctx, meters, "Fatigue meters per ad");
  const card = scorecard({ account: { roasNow: num(cmpC?.account_a?.roas), roasChangePct: cmpC?.account_pct_change_a_vs_b?.roas }, funnel: fun?.leaks_ranked_worst_first, campaigns: { rows, avgRoas: avg, spend }, ads: meters?.items?.map((i) => ({ spend: i.spend, signals: i.signals })) }, run.ctx.currency);
  if (card) { addVisual(run.ctx, card, "Account scorecard"); run.computed.scorecard = { overall: card.overall, scores: card.items.map((i) => `${i.label} ${i.score} (${i.grade}): ${i.reason}`) }; }
}

// ── funnel ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function funnel(run, { emit }) {
  const p = period(run.slots, 14);
  const a = p.cmp.since ? p.cmp : { last_n_days: p.days };
  if (CART_LEAK_Q.test(run.question)) {
    // "Who adds to cart but does not buy?": the metric is the cart-to-purchase rate of each cohort against the account's own, not the number of carts.
    await Promise.all([
      call(run, "Cart-to-purchase rate by device, age, placement, campaign and ad set", "get_cart_leak", a),
      call(run, "The funnel, for context", "get_funnel", { compare: false, ...a }, { quiet: true }),
    ]);
    run.notes.push("The question is about carts that do NOT become purchases. The measure is the cart-to-purchase rate (purchases per add to cart) of each cohort against the account's own rate, and purchases missing versus that rate (get_cart_leak). The NUMBER of carts only says where the traffic is, never where carts leak: do not name a cohort because it has the most carts. Name cohorts only from worst_overall / by_kind (they have enough carts), say how far each is below the account rate, and say which kind of cohort (device, age, placement, campaign, ad set) the leak sits in. A cohort inside another (a device inside a campaign) was not tested: say so if it matters.");
    emit(0); emit(1); emit(2);
    return;
  }
  await Promise.all([
    call(run, "Funnel, now vs before, by device", "get_funnel", { compare: true, split_by: "device", ...a }),
    call(run, "Funnel by campaign", "get_funnel", { compare: false, split_by: "campaign", ...a }),
  ]);
  emit(0); emit(1); emit(2);
}

// ── lookup ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function lookup(run, { emit }) {
  const s = run.slots;
  const plain = !s.breakdown || s.breakdown === "none";
  defaultPeriod(run, s.last_n_days || 7, !!(s.since || s.last_n_days));
  if (plain && RANK_METRICS.includes(s.metric)) {
    // A plain ranking is a result set: ranked in code against the whole account's own figure, small items left out and counted, chart and table drawn from it.
    const bottom = s.order === "bottom";
    const r = await call(run, "The ranking asked for", "rank_entities", { level: s.level, metric: s.metric, order: bottom ? "asc" : "desc", top_n: Math.min(Math.max(s.top_n || 1, 5), 25), ...periodArgs(s, 7) });
    if (r) {
      run.facts = factsForRanking(r, run.ctx.currency);
      run.computed.ranking = { level: r.level, metric: r.metric, order: r.order, baseline_for_whole_account: r.baseline, volume_rule: r.floor, items_listed: r.rows_in_scope, items_left_out_for_low_volume: r.left_out_small, period: r.period, listed_items_cover_pct_of_account_spend: r.listed_items_cover_pct_of_scope_spend };
      if (r.list_is_capped_not_a_total) run.gaps.push(`The list is capped at the ${r.list_is_capped_not_a_total} biggest-spending ${r.level}s: ${r.list_is_capped_not_a_total} is NOT the total number of ${r.level}s in the account.`);
      if (r.listed_items_cover_pct_of_scope_spend !== null && r.listed_items_cover_pct_of_scope_spend !== undefined && r.listed_items_cover_pct_of_scope_spend < 90) run.gaps.push(`The ${r.level}s listed (the 300 biggest spenders) cover ${r.listed_items_cover_pct_of_scope_spend}% of the account's spend in this period, so the ranking describes that part.`);
    }
    if (s.waste) run.notes.push("The question is about WASTED money: spend that bought little. Here the items are ranked by cost per purchase, highest first, against the account's own cost per purchase. Say plainly which ones spent much more per purchase than the account and by how much (use the facts). If an item spent a meaningful amount with no purchases at all, it has no cost per purchase: say that it spent without any purchase. Do NOT answer with the biggest spenders unless they are also the least efficient, and never say \"nothing is wasted\" without comparing to the account's figure.");
    if ((s.top_n || 1) < 5) run.notes.push(`The person asked for the top ${s.top_n || 1}: answer with that one first, the others are context.`);
    emit(0); emit(1);
    return;
  }
  const r = await call(run, "The ranking asked for", "get_performance", { level: s.level, ...periodArgs(s, 7), breakdown: s.breakdown, sort_by: s.metric, top_n: s.order === "bottom" ? 25 : Math.max(s.top_n || 1, 5) });
  if (s.order !== "bottom" && (s.top_n || 1) < 5) run.notes.push(`The person asked for the top ${s.top_n || 1}: answer with that one first, the other rows are there for context.`);
  emit(0);
  if (r?.rows && s.order === "bottom") {
    const spend = num(r.totals?.spend);
    const eligible = r.rows.filter((x) => num(x.spend) >= 0.01 * spend);
    run.computed.lowest = [...eligible].sort((x, y) => num(x[s.metric]) - num(y[s.metric])).slice(0, s.top_n).map((x) => ({ name: x.name, [s.metric]: x[s.metric], spend: x.spend }));
    run.notes.push("The person asked for the BOTTOM of the ranking: use `lowest` below (rows with at least 1% of spend).");
  }
  emit(1);
}

// ── creative ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function creative(run, { emit }) {
  const p = period(run.slots, 14);
  const a = p.cmp.since ? p.cmp : { last_n_days: p.days };
  const [cmp] = await Promise.all([
    call(run, "Ads, now vs before", "compare_periods", { level: "ad", ...p.cmp, top_n: 15 }),
    call(run, "Best ads by ROAS", "get_performance", { level: "ad", ...a, sort_by: "roas", top_n: 12 }),
    call(run, "Your ads with their pictures", "get_creatives", { ...a, sort_by: "spend", top_n: 8 }),
  ]);
  emit(0); emit(1);
  const meters = cmp?.biggest_movers ? fatigueMeters(cmp.biggest_movers, run.ctx.currency) : null;
  if (meters) addVisual(run.ctx, meters, "Fatigue meters per ad");
  local(run, "Flagging fatigue (frequency, CTR and CPM, at least two signals)");
  const movers = cmp?.biggest_movers || [];
  const total = movers.reduce((s, m) => s + num(m.spend_a), 0);
  run.computed.fatigue_flags = movers.map((m) => {
    const signals = [num(m.freq_a) >= 1.15 * num(m.freq_b) && num(m.freq_b) > 0 ? "frequency up" : "", num(m.ctr_b) > 0 && num(m.ctr_a) <= 0.9 * num(m.ctr_b) ? "CTR down" : "", num(m.cpm_b) > 0 && num(m.cpm_a) >= 1.1 * num(m.cpm_b) ? "CPM up" : ""].filter(Boolean);
    return { name: m.name, spend: m.spend_a, signals };
  }).filter((f) => f.signals.length >= 2 && num(f.spend) >= 0.02 * total).slice(0, 6);
  emit(2);
}

// ── budget ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function budget(run, { emit }) {
  const p = period(run.slots, 7);
  const a = p.cmp.since ? p.cmp : { last_n_days: p.days };
  const [camp] = await Promise.all([
    call(run, "Campaigns by spend", "get_performance", { level: "campaign", ...a, sort_by: "spend", top_n: 15 }),
    call(run, "Ad sets by spend", "get_performance", { level: "adset", ...a, sort_by: "spend", top_n: 12 }),
    call(run, "Campaigns, now vs before", "compare_periods", { level: "campaign", ...p.cmp, top_n: 8 }),
    call(run, "Budgets and status", "list_entities", { level: "campaign", only_active: true }),
  ]);
  emit(0); emit(1);
  local(run, "Applying the scaling rules to each campaign");
  const rows = camp?.rows || []; const t = camp?.totals || {};
  const avg = num(t.roas); const avgCpa = num(t.cost_per_purchase); const spend = num(t.spend);
  if (rows.length && avg > 0) {
    const meaningful = rows.filter((r) => num(r.spend) >= 0.02 * spend);
    run.computed.account_average_roas = avg;
    run.computed.scale_candidates = meaningful.filter((r) => num(r.roas) >= 1.3 * avg && num(r.purchases) >= 5).map((r) => ({ name: r.name, roas: r.roas, spend: r.spend, purchases: r.purchases })).slice(0, 5);
    run.computed.cut_candidates = meaningful.filter((r) => num(r.roas) <= 0.7 * avg && avgCpa && num(r.cost_per_purchase) >= 1.3 * avgCpa).map((r) => ({ name: r.name, roas: r.roas, cost_per_purchase: r.cost_per_purchase, spend: r.spend })).slice(0, 5);
    const named = run.slots.entity_name ? rows.find((r) => String(r.name).toLowerCase().includes(run.slots.entity_name.toLowerCase())) : null;
    if (named) run.computed.the_one_asked_about = { name: named.name, roas: named.roas, vs_account_average: avg ? Math.round((num(named.roas) / avg) * 100) : null, spend: named.spend };
    else if (run.slots.entity_name) run.gaps.push(`No campaign matching "${run.slots.entity_name}" among the top campaigns by spend.`);
    run.notes.push("Rules to apply when recommending budget moves: raise 10-20% at a time with at least 48 hours between changes; only scale entities well above the account average with enough purchases; cut where ROAS and cost per purchase are both clearly worse than average; give amounts from the list data, never invent budgets.");
  }
  emit(2);
}

// ── breakdown by device / age / placement / region ────────────────────────────────────────────────────────────────────────────────
async function breakdownAnalysis(run, { emit }) {
  const p = period(run.slots, 14);
  const a = p.cmp.since ? p.cmp : { last_n_days: p.days };
  const dims = run.slots.dimensions?.length ? run.slots.dimensions : ["device"];
  emit(0);
  const results = await Promise.all(dims.map((d) => call(run, `Cut by ${d}`, "get_breakdown", { dimension: d, compare: run.slots.compare !== false, ...a })));
  const grid = dims.some((d) => d === "age" || d === "gender") ? await call(run, "Age by gender grid", "get_heatmap", { kind: "age_gender", metric: ["ctr", "roas", "cpm", "cost_per_purchase"].includes(run.slots.metric) ? run.slots.metric : "ctr", ...a }) : null;
  if (grid) run.computed.age_gender_grid = { best: grid.best_cells, worst: grid.worst_cells };
  emit(1); emit(2);
  local(run, "Finding whether the change sits in one segment or is spread");
  results.forEach((r, i) => {
    if (r?.summary) run.computed[`${dims[i]}_summary`] = r.summary;
  });
  if (dims.length > 1) run.notes.push(`These are separate cuts (${dims.join(" and ")}): the account data here does not give a combined ${dims.join(" x ")} table, so do not claim anything about their combination.`);
  run.notes.push("Small segments are excluded from every ranking (listed only as a count). Rates are computed from clicks and impressions, never averaged.");
}

// ── trend of a metric over time, for segments or the whole account ────────────────────────────────────────────────────────────────
async function segmentTrend(run, { emit }) {
  const s = run.slots;
  const days = s.last_n_days || 30;
  emit(0);
  if (!s.dimension || s.dimension === "none") {
    await Promise.all([
      call(run, "Account day by day", "get_performance", { level: "account", daily: true, last_n_days: days }),
      call(run, "Account, this period vs the one before", "compare_periods", { level: "campaign", last_n_days: Math.min(days, 45), top_n: 5 }),
    ]);
  } else {
    await Promise.all([
      call(run, "The metrics over time, by segment", "get_segment_trend", { dimension: s.dimension, segments: s.segments, last_n_days: days, bucket: s.bucket || undefined, metrics: s.metrics?.length ? s.metrics.filter((m) => ["roas", "aov", "ctr", "cpm"].includes(m)) : ["roas"] }),
      call(run, "The same segments, this period vs the one before", "get_breakdown", { dimension: s.dimension, compare: true, last_n_days: days }, { quiet: true }),
    ]);
  }
  local(run, "Reading the direction of each line (first full week to last)");
  if (s.metrics?.length) run.notes.push(`The person asked about: ${s.metrics.join(", ")}. Lead with those; the other metrics are context.`);
  run.notes.push("Describe direction from the weekly points (first full block to last block, with the numbers) and say whether it is steady or jumpy. Weekly blocks with few purchases are noisy: say so rather than over-read them. AOV is revenue divided by purchases and comes straight from the data.");
  emit(1);
}

// ── what-if: move budget between segments ───────────────────────────────────────────────────────────────────────────────────────
const slug = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
async function whatIf(run, { emit }) {
  const s = run.slots;
  const dim = s.dimension || "device";
  // "Current ROAS" is not one day: a rate from a single day is noise, so a scenario uses at least a week (default 14 days).
  const days = s.last_n_days && s.last_n_days >= 7 ? s.last_n_days : 14;
  const list = ["device", "age", "gender", "placement", "region", "country"];
  let segments = [];
  if (list.includes(dim)) {
    const r = await call(run, "Segments, current period", "get_breakdown", { dimension: dim, last_n_days: days, compare: false });
    segments = (r?.segments || []).map((x) => ({ name: x.segment, spend: num(x.spend), roas: num(x.roas), purchases: num(x.purchases), cpa: num(x.cost_per_purchase) }));
  } else {
    const r = await call(run, "Campaigns, current period", "get_performance", { level: dim === "adset" ? "adset" : "campaign", last_n_days: days, sort_by: "spend", top_n: 25 });
    segments = (r?.rows || []).map((x) => ({ name: x.name, spend: num(x.spend), roas: num(x.roas), purchases: num(x.purchases), cpa: num(x.cost_per_purchase) }));
  }
  emit(0);
  const find = (q) => { const k = slug(q); return k ? segments.find((x) => slug(x.name) === k) || segments.find((x) => slug(x.name).includes(k) || k.includes(slug(x.name))) : null; };
  const from = find(s.from); const to = find(s.to);
  if (!from || !to || from === to) {
    return { ask: { slot: "scenario", question: `Which two ${dim === "adset" ? "ad sets" : dim === "campaign" ? "campaigns" : dim + " segments"} should I move budget between, and by how much? These are available: ${segments.slice(0, 8).map((x) => x.name).join(", ") || "none found"}.` } };
  }
  const mv = scenarioMove(s, from.spend);
  if (!mv) return { ask: { slot: "scenario", question: `${from.name} had no spend in this period, so there is nothing to move from it. Which other ${dim === "adset" ? "ad set" : dim === "campaign" ? "campaign" : "segment"} should I use as the source?` } };
  const moved = mv.moved;
  local(run, `Calculating the effect of moving the budget from ${from.name} to ${to.name}`);
  const lost = moved * from.roas;
  const retained = [1, 0.75, 0.5].map((k) => ({ target_roas_retained_pct: Math.round(k * 100), revenue_gained: Math.round(moved * to.roas * k), net_revenue_change: Math.round(moved * to.roas * k - lost) }));
  run.computed.scenario = {
    period_days: days, moved_spend: Math.round(moved), moved_as_pct_of_source: Math.round((moved / (from.spend || 1)) * 100),
    from: { name: from.name, spend: Math.round(from.spend), roas: from.roas, cost_per_purchase: from.cpa }, to: { name: to.name, spend: Math.round(to.spend), roas: to.roas, cost_per_purchase: to.cpa },
    revenue_lost_at_source: Math.round(lost), if_target_keeps_current_roas: retained[0], if_target_roas_falls_25pct: retained[1], if_target_roas_falls_50pct: retained[2],
    purchases_lost_at_source: from.cpa ? Math.round(moved / from.cpa) : null, purchases_gained_at_target_current_cpa: to.cpa ? Math.round(moved / to.cpa) : null,
  };
  addVisual(run.ctx, dataTable(`Moving ${Math.round(moved).toLocaleString("en-IN")} from ${from.name} to ${to.name}`, [{ key: "case", label: "If the target…" }, { key: "gain", label: "Revenue gained", align: "right" }, { key: "lost", label: "Revenue lost at source", align: "right" }, { key: "net", label: "Net change", align: "right" }], retained.map((r) => ({ case: r.target_roas_retained_pct === 100 ? "keeps its current ROAS (best case)" : `loses ${100 - r.target_roas_retained_pct}% of its ROAS`, gain: Math.round(r.revenue_gained).toLocaleString("en-IN"), lost: Math.round(lost).toLocaleString("en-IN"), net: `${r.net_revenue_change >= 0 ? "+" : "−"}${Math.abs(r.net_revenue_change).toLocaleString("en-IN")}` })), "A calculation on last period's averages, not a forecast."), "Scenario table: revenue gained, lost and net under three cases");
  addVisual(run.ctx, whatIfSlider(from, to, { days, currency: run.ctx.currency, pct: (moved / (from.spend || 1)) * 100 }), "Slider to try other amounts and other target returns");
  if (mv.defaulted) run.notes.push(`The person did not say how much to move, so the standard first test step of ${DEFAULT_SHIFT_PCT}% of the source's budget is used. Answer their question first (a clear yes, no or not yet, from cost per purchase, ROAS and spend of both sides), say in one line that ${DEFAULT_SHIFT_PCT}% was assumed and that the slider changes it. Do not ask them for an amount.`);
  run.notes.push("This is a straight calculation on last period's averages, not a forecast: it assumes the target segment keeps its current ROAS at the higher spend. In practice returns usually fall as spend rises (audience saturation, a different auction), so present the 'keeps its ROAS' case as the upper bound and the lower cases as the realistic range. Say that a small step (10-20%) tested for several days is how to find out.");
  run.notes.push("All figures in the scenario object are computed from the numbers above; quote them exactly and do the arithmetic yourself only if asked.");
  emit(1);
}

/** One planner module as the data step it stands for (the same building blocks the fixed workflows use). */
async function moduleCall(run, m) {
  const yest = addDays(run.ctx.today, -1);
  const t = m.time || {};
  if (m.module === "compare") return call(run, "Periods side by side", "compare_periods", { level: m.level, ...t, top_n: 10, ...(m.focus === "delivery" ? { focus: "delivery" } : {}) });
  if (m.module === "daily") return call(run, "The account day by day", "get_performance", { level: "account", daily: true, ...t, ...(m.metrics?.length ? { daily_metrics: m.metrics } : {}) });
  if (m.module === "changes") {
    const win = t.since ? { since: t.since, until: t.until } : { since: addDays(yest, -((t.last_n_days || 30) - 1)), until: yest };
    const r = await call(run, "Edits made in the account", "get_changes", { ...win, limit: 60 });
    noteChanges(run, r);
    return r;
  }
  if (m.module === "creatives") return call(run, "Your ads with their pictures", "get_creatives", { ...t, sort_by: "spend", top_n: 8 });
  if (m.module === "heatmap") return call(run, "A grid of the metric", "get_heatmap", { kind: m.kind, metric: m.metric, ...t });
  return null;
}

// ── anything else about the account's numbers: a planner writes validated queries, code runs them ───────────────────────────────
async function analyze(run, { emit }) {
  run.act?.({ id: "plan", label: "Working out which data answers this", state: "running" });
  const t0 = Date.now();
  let plan;
  try { plan = await planQueries({ question: run.question, today: run.ctx.today, tail: run.tail, signal: run.signal, bill: run.billJson }); }
  catch (e) { if (e instanceof Cancelled) throw e; console.error("chat planner failed:", e?.message); return { fallback: true }; }
  run.act?.({ id: "plan", label: `Planned ${plan.queries.length} data ${plan.queries.length === 1 ? "query" : "queries"}`, state: "done", ms: Date.now() - t0 });
  if (plan.ask && !plan.queries.length) return { ask: { slot: "detail", question: plan.ask } };
  if (plan.unsupported) {
    run.gaps.push(plan.unsupported);
    run.notes.push("Part of the question needs data that is not available here (see gaps). Say plainly what cannot be answered and why, answer what the available data does show, and do not guess at the rest.");
  }
  if (!plan.queries.length && !(plan.modules || []).length) {
    if (plan.unsupported) return {};
    return { fallback: true };
  }
  emit(0);
  const GRID_METRIC = GRID_METRICS;
  const gridFor = (q) => {
    const m = (q.metrics || []).find((x) => GRID_METRIC.includes(x)) || (q.breakdown === "hour" ? "purchases" : "roas");
    const n = Number(q.time?.last_n_days) || (q.time?.since && q.time?.until ? daysBetween(q.time.since, q.time.until) : 0);
    return { metric: m, ...(n >= 7 ? { last_n_days: Math.min(Math.max(n, q.breakdown === "hour" ? 21 : 7), 90) } : {}) };
  };
  const hq = plan.queries.find((q) => q.breakdown === "hour" && (q.level || "account") === "account");
  const aq = plan.queries.find((q) => q.breakdown === "age_gender" && (q.level || "account") === "account");
  await Promise.all([
    ...plan.queries.map((q, i) => call(run, `Query ${i + 1}`, "query_insights", q)),
    ...(hq ? [call(run, "Day by hour grid", "get_heatmap", { kind: "hour_weekday", ...gridFor(hq) })] : []),
    ...(aq ? [call(run, "Age by gender grid", "get_heatmap", { kind: "age_gender", ...gridFor(aq) })] : []),
    ...(plan.modules || []).filter((m) => !(m.module === "heatmap" && ((m.kind === "hour_weekday" && hq) || (m.kind === "age_gender" && aq)))).map((m) => moduleCall(run, m)),
  ]);
  emit(1);
  run.notes.push("Say which level, filters, period and time step each result covers. Ratios in the results are recomputed from sums. Results with notes (rows left out, groups capped) must be mentioned if they affect the answer.");
}

async function explain(run, { emit }) { emit(0); run.noData = true; }

export const WORKFLOWS = {
  site_audit: { plan: ["Find the website to review", "Screenshot the page on phone and desktop", "Review it like a conversion specialist", "Check how its traffic behaves", "Write the audit"], run: siteAudit },
  ranked_scope: { plan: specFor("ranked_scope").plan, run: rankedScope },
  entity_metrics: { plan: specFor("entity_metrics").plan, run: entityMetrics },
  entity_compare: { plan: specFor("entity_compare").plan, run: entityCompare },
  metric_trend: { plan: specFor("metric_trend").plan, run: metricTrend },
  recall: { plan: specFor("recall").plan, run: recall },
  explain_previous: { plan: specFor("explain_previous").plan, run: explainPrevious },
  count_items: { plan: specFor("count_items").plan, run: countItems },
  landing_pages: { plan: specFor("landing_pages").plan, run: landingPages },
  account_metrics: { plan: specFor("account_metrics").plan, run: accountMetrics },
  audience_split: { plan: ["Classify every ad set as retargeting or prospecting", "Add up spend and revenue per side", "Write the answer"], run: audienceSplit },
  format_breakdown: { plan: ["Read the ads and their creative formats", "Add up spend and results per format", "Write the answer"], run: formatBreakdown },
  entity_decision: { plan: specFor("entity_decision").plan, run: entityDecision },
  entity_followup: { plan: ["Find the items you mean", "Look up where they sit and how they are doing", "Write the answer"], run: entityFollowup },
  lifecycle: { plan: ["List what was launched in the window", "Read the edits people made", "Line launches up with who made them", "Write the answer"], run: lifecycle },
  delivery_check: { plan: ["Compare delivery now vs before", "Split it by campaign and ad set", "Plot impressions and frequency day by day", "Check the edits people made", "Write the answer"], run: deliveryCheck },
  why_changed: { plan: ["Compare the two periods and split the change", "Plot it day by day with your changes", "Find where it came from", "Check the account's change history", "Write the explanation"], run: whyChanged },
  account_health: { plan: ["Compare this period with the one before", "Rank campaigns by spend and return", "Walk the funnel", "Look for creative fatigue", "Write the review"], run: accountHealth },
  funnel_diagnosis: { plan: ["Walk the funnel now vs before, by device", "Split the funnel by campaign", "Rank the leaks", "Write the diagnosis"], run: funnel },
  performance_lookup: { plan: specFor("performance_lookup").plan, run: lookup },
  breakdown_analysis: { plan: ["Cut the metric by the segments asked for", "Compare with the previous period", "Find where the change is concentrated", "Write the answer"], run: breakdownAnalysis },
  creative_review: { plan: ["Compare ads now vs before", "Find the best performers", "Flag fatigue", "Write the review"], run: creative },
  budget_advice: { plan: ["Pull campaign and ad set performance", "Compare with the previous period", "Check budgets and status", "Apply the scaling rules", "Write the advice"], run: budget },
  segment_trend: { run: segmentTrend },
  explore: { run: analyze },
  what_if: { run: whatIf },
  explain_concept: { plan: ["Write the explanation"], run: explain },
};
