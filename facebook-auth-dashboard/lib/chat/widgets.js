import { fmt } from "./visuals";

// Builders for the second batch of answer widgets. Pure functions: they take numbers the tools already fetched and return the visual
// object the page draws. Nothing here calls a model, and every score is a rule of thumb stated on the widget itself.
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);
const round1 = (x) => Math.round(x * 10) / 10;
const short = (s, n = 38) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** 0 = Monday ... 6 = Sunday, from a YYYY-MM-DD date. */
export const weekdayOf = (iso) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * A grid of one metric: rows x columns. `cells` is [{ r, c, v, n }] with v = the metric (null when there is too little data to say) and
 * n = the volume behind it. The page colours cells from the lowest to the highest value; `lowerBetter` flips the good end (costs).
 */
export function heatmap(title, { rows, cols, cells, metric, kind = "num", lowerBetter = false, currency, note, rowTitle, colTitle }) {
  const have = cells.filter((c) => c.v !== null && Number.isFinite(c.v));
  if (have.length < 4) return null;
  const sorted = [...have].sort((a, b) => b.v - a.v);
  const best = lowerBetter ? sorted[sorted.length - 1] : sorted[0];
  const worst = lowerBetter ? sorted[0] : sorted[sorted.length - 1];
  const text = (c) => fmt(kind, c.v, currency);
  const name = (c) => `${rows[c.r]} / ${cols[c.c]}`;
  return {
    type: "heatmap", title, metric, rows, cols, lowerBetter, rowTitle, colTitle,
    cells: cells.map((c) => ({ r: c.r, c: c.c, v: c.v === null ? null : Math.round(c.v * 100) / 100, n: Math.round(c.n || 0), text: c.v === null ? "" : text(c) })),
    best: { name: name(best), text: text(best) }, worst: { name: name(worst), text: text(worst) },
    ...(note ? { note } : {}),
  };
}

const gradeOf = (s) => (s >= 85 ? "A" : s >= 70 ? "B" : s >= 55 ? "C" : s >= 40 ? "D" : "F");

/**
 * Account scorecard: a few honest 0-100 scores, each from numbers already fetched for the answer. `data` carries what exists
 * (any part may be missing, then that score is simply left out).
 */
export function scorecard(data, currency) {
  const items = [];
  const { account, funnel, campaigns, ads } = data;
  if (account?.roasNow > 0 && Number.isFinite(account.roasChangePct)) {
    const d = account.roasChangePct;
    items.push({ label: "Return", score: Math.round(clamp(70 + d * 1.5, 5, 98)), reason: `ROAS ${fmt("x", account.roasNow)}, ${d >= 0 ? "up" : "down"} ${Math.abs(Math.round(d))}% on the period before` });
  }
  if (funnel?.length) {
    const pts = funnel.map((f) => (f.status === "healthy" ? 100 : f.status === "acceptable" ? 62 : 22));
    const worst = [...funnel].sort((a, b) => b.severity - a.severity)[0];
    items.push({ label: "Funnel", score: Math.round(pts.reduce((t, x) => t + x, 0) / pts.length), reason: worst ? `Weakest step: ${worst.stage} at ${fmt("pct", worst.rate_pct)} (target ${worst.benchmark})` : "All steps measured" });
  }
  if (campaigns?.rows?.length && campaigns.avgRoas > 0 && campaigns.spend > 0) {
    const rows = campaigns.rows.filter((r) => num(r.spend) > 0);
    const sum = (f) => rows.filter(f).reduce((t, r) => t + num(r.spend), 0);
    const total = rows.reduce((t, r) => t + num(r.spend), 0) || 1;
    const good = (sum((r) => num(r.roas) >= campaigns.avgRoas) / total) * 100;
    items.push({ label: "Spend focus", score: Math.round(clamp(good, 5, 98)), reason: `${Math.round(good)}% of spend sits in campaigns at or above the account's ${fmt("x", campaigns.avgRoas)} ROAS` });
    const bad = (sum((r) => num(r.roas) <= 0.5 * campaigns.avgRoas || num(r.purchases) === 0) / total) * 100;
    items.push({ label: "Waste", score: Math.round(clamp(100 - bad * 2.5, 5, 98)), reason: bad >= 1 ? `${Math.round(bad)}% of spend is in campaigns returning under half the average (or nothing)` : "No meaningful spend in campaigns returning under half the average" });
  }
  if (ads?.length) {
    const total = ads.reduce((t, a) => t + num(a.spend), 0);
    const tired = ads.filter((a) => a.signals >= 2).reduce((t, a) => t + num(a.spend), 0);
    if (total > 0) { const share = (tired / total) * 100; items.push({ label: "Creative freshness", score: Math.round(clamp(100 - share * 2, 5, 98)), reason: share >= 1 ? `${Math.round(share)}% of ad spend is on ads showing two or more fatigue signals` : "No ad with meaningful spend shows two or more fatigue signals" }); }
  }
  if (items.length < 3) return null;
  const overall = Math.round(items.reduce((t, x) => t + x.score, 0) / items.length);
  return {
    type: "scorecard", title: "Account scorecard", overall: { score: overall, grade: gradeOf(overall) },
    items: items.map((x) => ({ ...x, grade: gradeOf(x.score) })),
    note: "Rules of thumb computed from this period's numbers, not a Meta rating. Each score and its reason come from the data shown elsewhere in this answer.",
  };
}

/** One row per ad: the three fatigue signals (frequency up, CTR down, CPM up) against the period before. `movers` = compare_periods rows. */
export function fatigueMeters(movers, currency) {
  const total = movers.reduce((t, m) => t + (num(m.spend_a) || 0), 0);
  const pct = (a, b) => (num(a) !== null && num(b) > 0 ? round1(((a - b) / b) * 100) : null);
  const rows = movers.filter((m) => num(m.spend_a) >= 0.02 * total && num(m.spend_a) > 0).map((m) => {
    const freq = pct(m.freq_a, m.freq_b); const ctr = pct(m.ctr_a, m.ctr_b); const cpm = pct(m.cpm_a, m.cpm_b);
    const flags = { frequency: freq !== null && freq >= 15, ctr: ctr !== null && ctr <= -10, cpm: cpm !== null && cpm >= 10 };
    const signals = Object.values(flags).filter(Boolean).length;
    return { name: short(m.name), spend: num(m.spend_a), spendText: fmt("money", m.spend_a, currency), signals, level: signals >= 2 ? "high" : signals === 1 ? "watch" : "ok", meters: [
      { key: "frequency", label: "Frequency", now: num(m.freq_a), before: num(m.freq_b), change: freq, bad: flags.frequency },
      { key: "ctr", label: "CTR", now: num(m.ctr_a), before: num(m.ctr_b), change: ctr, bad: flags.ctr },
      { key: "cpm", label: "CPM", now: num(m.cpm_a), before: num(m.cpm_b), change: cpm, bad: flags.cpm },
    ], roasChange: pct(m.roas_a, m.roas_b) };
  }).sort((a, b) => b.signals - a.signals || b.spend - a.spend).slice(0, 8);
  if (rows.length < 2) return null;
  return { type: "fatigue", title: "Creative fatigue meter", items: rows, note: "A meter turns red when frequency rose 15%+, CTR fell 10%+ or CPM rose 10%+ against the period before. Two or more red means the ad is likely tiring." };
}

/** Thumbnails with the numbers that matter. `ads` = [{ id, name, thumb, type, spend, roas, ctr, purchases, cpa }]. */
export function creativeGrid(title, ads, { avgRoas, currency, note }) {
  const total = ads.reduce((t, a) => t + (num(a.spend) || 0), 0);
  const withTag = ads.map((a) => {
    let tag = "";
    if (num(a.spend) >= 0.02 * total && avgRoas > 0) { if (num(a.roas) >= 1.3 * avgRoas && num(a.purchases) >= 5) tag = "Strong"; else if (num(a.roas) <= 0.5 * avgRoas) tag = "Weak"; }
    return { id: a.id, name: short(a.name, 44), thumb: a.thumb || null, kind: a.type || "", tag, stats: [
      { label: "Spend", text: fmt("money", a.spend, currency) }, { label: "ROAS", text: fmt("x", a.roas) }, { label: "CTR", text: fmt("pct", a.ctr) }, { label: "Purchases", text: fmt("num", a.purchases) },
    ] };
  });
  if (withTag.length < 2) return null;
  return { type: "creatives", title, items: withTag, ...(note ? { note } : {}) };
}

/** Move budget between two segments: the page lets the person drag how much and how well the target keeps its ROAS. */
export function whatIfSlider(from, to, { days, currency, pct, retainedPct = 100 }) {
  const f = (s) => ({ name: s.name, spend: Math.round(s.spend), roas: num(s.roas) ?? 0, cpa: num(s.cpa) || null });
  return { type: "whatif", title: `Try it: move budget from ${from.name} to ${to.name}`, from: f(from), to: f(to), days, currency, pct: clamp(Math.round(pct), 1, 100), retainedPct, note: `Straight arithmetic on the last ${days} days' averages, not a forecast. Moving the "keeps its ROAS" slider below 100% shows what happens if returns fall as spend rises.` };
}
