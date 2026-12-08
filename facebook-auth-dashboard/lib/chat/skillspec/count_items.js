// SKILL: how many campaigns / ad sets / ads ("How many ads were live on 8 Dec?", "How many campaigns are active?").
const spec = {
  id: "count_items",
  intent: "count_items", // code-only intent: routed by countFrameFromText
  title: "Count campaigns, ad sets or ads",
  label: "a count question",
  examples: ["How many ads were live on 8 Dec?", "how many total ads were live this day?", "How many campaigns are active?", "how many ad sets ran last week", "How many ads do I have running?"],
  notExamples: ["Which ads were live on 8 Dec?", "How many purchases did I get?", "How many ads did I launch last week?", "How do I count conversions?"],
  needs: { level: "campaigns, ad sets or ads", mode: "delivered (had spend in a period) or active now", period: "dates written, its words, or the day carried from the last answer; else 1 day" },
  plan: ["Count the items", "Write the answer"],
  rules: { liveMeans: "had spend or impressions in the period" },
  answer: {
    widgets: ["kpis"],
    followups: ["Which of them spent the most?", "How does that compare with last week?", "How many of them had no purchases?"],
    brief: "Answer the COUNT asked for in one or two sentences, from the facts (written as {F#}): how many items, and what it counts (an item counts as live on a day when it had spend or impressions that day; 'active now' counts the status at this moment). Name the day or period in plain words and, if the person did not name one, say which was used. Do NOT rank or list items: this is a count, not a top list. If a count of every status is in the facts you may add it in one line. Never present a cap or a list length as a total.",
  },
  actions: { offer: [] },
  checks: ["a count is never the length of a ranked list", "says what counts as live", "says the period"],
};
export default spec;
