// SKILL: rank the items INSIDE one campaign or ad set by any ranking metric (including derived ratios such as cart-to-purchase).
const spec = {
  id: "rank_in_scope",
  intent: "ranked_scope",
  title: "Rank the items inside one campaign or ad set",
  label: "a ranking inside one campaign or ad set",
  examples: [
    "Which creatives inside the LAL CBO 21 October campaign have the worst cart-to-purchase rate?",
    "Which ads inside the Interest ABO 3 NOV campaign have the worst cart-to-purchase rate?",
    "Which ad sets in the Interest ABO campaign have the best ROAS?",
  ],
  notExamples: ["Which ads have the worst cart-to-purchase rate?", "Which campaign has the best ROAS?"],
  needs: { scope: "one campaign or ad set found by name (ask when missing or ambiguous)", level: "ads or ad sets inside it", metric: "any ranking metric of the registry", period: "from the question's words, else 14 days" },
  plan: ["Find the campaign or ad set you mean", "Read every item inside it", "Rank them against the whole scope", "Write the answer"],
  // volume rules live in lib/chat/resultset.js (carts: max(30, 2% of the scope's carts); other rates: 1% of spend)
  rules: { cartFloor: { min: 30, shareOfScopeCarts: 0.02 }, spendFloorShare: 0.01 },
  answer: {
    widgets: ["bars", "table"],
    followups: ["What do the worst ones have in common?", "Which of these should I pause or fix first?", "How does this compare with the previous period?"],
    brief: "Answer the ranking asked for, about ONLY the items inside the scope in computed.scope. Lead with the item at the top of the ranking (its value, how far it is from the whole scope's baseline in computed.ranking, and for a cart-to-purchase ranking the purchases it is missing), then the next ones in the order they are ranked in the data. Say in one line which volume rule left small items out (computed.ranking.volume_rule). Do NOT write any table or list of every row: the chart and table are drawn from the data, so refer to items by name and number only. Explain what is likely behind the pattern only from what the data shows, and end with what to check or do first. If the ranking is short, say how many items the scope has.",
  },
  actions: { offer: ["pause", "budget_step"] },
  checks: ["only items inside the scope", "the table and chart come from the ranking", "figures come from the facts", "a short ranking says how many items the scope has"],
};
export default spec;
