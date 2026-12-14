import { hostOf } from "../tools";

// What a data step is doing, in words, from its real arguments. This is what the person sees while the answer is being prepared, so it
// must say what is actually being fetched (not a canned list for the kind of question).
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso) => { const [, m, d] = String(iso).split("-"); return `${Number(d)} ${MONTHS[Number(m) - 1] || ""}`; };
const span = (a) => (a.since && a.until ? `${day(a.since)}–${day(a.until)}` : a.last_n_days ? `the last ${a.last_n_days} days` : "the last 7 days");
const words = (s) => String(s || "").replace(/_/g, " ");

export function describe(name, a = {}) {
  switch (name) {
    case "compare_periods": return `Comparing ${span(a)} with the period before it${a.breakdown && a.breakdown !== "none" ? `, by ${words(a.breakdown)}` : ""} (${a.level || "campaign"}s)`;
    case "get_performance": return a.daily ? `Plotting the account day by day, ${span(a)}` : `Ranking ${a.level || "campaign"}s by ${words(a.sort_by || "spend")}, ${span(a)}${a.breakdown && a.breakdown !== "none" ? `, by ${words(a.breakdown)}` : ""}`;
    case "get_account_metrics": return `Reading the account\'s own numbers, ${span(a)}`;
    case "rank_entities": return `Ranking the ${({ campaign: "campaigns", adset: "ad sets", ad: "ads" })[a.level] || "items"} inside the scope by ${words(a.metric)}, ${span(a)}`;
    case "get_cart_leak": return `Checking which cohorts add to cart but do not buy, ${span(a)}`;
    case "get_funnel": return `Walking the conversion funnel, ${span(a)}${a.split_by && a.split_by !== "none" ? `, split by ${a.split_by}` : ""}`;
    case "get_segment_trend": return `Following ${(a.segments && a.segments.length ? a.segments.join(" and ") : "the biggest " + words(a.dimension) + "s")} over ${span(a)}, ${a.bucket === "day" ? "day" : "week"} by ${a.bucket === "day" ? "day" : "week"}`;
    case "get_breakdown": return `Splitting ${span(a)} by ${words(a.dimension)}${a.compare === false ? "" : " and comparing with the period before"}`;
    case "query_insights": { const t = a.time || {}; const where = t.since && t.until ? `${day(t.since)}–${day(t.until)}` : `the last ${t.last_n_days || 7} days`; return `Querying ${(a.metrics || []).map(words).join(", ")} at ${a.level || "account"} level${a.breakdown && a.breakdown !== "none" ? `, by ${words(a.breakdown)}` : ""}, ${where}${t.increment && t.increment !== "none" ? `, ${t.increment} by ${t.increment}` : ""}${a.compare_previous ? ", against the period before" : ""}`; }
    case "get_heatmap": return `Filling a ${a.kind === "age_gender" ? "age by gender" : a.kind === "weekday_week" ? "weekday by week" : "day by hour"} grid of ${words(a.metric || "purchases")}, ${span(a)}`;
    case "get_creatives": return `Pulling your ads with their pictures, ranked by ${words(a.sort_by || "spend")}, ${span(a)}`;
    case "get_changes": return `Reading the edits people made in the account, ${a.since && a.until ? `${day(a.since)}–${day(a.until)}` : `last ${a.last_n_days || 7} days`}`;
    case "get_landing_pages": return "Finding the pages your ads send traffic to";
    case "get_audience_split": return "Splitting retargeting and prospecting";
    case "get_format_breakdown": return "Comparing creative formats";
    case "read_landing_page": return `Reading the text of ${hostOf(a.url) || "the page"}`;
    case "review_page_visually": return `Opening ${hostOf(a.url) || "the page"}, taking phone and desktop screenshots and reviewing them`;
    case "list_entities": if (a.ids || a.names) return `Looking up the ${words(a.level || "campaign")}s you mean (their campaign, status, budget and launch date)`;
      if (a.created_since) return `Listing the ${words(a.level || "campaign")}s created since ${day(a.created_since)}, with the day each was launched`;
      return `Listing ${a.level || "campaign"}s with their budgets and status`;
    default: return "Working…";
  }
}
