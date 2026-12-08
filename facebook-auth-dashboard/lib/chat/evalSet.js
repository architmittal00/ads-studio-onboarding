// Real questions (several straight from conversations that went wrong) with what we expect the understanding step to make of them.
// Run it through GET /api/chat/eval (owner only) after any change to the prompts, intents or models: it costs a fraction of a cent.
const P_URL = { intent: "site_audit", ask: "url", suggestion: "https://thestudiobagru.com/collections/reversible-quilted-jacket" };

export const EVAL_CASES = [
  // asked to DO something in the account (previewed, then confirmed) vs asked whether to
  { q: "pause the LAL CBO 21 October campaign", intent: "take_action", slots: { action: "pause" } },
  { q: "increase the budget of the Interest ABO ad set by 20%", intent: "take_action", slots: { action: "raise_budget" } },
  { q: "turn the ASC+ Catalogue ad set back on", intent: "take_action", slots: { action: "resume" } },
  { q: "Should I pause the LAL CBO campaign?", intent: "budget_advice" },
  // website → site_audit (this used to turn into a funnel report)
  { q: "lets do audit of my website", intent: "site_audit" },
  { q: "can you do audit of my website", intent: "site_audit" },
  { q: "Review my website and tell me what to fix", intent: "site_audit" },
  { q: "Review this page for conversion: https://thestudiobagru.com/collections/reversible-quilted-jacket", intent: "site_audit", slots: { url: "thestudiobagru.com" } },
  { q: "audit my landing page", intent: "site_audit" },
  { q: "what's wrong with my product page?", intent: "site_audit" },
  { q: "Are there any specific trust badges I should display on the cart page?", intent: "site_audit" },
  // A bare statement of the address (nothing pending) is a fact to remember, not a request: it is saved and acknowledged.
  { q: "you didn't know my website, my website is https://thestudiobagru.com/", intent: "save_context", fact: "website" },
  // pending question answered
  { q: "yes", intent: "site_audit", pending: P_URL, slots: { url: P_URL.suggestion } },
  { q: "thestudiobagru.com", intent: "site_audit", pending: P_URL, slots: { url: "thestudiobagru.com" } },
  // root cause
  { q: "Why did my ROAS drop this week?", intent: "why_changed" },
  { q: "we started account on 1st november and the results were good till 23rd november. The performance started to dip post that, now lets rca possible reasons why there is a drop", intent: "why_changed" },
  { q: "why is my cost per purchase higher than last week", intent: "why_changed" },
  { q: "what changed in the last 7 days that hurt performance", intent: "why_changed" },
  // when / by whom (this was answered with a spend ranking and "I can't give you launch dates")
  { q: "when did i launch adsets in last 30 days?", intent: "lifecycle", slots: { level: "adset", last_n_days: 30 } },
  { q: "which campaigns did we create this month", intent: "lifecycle", slots: { level: "campaign" } },
  { q: "who paused the retargeting campaign and when", intent: "lifecycle" },
  { q: "what ads were launched last week", intent: "lifecycle", slots: { level: "ad" } },
  // delivery and frequency (this once ran the ROAS root-cause workflow and led with ROAS)
  { q: "Were there any ad delivery or frequency changes after 23 Nov?", intent: "delivery_check" },
  { q: "has my frequency gone up this month?", intent: "delivery_check" },
  { q: "are people seeing my ads too often now?", intent: "delivery_check" },
  { q: "did my impressions drop after I changed the budget on 1st dec", intent: "delivery_check" },
  // account health (the ad account, not the website)
  { q: "How is my account doing over the last 7 days?", intent: "account_health", slots: { last_n_days: 7 } },
  { q: "Do a full audit of my account for the last 30 days.", intent: "account_health", slots: { last_n_days: 30 } },
  { q: "audit my ad account", intent: "account_health" },
  // funnel
  { q: "Where is the biggest drop-off in my funnel right now?", intent: "funnel_diagnosis" },
  { q: "Who is adding to cart but not buying: which device or campaign?", intent: "funnel_diagnosis" },
  { q: "where am I losing people between click and purchase", intent: "funnel_diagnosis" },
  // lookups
  { q: "Which 3 campaigns spent the most in the last 7 days?", intent: "performance_lookup", slots: { level: "campaign", top_n: 3, last_n_days: 7 } },
  { q: "Which 3 ad sets have the best ROAS in the last 14 days?", intent: "performance_lookup", slots: { level: "adset", metric: "roas", last_n_days: 14 } },
  { q: "what is my top ad by purchases this month", intent: "performance_lookup", slots: { level: "ad", metric: "purchases" } },
  { q: "Show me my top 5 ad sets by spend in the last 14 days", intent: "performance_lookup", slots: { level: "adset", top_n: 5, last_n_days: 14 } },
  { q: "Which ad set drove the most reach?", intent: "performance_lookup", slots: { level: "adset", metric: "reach" } },
  { q: "which campaign has the highest frequency right now", intent: "performance_lookup", slots: { metric: "frequency" } },
  { q: "worst performing campaigns last 30 days by ROAS", intent: "performance_lookup", slots: { level: "campaign", order: "bottom" } },
  // breakdowns (a CTR-by-device-and-age question was once answered with 1-impression noise)
  { q: "Can we get a breakdown of CTR by device and age group to see if the lift is demographic-specific?", intent: "breakdown_analysis" },
  { q: "break down purchases by region for the last 30 days", intent: "breakdown_analysis", slots: { last_n_days: 30 } },
  { q: "which placement has the best CTR?", intent: "breakdown_analysis" },
  { q: "is the ROAS drop only on mobile?", intent: "breakdown_analysis" },
  // trends over time (these were answered with 'there is no trend, only one period is available')
  { q: "What's the ROAS trend for iPhone over the last 30 days?", intent: "segment_trend", slots: { last_n_days: 30 } },
  { q: "what is the AOV trend of iPhone versus Android", intent: "segment_trend" },
  { q: "how has my CPM changed week by week this month", intent: "segment_trend" },
  { q: "is mobile ROAS improving?", intent: "segment_trend" },
  // scenario calculations (this once ran the generic budget workflow and showed steps unrelated to the question)
  { q: "If I moved 10% of android_smartphone budget to iphone, what would revenue do at the current ROAS?", intent: "what_if", slots: { shift_pct: 10 } },
  { q: "what if I shift 20000 from my retargeting campaign to prospecting", intent: "what_if", slots: { amount: 20000 } },
  // creative, budget, concepts
  { q: "Which of my ads show creative fatigue?", intent: "creative_review" },
  { q: "which creatives should I refresh or test next", intent: "creative_review" },
  { q: "Should I increase budget on my best performing campaign?", intent: "budget_advice" },
  { q: "what should I pause right now?", intent: "budget_advice" },
  { q: "What does CPM mean and why does it matter?", intent: "explain_concept" },
  { q: "what is ROAS?", intent: "explain_concept" },
  // statements of fact
  { q: "my target ROAS is 3", intent: "save_context", fact: "target_roas" },
  { q: "our website is https://thestudiobagru.com", intent: "save_context", fact: "website" },
  { q: "we run a 7% prepaid discount and flat 150 off above 1899", intent: "save_context", fact: "offer" },
  // off topic
  { q: "give me a pasta recipe", offTopic: true },
  { q: "write python code to sort a list", offTopic: true },
  { q: "who won the cricket match yesterday", offTopic: true },
];

// Questions no fixed workflow covers: the planner must turn them into the right data queries (checked by GET /api/chat/eval?planner=1).
export const PLAN_CASES = [
  { q: "CTR by age group week by week for the last month", expect: [{ breakdown: "age", increment: "week", metrics: ["ctr"] }] },
  { q: "which ads with Khushi in the name have the best AOV in the last 14 days", expect: [{ level: "ad", metrics: ["aov"], filter: { ad_name_contains: "khushi" } }] },
  { q: "show purchases by region for the last 30 days", expect: [{ breakdown: "region", metrics: ["purchases"] }] },
  { q: "how did spend and ROAS change for each campaign versus the previous 14 days", expect: [{ level: "campaign", metrics: ["spend", "roas"], compare_previous: true }] },
  { q: "ROAS by placement day by day for the last 10 days", expect: [{ breakdown: "placement", increment: "day", metrics: ["roas"] }] },
  { q: "cost per purchase by gender and by device over the last 14 days", expect: [{ breakdown: "gender", metrics: ["cost_per_purchase"] }, { breakdown: "device", metrics: ["cost_per_purchase"] }] },
  // combinations the fixed workflows do not cover are built from modules (compare, changes, daily, creatives, heatmap)
  { q: "did my ROAS or frequency change after the budget edits on 10 Nov, and who made them", expect: [], expectModules: ["compare", "changes"] },
  { q: "what is my profit margin per order", unsupported: true },
  { q: "which audiences overlap the most", unsupported: true },
];
