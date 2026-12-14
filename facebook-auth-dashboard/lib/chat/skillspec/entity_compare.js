// SKILL: Two items against each other
const spec = {
  id: "entity_compare",
  intent: "entity_compare",
  title: "Two items against each other",
  label: "a comparison of two items",
  examples: ["What's the CPA of the LAL CBO 21 September campaign vs the Interest ABO 3 NOV campaign?", "compare the ASC+ ABO 26June campaign and the Interest ABO 3 NOV campaign on ROAS"],
  notExamples: ["Which campaign has the best ROAS?", "How is the Interest ABO 3 NOV campaign doing?"],
  needs: { item: "one campaign, ad set or ad (a name, \"it\", \"the third one\", \"that campaign\"): asked when missing or not unique", period: "dates written, its words, or the last answer's; else 7 days" },
  plan: ["Find both items", "Read their numbers", "Compare them"],
  rules: { comparison: "the equal period before, and the whole account" },
  answer: {
    widgets: [],
    followups: ["Which one should I scale?", "Show me their trend", "How do they compare on ROAS?"],
    brief: "Compare the TWO items named in computed.compare on the asked metrics (default ROAS, cost per purchase and spend), in two or three short sentences: the numbers, how they moved, and what to check or do next: which is better on each, with both figures (use the facts, written as {F#}), and the period in plain words. Do not discuss any other item.",
  },
  actions: { offer: [] },
  checks: ["only this item's numbers", "never the account's numbers as the item's", "says the period", "figures come from the facts"],
};
export default spec;
