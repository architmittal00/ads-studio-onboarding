// SKILL: a question ABOUT the previous answer ("what period did you consider?", "what is the gap?", "I didn't get it, explain").
// Answered from the record of how the previous answer was built (period, defaults, tools, limits, facts), with no new data.
const spec = {
  id: "explain_previous",
  intent: "explain_previous", // code-only intent: routed by metaQuestion when there is a previous answer
  title: "Explain the previous answer",
  label: "a question about the previous answer",
  examples: ["what is the period you have considered here?", "sum of ads you showed isn't even 100. What is the gap then?", "can you explain i didn't get it", "how did you calculate that?", "why only 120 ads?"],
  notExamples: ["What does ROAS mean?", "explain CPM", "Which campaign has the best ROAS?"],
  needs: { previous: "the record of the previous answer (period, defaults, tools, limits, facts)" },
  plan: ["Look at what the last answer was built from", "Explain it plainly"],
  rules: { newData: "never" },
  answer: {
    widgets: [],
    followups: ["Show me the same for a different period", "Which ads are not in that count?", "Can you show the breakdown behind that number?"],
    brief: "Explain how the PREVIOUS answer was built, in plain words, answering exactly what the person asked about it (the period it covered, which items it looked at, how a number was counted, why totals do not add up, or the whole answer again more simply). Use only computed.previous_answer and the facts (written as {F#}). Say the period plainly, and when it was a default (computed.previous_answer.defaults), say it was a default because no period was named and offer to change it. Say any limits plainly (a list capped at a number of items is NOT a total; items that could not be traced; pages or items not shown). If the person says numbers do not add up, reconcile them step by step with the facts: the parts shown + the parts not shown + the parts that could not be placed = the whole. Do not use analogies, do not introduce new numbers or new data, do not answer a different question. If the previous answer cannot explain what was asked, say what it does not record.",
  },
  actions: { offer: [] },
  checks: ["states the period", "says whether it was a default", "reconciles totals with the facts", "no new numbers"],
};
export default spec;
