// SKILL: How one metric moved over a period
const spec = {
  id: "metric_trend",
  intent: "metric_trend",
  title: "How one metric moved over a period",
  label: "a trend question",
  examples: ["How has my ROAS trended over the last 30 days?", "Show CTR day by day for the Interest ABO 3 NOV campaign last 14 days"],
  notExamples: ["What is my ROAS?", "Why did my ROAS drop?"],
  needs: {},
  plan: ["Read the metric day by day", "Find the best and weakest point", "Write the answer"],
  rules: {},
  answer: {
    widgets: ["trend"],
    followups: ["What about spend?", "Which week was the best?", "Show it for a campaign"],
    brief: "Say how the metric moved: where it started, where it ended, the change in %, and the best and weakest point, in two or three short sentences, using the facts (written as {F#}). Name the period and whether it is the whole account or one item. Do not write a table; the chart is drawn from the data.",
  },
  actions: { offer: [] },
  checks: ["figures come from the facts"],
};
export default spec;
