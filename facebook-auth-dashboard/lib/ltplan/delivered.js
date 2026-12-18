import { graphGetInsights } from "../facebookGraph";
import { pickPurchaseCount, pickPurchaseValue } from "../metrics";
import { ADD_TO_CART_TYPES, INITIATE_CHECKOUT_TYPES, pickAnyActionValue } from "../insightsMetrics";
import { funnelTag } from "./metrics";

/**
 * What an ad account delivered between two dates (the whole account, all campaigns): spend, impressions, link clicks, landing page views,
 * add to carts, checkouts, purchases and purchase value. Link clicks and landing page views, not "all clicks", as the Media Plan page does.
 */
export async function fetchDelivered(accountId, token, since, until) {
  const json = await graphGetInsights(`/${accountId}/insights`, token, {
    fields: "spend,impressions,inline_link_clicks,actions,action_values",
    time_range: { since, until },
  });
  const r = (json.data || [])[0];
  return {
    spend: parseFloat(r?.spend || 0), impressions: parseFloat(r?.impressions || 0), linkClicks: parseFloat(r?.inline_link_clicks || 0),
    lpv: pickAnyActionValue(r?.actions, ["landing_page_view"]), atc: pickAnyActionValue(r?.actions, ADD_TO_CART_TYPES),
    ic: pickAnyActionValue(r?.actions, INITIATE_CHECKOUT_TYPES), purchases: pickPurchaseCount(r?.actions), revenue: pickPurchaseValue(r?.action_values),
  };
}

const PAYMENT_TYPES = ["omni_add_payment_info", "add_payment_info", "offsite_conversion.fb_pixel_add_payment_info"];
const rowTotals = (r) => ({
  spend: parseFloat(r?.spend || 0), impressions: parseFloat(r?.impressions || 0), linkClicks: parseFloat(r?.inline_link_clicks || 0),
  lpv: pickAnyActionValue(r?.actions, ["landing_page_view"]), atc: pickAnyActionValue(r?.actions, ADD_TO_CART_TYPES),
  ic: pickAnyActionValue(r?.actions, INITIATE_CHECKOUT_TYPES), purchases: pickPurchaseCount(r?.actions), revenue: pickPurchaseValue(r?.action_values),
  addPayment: pickAnyActionValue(r?.actions, PAYMENT_TYPES),
});
export const zeroTotals = () => ({ spend: 0, impressions: 0, linkClicks: 0, lpv: 0, atc: 0, ic: 0, purchases: 0, revenue: 0, addPayment: 0 });
export function addInto(t, r) { for (const k of Object.keys(t)) t[k] += r[k] || 0; return t; }

/** Which bucket a campaign belongs to, by its name: "tof" / "mof" when those letters stand alone in it (TOF_Reach, SR_MOF_Retarget), else "conversion". */
export const bucketOf = (campaignName) => funnelTag(campaignName) || "conversion";

/**
 * Delivered numbers split by campaign name: { conversion, tof, mof } (each a totals object like fetchDelivered's, plus addPayment), and with `daily` also
 * `daily: [{ date, ...totals }]` for the conversion campaigns (every campaign without TOF / MOF in its name), one row per day that had delivery.
 */
export async function fetchDeliveredBuckets(accountId, token, since, until, { daily = false } = {}) {
  const json = await graphGetInsights(`/${accountId}/insights`, token, {
    level: "campaign", fields: "campaign_name,spend,impressions,inline_link_clicks,actions,action_values", time_range: { since, until }, limit: 500,
    ...(daily ? { time_increment: 1 } : {}),
  });
  return bucketRows(json.data || [], daily);
}
/** The rows of a campaign-level insights call (one per campaign, or per campaign and day) into the buckets. Pure, for the tests. */
export function bucketRows(rows, daily = false) {
  const out = { conversion: zeroTotals(), tof: zeroTotals(), mof: zeroTotals() };
  const byDay = new Map();
  for (const r of rows) {
    const b = bucketOf(r.campaign_name);
    const t = rowTotals(r);
    addInto(out[b], t);
    if (daily && b === "conversion" && r.date_start) addInto(byDay.get(r.date_start) || byDay.set(r.date_start, zeroTotals()).get(r.date_start), t);
  }
  if (daily) out.daily = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, t]) => ({ date, ...t }));
  return out;
}
