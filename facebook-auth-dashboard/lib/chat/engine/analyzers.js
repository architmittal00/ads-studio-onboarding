// Analyzers: pure functions that turn result rows into findings. They compute, they never fetch and never draw, so each can be tested with plain numbers.

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const pct = (a, b) => (n(a) !== null && n(b) !== null && Number(b) !== 0 ? Math.round(((Number(a) - Number(b)) / Math.abs(Number(b))) * 1000) / 10 : null);

// What "worse" means for each metric a person may claim about ("frequency is rising", "CTR is falling").
const DIRECTION_OF = { up: 1, down: -1 };
export const CLAIM_METRICS = ["frequency", "ctr", "cpm", "roas", "cost_per_purchase", "spend", "purchases", "impressions", "reach", "aov"];

/**
 * Does each stated claim hold? claims: [{ metric, direction: "up"|"down" }]; cur / prev: metric rows of the period asked about and the equal period before it.
 * A claim holds when the metric moved that way by at least 3% (smaller moves are noise). daily: optional [{ date, <metric>... }] to say whether the move is steady.
 */
export function premiseCheck(claims, cur, prev, daily = []) {
  return (claims || []).filter((c) => CLAIM_METRICS.includes(c.metric) && DIRECTION_OF[c.direction]).map((c) => {
    const change = pct(cur?.[c.metric], prev?.[c.metric]);
    const holds = change === null ? null : (change * DIRECTION_OF[c.direction]) >= 3;
    const pts = daily.map((d) => n(d[c.metric])).filter((v) => v !== null);
    const half = Math.floor(pts.length / 2);
    const early = half ? pts.slice(0, half).reduce((a, b) => a + b, 0) / half : null;
    const late = pts.length - half ? pts.slice(half).reduce((a, b) => a + b, 0) / (pts.length - half) : null;
    return { metric: c.metric, claimed: c.direction, holds, now: n(cur?.[c.metric]), before: n(prev?.[c.metric]), change_pct: change, trend_within_period_pct: early && late !== null ? pct(late, early) : null };
  });
}

/** Creative / audience fatigue: frequency up, CTR down, CPM up, each by at least 10%. score 0-3. */
export function fatigueScore(cur, prev) {
  const f = pct(cur?.frequency, prev?.frequency); const c = pct(cur?.ctr, prev?.ctr); const m = pct(cur?.cpm, prev?.cpm);
  const signals = [];
  if (f !== null && f >= 10) signals.push(`frequency up ${f}%`);
  if (c !== null && c <= -10) signals.push(`CTR down ${Math.abs(c)}%`);
  if (m !== null && m >= 10) signals.push(`CPM up ${m}%`);
  return { score: signals.length, signals, frequency_change_pct: f, ctr_change_pct: c, cpm_change_pct: m };
}

// Thresholds of the "decide whether to pause or scale" skill (from the playbooks: scale well above the account average with enough purchases, cut where clearly worse).
export const DECISION_RULES = { minPurchases: 5, minImpressions: 3000, pauseBelowRoasPct: 50, scaleAboveRoasPct: 130, scaleStepPct: [10, 20], reviewAfterHours: 48 };

/**
 * The decision about one item. cur / prev: its metrics now and before; account: the account's metrics now.
 * -> { verdict: "pause" | "refresh" | "keep" | "scale" | "watch" | "not_enough_data", reasons: [...], roas_vs_account_pct, cpa_vs_account_pct, fatigue, volume_ok }
 * pause: ROAS under half the account's with enough purchases. refresh: fatigue (2+ signals) AND not better than the account. keep: at or above the account's
 * ROAS. scale: 130%+ of the account's ROAS with enough purchases and no fatigue. Never decides on too little data.
 */
export function decideEntity(cur, prev, account, rules = DECISION_RULES) {
  const purchases = n(cur?.purchases) || 0; const impressions = n(cur?.impressions) || 0;
  const volumeOk = purchases >= rules.minPurchases && impressions >= rules.minImpressions;
  const fatigue = fatigueScore(cur, prev);
  const roasVs = n(cur?.roas) !== null && n(account?.roas) ? Math.round((Number(cur.roas) / Number(account.roas)) * 100) : null;
  const cpaVs = n(cur?.cost_per_purchase) !== null && n(account?.cost_per_purchase) ? Math.round((Number(cur.cost_per_purchase) / Number(account.cost_per_purchase)) * 100) : null;
  const out = { roas_vs_account_pct: roasVs, cpa_vs_account_pct: cpaVs, fatigue, volume_ok: volumeOk, reasons: [] };
  if (!volumeOk) return { ...out, verdict: "not_enough_data", reasons: [`only ${purchases} purchases and ${impressions.toLocaleString("en-IN")} impressions in the period; the rules need at least ${rules.minPurchases} purchases and ${rules.minImpressions.toLocaleString("en-IN")} impressions`] };
  if (roasVs !== null && roasVs <= rules.pauseBelowRoasPct) return { ...out, verdict: "pause", reasons: [`ROAS is ${roasVs}% of the account's`, ...(cpaVs !== null && cpaVs >= 130 ? [`cost per purchase is ${cpaVs}% of the account's`] : [])] };
  if (fatigue.score >= 2 && (roasVs === null || roasVs < 100)) return { ...out, verdict: "refresh", reasons: [...fatigue.signals, ...(roasVs !== null ? [`ROAS is ${roasVs}% of the account's`] : [])] };
  if (roasVs !== null && roasVs >= rules.scaleAboveRoasPct && fatigue.score < 2) return { ...out, verdict: "scale", reasons: [`ROAS is ${roasVs}% of the account's`, ...(fatigue.score ? [`one fatigue signal: ${fatigue.signals[0]}`] : [])] };
  if (roasVs !== null && roasVs >= 100) return { ...out, verdict: fatigue.score >= 2 ? "watch" : "keep", reasons: [`ROAS is ${roasVs}% of the account's`, ...fatigue.signals] };
  return { ...out, verdict: "watch", reasons: [...(roasVs !== null ? [`ROAS is ${roasVs}% of the account's`] : []), ...fatigue.signals] };
}
