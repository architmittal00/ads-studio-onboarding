import { assumptionsFromTotals } from "../mediaPlan";

// Suggested plan numbers from what the account did the month before the plan month: the eight numbers a person types into a plan (planned cost, CTR, CPC,
// click to LPV, click to ATC, ATC to checkout, checkout to purchase, AOV), worked out from last month's totals the way the Media Plan page does.
// Pure functions; the route fetches the totals.

const iso = (d) => d.toISOString().slice(0, 10);

/** The month before a plan month ("2026-12" -> "2026-11"). */
export function previousMonth(key) {
  const [y, m] = key.split("-").map(Number);
  return iso(new Date(Date.UTC(y, m - 2, 1))).slice(0, 7);
}

/** The days to read for a plan month's suggestion: all of the month before it, or up to yesterday when that month is still running; null when it has no complete day yet. */
export function suggestRange(planMonth, now = new Date(), today = iso(new Date(now.getTime() + 5.5 * 3600 * 1000))) {
  const month = previousMonth(planMonth);
  const [y, m] = month.split("-").map(Number);
  const since = `${month}-01`;
  const end = iso(new Date(Date.UTC(y, m, 0)));
  const yesterday = iso(new Date(new Date(`${today}T00:00:00Z`).getTime() - 86400000));
  if (yesterday < since) return null;
  const until = yesterday < end ? yesterday : end;
  return { month, since, until, partial: until < end };
}

/** The eight numbers from last month's totals ({ spend, impressions, linkClicks, lpv, atc, ic, purchases, revenue }). Anything last month cannot tell is left out. */
export function suggestFromTotals(t) {
  if (!t || !(t.spend > 0) || !(t.linkClicks > 0)) return { empty: true, values: {} };
  const a = assumptionsFromTotals(t);
  const values = { cost: Math.round(t.spend) };
  for (const k of ["ctr", "cpc", "clickToLpv", "clickToAtc", "atcToIc", "icToPur", "aov"]) if (a[k] != null && Number.isFinite(a[k])) values[k] = a[k];
  return { empty: false, values, facts: { spend: t.spend, purchases: t.purchases, roas: t.spend > 0 ? t.revenue / t.spend : null } };
}
