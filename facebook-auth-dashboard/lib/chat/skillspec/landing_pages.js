// SKILL: the pages (web addresses) the ads send people to ("Where do my ads land?", "Which landing page gets the most spend?", "Which URLs do my ads point to?").
// Not the placements the ads appear in (that is a breakdown by placement).
const spec = {
  id: "landing_pages",
  intent: "landing_pages", // code-only intent: routed by landingFrameFromText
  title: "The pages the ads send traffic to",
  label: "a question about landing pages",
  examples: ["where does my most ads land on?", "Which landing pages do my ads send traffic to?", "Which landing page gets the most spend?", "What URLs do my campaigns point to?"],
  notExamples: ["Which placement do my ads show in most?", "Audit my landing page", "Why is my landing page converting badly?", "What does landing page mean?"],
  needs: { period: "from the question's words, else 30 days", rankBy: "spend by default; ads, purchases or ROAS when the question says most ads / purchases / best return" },
  plan: ["Find the pages your ads send traffic to", "Group the ads by page", "Write the answer"],
  rules: { adsRead: 200, minSpendShareForRoasRanking: 0.02 },
  answer: {
    widgets: ["bars", "table"],
    followups: ["Which of these pages converts best?", "Can you review the top page for conversion?", "Which campaigns send traffic to the top page?"],
    brief: "Say which page or pages the ads send people to, from the data: lead with the page at the top of the ranking (its address, how many ads send traffic to it, its spend and share of the traced spend, and its purchases and ROAS), then the next pages in the order ranked, using the figures in facts_you_may_quote. Make clear what 'most' was measured by (the ranking basis in computed.landing). Say how much of the spend could be traced to a page and that catalog ads have no single page (computed.landing.coverage). Do NOT write a table: the chart and table are drawn from the data. Do not talk about placements. If the person may want a page reviewed, offer it as a follow-up. If no page could be found, say so and ask for their website address.",
  },
  actions: { offer: [] },
  checks: ["pages, not placements", "says what share of the spend could be traced", "figures come from the facts"],
};
export default spec;
