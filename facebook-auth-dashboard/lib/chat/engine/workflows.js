import { hostOf, runTool } from "../tools";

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

/** Run one tool for the writer. `quiet` runs on a throw-away visual list so supporting data never adds a chart to the answer. */
async function call(run, label, name, args, { quiet = false } = {}) {
  const t0 = Date.now();
  const ctx = quiet ? { ...run.ctx, visuals: [], listed: [] } : run.ctx;
  let data = null; let error;
  try { data = await runTool(name, args, ctx); } catch (e) { error = String(e?.message || e).slice(0, 220); }
  run.trace.push({ tool: name, args, ms: Date.now() - t0, error });
  if (error) { run.gaps.push(`${label}: ${error}`); return null; }
  const { visuals, visual_ids: visualIds, ...rest } = data || {};
  if (name === "get_landing_pages" && Array.isArray(rest.pages) && rest.pages.length) run.ctx.found = rest.pages.slice(0, 4).map((g) => `${g.url} (spend ${g.spend}, ROAS ${g.roas})`);
  const text = JSON.stringify(rest);
  run.ctx.seen += text;
  run.items.push({ label, tool: name, data: text.length > MAX_ITEM_CHARS ? `${text.slice(0, MAX_ITEM_CHARS)}…[cut]` : text, charts: quiet ? [] : visuals || [] });
  return rest;
}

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

// ── why did a metric change ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function whyChanged(run, { emit }) {
  const p = period(run.slots, 7);
  const marks = [...run.events, ...run.facts.filter((f) => f.key === "site_change" && f.eventDate).map((f) => ({ date: f.eventDate, text: f.value }))].map((e) => ({ date: e.date, label: e.text.slice(0, 40) }));
  const wide = p.wide || { since: p.wideSince, until: p.wideUntil };
  const [cmp] = await Promise.all([
    call(run, "Compare the two periods (account, by campaign)", "compare_periods", { level: "campaign", ...p.cmp, top_n: 10 }),
    call(run, "Day-by-day trend", "get_performance", { level: "account", daily: true, ...wide, mark_dates: marks }),
    call(run, "Changes made in the account", "get_changes", { last_n_days: Math.min(Math.max(p.days * 2, 7), 30), limit: 40 }),
  ]);
  emit(0); emit(1);
  const drivers = cmp?.roas_change_drivers_pp;
  let driver = null;
  if (drivers && typeof drivers === "object") {
    driver = Object.entries(drivers).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]?.[0] || null;
    run.computed.top_driver = driver ? { driver, points: drivers[driver], all: drivers, total_roas_change_pct: cmp.roas_change_total_pct } : null;
  }
  // Drill where the biggest driver lives (decided in code from the numbers, never by a model).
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
  if (marks.length) run.notes.push(`Changes the person told us about: ${marks.map((m) => `${m.date} ${m.label}`).join("; ")}.`);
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
  if (rows.length && avg > 0 && spend > 0) {
    const meaningful = rows.filter((r) => num(r.spend) >= 0.01 * spend);
    run.computed.account_average_roas = avg;
    run.computed.top3_share_of_spend_pct = Math.round((top(rows, 3).reduce((a, r) => a + num(r.spend), 0) / spend) * 100);
    run.computed.scale_candidates = meaningful.filter((r) => num(r.roas) >= 1.3 * avg && num(r.purchases) >= 5).map((r) => ({ name: r.name, roas: r.roas, spend: r.spend, purchases: r.purchases })).slice(0, 5);
    run.computed.waste_candidates = meaningful.filter((r) => (num(r.roas) <= 0.5 * avg || num(r.purchases) === 0) && num(r.spend) >= 3 * (avgCpa || 0)).map((r) => ({ name: r.name, roas: r.roas, spend: r.spend, purchases: r.purchases })).slice(0, 5);
  }
  emit(3);
}

// ── funnel ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function funnel(run, { emit }) {
  const p = period(run.slots, 14);
  const a = p.cmp.since ? p.cmp : { last_n_days: p.days };
  await Promise.all([
    call(run, "Funnel, now vs before, by device", "get_funnel", { compare: true, split_by: "device", ...a }),
    call(run, "Funnel by campaign", "get_funnel", { compare: false, split_by: "campaign", ...a }),
  ]);
  emit(0); emit(1); emit(2);
}

// ── lookup ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function lookup(run, { emit }) {
  const s = run.slots;
  const r = await call(run, "The ranking asked for", "get_performance", { level: s.level, last_n_days: s.last_n_days || 7, breakdown: s.breakdown, sort_by: s.metric, top_n: s.order === "bottom" ? 25 : s.top_n });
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
  ]);
  emit(0); emit(1);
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
  emit(1); emit(2);
  results.forEach((r, i) => {
    if (r?.summary) run.computed[`${dims[i]}_summary`] = r.summary;
  });
  if (dims.length > 1) run.notes.push(`These are separate cuts (${dims.join(" and ")}): the account data here does not give a combined ${dims.join(" x ")} table, so do not claim anything about their combination.`);
  run.notes.push("Small segments are excluded from every ranking (listed only as a count). Rates are computed from clicks and impressions, never averaged.");
}

async function explain(run, { emit }) { emit(0); run.noData = true; }

export const WORKFLOWS = {
  site_audit: { plan: ["Find the website to review", "Screenshot the page on phone and desktop", "Review it like a conversion specialist", "Check how its traffic behaves", "Write the audit"], run: siteAudit },
  why_changed: { plan: ["Compare the two periods and split the change", "Plot it day by day with your changes", "Find where it came from", "Check the account's change history", "Write the explanation"], run: whyChanged },
  account_health: { plan: ["Compare this period with the one before", "Rank campaigns by spend and return", "Walk the funnel", "Look for creative fatigue", "Write the review"], run: accountHealth },
  funnel_diagnosis: { plan: ["Walk the funnel now vs before, by device", "Split the funnel by campaign", "Rank the leaks", "Write the diagnosis"], run: funnel },
  performance_lookup: { plan: ["Pull the numbers asked for", "Rank them", "Write the answer"], run: lookup },
  breakdown_analysis: { plan: ["Cut the metric by the segments asked for", "Compare with the previous period", "Find where the change is concentrated", "Write the answer"], run: breakdownAnalysis },
  creative_review: { plan: ["Compare ads now vs before", "Find the best performers", "Flag fatigue", "Write the review"], run: creative },
  budget_advice: { plan: ["Pull campaign and ad set performance", "Compare with the previous period", "Check budgets and status", "Apply the scaling rules", "Write the advice"], run: budget },
  explain_concept: { plan: ["Write the explanation"], run: explain },
};
