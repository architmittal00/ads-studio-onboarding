// SKILL: What was said earlier in the conversation
const spec = {
  id: "recall",
  intent: "recall",
  title: "What was said earlier in the conversation",
  label: "a question about the conversation so far",
  examples: ["what was the ROAS again?", "what did I ask first?", "what did you tell me about the LAL campaign earlier?"],
  notExamples: ["What was my ROAS last week?", "what does ROAS mean?"],
  needs: {},
  plan: ["Look back at the conversation", "Write the answer"],
  rules: {},
  answer: {
    widgets: [],
    followups: ["Show me that again with the numbers", "Compare it with now"],
    brief: "Answer from the conversation so far, using only the facts (the earlier questions, answers and figures, written as {F#}): quote the earlier figure or question the person asks about, and say which earlier question it came from. If nothing matches, say so plainly. No new data, no new numbers.",
  },
  actions: { offer: [] },
  checks: ["figures come from the facts"],
};
export default spec;
