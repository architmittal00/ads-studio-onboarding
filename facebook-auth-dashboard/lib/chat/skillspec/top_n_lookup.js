// SKILL: a plain ranking across the account ("top 5 ad sets by spend", "which campaign has the best ROAS", "which ad set drove the most reach").
// Items are ranked in code from a result set; campaigns are read in full, ad sets and ads as the 300 biggest spenders with the covered share of spend reported.
const spec = {
  id: "top_n_lookup",
  intent: "performance_lookup",
  title: "Rank campaigns, ad sets or ads across the account",
  label: "a ranking question",
  examples: ["Show me my top 5 ad sets by spend in the last 14 days", "Which ad set drove the most reach?", "Which campaign has the best ROAS?"],
  notExamples: ["Should I pause the LAL campaign?", "Why did my ROAS drop?"],
  needs: { level: "campaigns, ad sets or ads", metric: "any ranking metric of the registry", period: "from the question, else 7 days" },
  plan: ["Pull the numbers asked for", "Rank them", "Write the answer"],
  rules: { listedAdSetsAndAds: 300, volumeFloor: "carts: max(30, 2% of the carts); other rates: 1% of spend" },
  answer: {
    widgets: ["bars", "table"],
    followups: ["How does that compare with the previous period?", "Which of these should I scale?", "Why is the top one performing best?"],
    brief: "Answer the lookup directly from the ranking in the data: lead with the item at the top (its value, and how far it is from the whole-account figure in computed.ranking when there is one), then name the next ones in the order they are ranked, using the figures in facts_you_may_quote. Do NOT write a table or a list of every row: the chart and table are drawn from the data. Say in one line which volume rule left small items out (computed.ranking.volume_rule) when items were left out, and, when the gaps say the listed items cover only part of the account's spend, say so. Add one or two sentences of interpretation only if the data shows something notable. Nothing more. If the ranking came from a breakdown (by placement, age, region or device) the chart and table are drawn from that data too: describe the top segments in words.",
  },
  actions: { offer: [] },
  checks: ["the ranking is by the metric asked", "figures come from the facts", "the chart and table come from the ranking"],
};
export default spec;
