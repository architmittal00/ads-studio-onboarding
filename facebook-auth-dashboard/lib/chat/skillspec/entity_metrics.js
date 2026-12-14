// SKILL: The numbers of one campaign, ad set or ad
const spec = {
  id: "entity_metrics",
  intent: "entity_metrics",
  title: "The numbers of one campaign, ad set or ad",
  label: "a question about one item's numbers",
  examples: ["How is the Interest ABO 3 NOV campaign doing?", "what's its CPA?", "how about the ASC+ ABO 26June campaign for last month?"],
  notExamples: ["Which campaign has the best ROAS?", "Should I pause the LAL campaign?", "How many ads are live?"],
  needs: { item: "one campaign, ad set or ad (a name, \"it\", \"the third one\", \"that campaign\"): asked when missing or not unique", period: "dates written, its words, or the last answer's; else 7 days" },
  plan: ["Find the item you mean", "Read its numbers", "Write the answer"],
  rules: { comparison: "the equal period before, and the whole account" },
  answer: {
    widgets: ["kpis"],
    followups: ["Which of its ads is the best?", "How does it compare to the account?", "Show me its trend"],
    brief: "Answer in two or three short sentences: the numbers, how they moved, and what to check or do next about the ONE item named in computed.entity: the asked metrics for the period (default ROAS, spend, purchases and cost per purchase), how they moved against the period before, and the period in plain words. If the question compares with the account, give the account's figure beside it (facts). Never present the account's numbers as the item's, and never mention other campaigns, ad sets or ads. Use only the facts, written as {F#}.",
  },
  actions: { offer: [] },
  checks: ["only this item's numbers", "never the account's numbers as the item's", "says the period", "figures come from the facts"],
};
export default spec;
