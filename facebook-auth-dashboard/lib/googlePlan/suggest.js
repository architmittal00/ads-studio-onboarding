// "Fill from last month": plan numbers per ad unit worked out from what the Google Ads account delivered the month before.
import { derive, kindForUnit } from "./metrics";

const r2 = (v) => Math.round(v * 100) / 100;

/** byAdUnit: [{ adUnit, type, cost, impressions, clicks, conversions, value }] -> [{ kind, labels, values }] (typed numbers only; the page works out the rest). */
export function suggestLines(byAdUnit) {
  const out = [];
  for (const u of byAdUnit || []) {
    if (!(u.cost > 0) || !(u.impressions > 0)) continue;
    const kind = kindForUnit(u.adUnit);
    const labels = { adUnit: u.adUnit, platform: u.type };
    if (kind === "video") out.push({ kind, labels, values: { cost: Math.round(u.cost), impressions: Math.round(u.impressions), ctr: u.clicks / u.impressions } });
    else if (u.clicks > 0) out.push({ kind, labels, values: { cost: Math.round(u.cost), cpc: r2(u.cost / u.clicks), ctr: u.clicks / u.impressions, ...(u.conversions > 0 && u.value > 0 ? { aov: r2(u.value / u.conversions) } : {}), ...(u.value > 0 ? { roas: r2(u.value / u.cost) } : {}) } });
  }
  return out.map((l) => ({ ...l, values: { ...l.values, ...Object.fromEntries(Object.entries(derive(l.kind, l.values)).filter(([, v]) => v != null)) } }));
}
