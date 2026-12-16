import { graphGetInsights } from "../facebookGraph";
import { pickPurchaseCount, pickPurchaseValue } from "../metrics";
import { ADD_TO_CART_TYPES, INITIATE_CHECKOUT_TYPES, pickAnyActionValue } from "../insightsMetrics";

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
