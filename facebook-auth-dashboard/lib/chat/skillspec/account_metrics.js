// SKILL: the account's own number(s) for a period ("What is the account-level blended cost per purchase and ROAS for 1-7 Dec 2026?", "What was my ROAS last week?").
const spec = {
  id: "account_metrics",
  intent: "account_metrics", // code-only intent: routed by accountScalarFrame
  title: "The account's own numbers for a period",
  label: "a question about the account's numbers",
  examples: [
    "What is the account-level blended cost per purchase and ROAS for 1-7 Dec 2026?",
    "What was my ROAS last week?",
    "How much did I spend in total over the last 14 days?",
  ],
  notExamples: ["Which campaign has the best ROAS?", "Why did my ROAS drop?", "What does ROAS mean?", "Show my top 5 ad sets by spend"],
  needs: { metrics: "1-4 metrics of the registry", period: "dates written in the question, else its words, else 7 days" },
  plan: ["Read the account's numbers for the period", "Compare with the period before", "Write the answer"],
  rules: { maxMetrics: 4, comparison: "the equal period before" },
  answer: {
    widgets: ["kpis"],
    followups: ["Which campaigns drive that?", "How does that compare with last month?", "Why did it change?"],
    brief: "Answer with the account's own number(s) the person asked for, in two or three short sentences: the numbers, how they moved, and what to check or do next: each asked metric's value for the period and how it moved against the equal period before (use the facts, written as {F#}). Name the period in plain words. The tiles above the text already show the numbers, so do NOT write a table or list; add one short line of interpretation only if the movement is notable (for example cost per purchase and ROAS moving in opposite directions). Never list or rank campaigns, ad sets or ads, and never use a single campaign's figure as the account's.",
  },
  actions: { offer: [] },
  checks: ["only the asked metrics are shown", "the card is the account's figure, never a campaign's", "figures come from the facts"],
};
export default spec;
