// The metrics a new Custom Views tab starts with, in this order. Only for a view the person hasn't set up: a saved view
// keeps whatever metrics they chose for it.
export const DEFAULT_VIEW_METRIC_KEYS = [
  "impressions", "clicks", "ctr", "cpc", "cpm", "spend",
  "purchases", "roas", "revenue", "cost_per_purchase", "aov",
  "landing_page_views", "add_to_cart", "initiate_checkout", "add_payment_info",
  "lpv_rate", "cart_rate", "atc_to_ic_rate", "ic_rate", "ic_to_pi_rate", "ic_to_purchase_rate", "pi_to_purchase_rate", "cvr_rate",
];
