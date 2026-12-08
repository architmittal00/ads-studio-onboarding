// SKILL: should I pause, keep or scale THIS campaign / ad set / ad?
// One file holds everything the skill is: when it applies, what it needs, the plan the person sees, the rules (change them here), what the answer shows and says,
// the actions it may offer, and example questions that are run as tests. The runner (lib/chat/engine/workflows.js `entityDecision`) reads the steps in code;
// everything a person would want to tune is in this file.
const spec = {
  id: "decide_pause_or_scale",
  intent: "entity_decision", // the code-only intent this skill owns
  title: "Decide whether to pause, keep or scale one item",
  label: "a decision about one item",
  examples: [
    "Should I pause prs_Jackets_pre_ces_CAT_cee_3Nov given its frequency is rising and CTR is falling?",
    "should I scale the LAL CBO campaign",
    "Should I stop the Interest ABO 3 NOV ad set?",
  ],
  notExamples: ["Which ads have the highest ROAS?", "What does frequency mean?"],
  needs: { entity: "one campaign, ad set or ad found by name at any level (ask when missing or ambiguous)", period: "from the question's words, else 14 days", claims: "metric moves the person states, checked not assumed" },
  plan: ["Find the item you mean", "Read how it did now and before", "Check what you said about it", "Apply the pause / keep / scale rules"],
  // the rules: pause below half the account's ROAS, scale above 130% with no fatigue, never decide on too little data; scale steps 10-20% with 48 hours between
  rules: { minPurchases: 5, minImpressions: 3000, pauseBelowRoasPct: 50, scaleAboveRoasPct: 130, scaleStepPct: [10, 20], reviewAfterHours: 48 },
  answer: {
    widgets: ["trend"],
    followups: ["What should I test instead?", "How are the other ads in its ad set doing?", "What is the trend over the last 30 days?"],
    brief: "Answer the decision about THE ONE item in computed.entity, in the first sentence: pause, keep, refresh the creative, scale, watch, or not enough data (computed.decision.verdict and its reasons; never contradict the verdict, and never decide on too little data). Then say whether each claim the person made holds, using computed.decision.claims_checked with the numbers (now against before; if a claim does not hold, say so plainly, that is the most useful thing you can tell them). Then the key numbers of THIS item against the account (computed.decision.now / before / account), and what would change the decision and when to review again (computed.decision.rules.review_after_hours). Never describe other campaigns, ad sets or ads, and never use account numbers as this item's. If you recommend a pause, add an action with do {type: pause, level, name: the exact name in computed.entity}; for a budget step use raise_budget or cut_budget with pct inside computed.decision.rules.scale_step_pct; for a refresh say what to test next without a do.",
  },
  actions: { offer: ["pause", "budget_step"], maxBudgetStepPct: 50 },
  checks: ["headline names the resolved item", "every figure comes from the facts", "a verdict is never given on too little data", "no account-wide widgets"],
};
export default spec;
