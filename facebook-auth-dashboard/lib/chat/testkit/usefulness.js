// Is the answer USEFUL, not only correct? The questions an advertiser really asks, each with what a good answer must hold, and a scorer that flags a thin one.
// Used two ways: scoreAnswer is unit-checked offline (lib/chat/checks.js); the QUESTIONS are run live (see PROJECT_STATUS.md) and every flagged answer is read by a person.
// needs: figures = distinct figures (money, %, x, counts of 3+ digits); compare = against the period before / the account / another item; cause = what drives it;
//        next = a concrete next step; names = campaigns / ads / ad sets named (bold or quoted); words = minimum length.
export const RUBRICS = {
  status: { figures: 6, compare: true, cause: true, next: true, names: 1, words: 90 },
  ranking: { figures: 3, compare: true, cause: false, next: true, names: 1, words: 40 },
  diagnosis: { figures: 4, compare: true, cause: true, next: true, names: 1, words: 90 },
  advice: { figures: 3, compare: false, cause: false, next: true, names: 2, words: 70 },
  creative: { figures: 3, compare: true, cause: false, next: true, names: 1, words: 60 },
  funnel: { figures: 4, compare: true, cause: true, next: true, names: 0, words: 70 },
  lookup: { figures: 2, compare: false, cause: false, next: false, names: 0, words: 15 },
};

export const QUESTIONS = [
  // status
  { id: "status-7", group: "status", q: "How is my account doing over the last 7 days?" },
  { id: "status-30", group: "status", q: "How did we do this month compared to last month?" },
  { id: "status-yesterday", group: "status", q: "How did the account do yesterday?", rubric: "ranking" },
  { id: "status-roas", group: "status", q: "What was my ROAS last week?", rubric: "ranking" },
  { id: "status-spend", group: "status", q: "How much did I spend in the last 14 days and is that normal for us?", rubric: "ranking" },
  // diagnosis
  { id: "why-roas", group: "diagnosis", q: "Why did my ROAS change over the last 7 days?" },
  { id: "why-cpa", group: "diagnosis", q: "Why is my cost per purchase going up?" },
  { id: "why-spend", group: "diagnosis", q: "Why did my spend drop this week?" },
  { id: "why-purchases", group: "diagnosis", q: "Purchases fell this week. What happened?" },
  // ranking and lookups
  { id: "best-campaign", group: "ranking", q: "Which campaign has the best ROAS in the last 7 days?" },
  { id: "worst-adset", group: "ranking", q: "Which ad sets are wasting money right now?" },
  { id: "top-ads", group: "ranking", q: "Show me my top 5 ads by purchases in the last 7 days." },
  { id: "best-placement", group: "ranking", q: "Which placement works best for us?" },
  { id: "best-state", group: "ranking", q: "Which states bring the most revenue?" },
  { id: "best-age", group: "ranking", q: "Which age and gender group converts best?" },
  { id: "landing", group: "ranking", q: "Which landing pages do my ads send traffic to, and which converts best?" },
  // advice
  { id: "scale", group: "advice", q: "What should I scale this week?" },
  { id: "pause", group: "advice", q: "What should I pause?" },
  { id: "budget", group: "advice", q: "Where should I move budget to get more purchases?" },
  { id: "test-next", group: "advice", q: "What should I test next?" },
  // creative
  { id: "fatigue", group: "creative", q: "Which ads are getting tired?" },
  { id: "creative-win", group: "creative", q: "Which creative format is working best, video, static or carousel?" },
  { id: "partnership", group: "creative", q: "How do my partnership ads compare with normal ads?" },
  // funnel
  { id: "funnel", group: "funnel", q: "Where am I losing people between click and purchase?" },
  { id: "cart", group: "funnel", q: "Why are people adding to cart but not buying?" },
  { id: "cvr", group: "funnel", q: "Is my landing page conversion rate healthy?" },
  // setup and assets (lookups, but complete)
  { id: "pixel", group: "lookup", q: "Is my pixel healthy and which events fire the most?" },
  { id: "audiences", group: "lookup", q: "Which of my audiences are big enough to use and which is the best one to try?", rubric: "advice" },
  { id: "balance", group: "lookup", q: "Is my account balance okay?" },
  { id: "changes", group: "lookup", q: "What changed in my account in the last 3 days and did it hurt performance?", rubric: "diagnosis" },
  { id: "rules", group: "lookup", q: "Which of my account health checks are failing and what do I fix first?", rubric: "advice" },
];

// multi-turn chains: the follow-up must keep the thread and still be useful
export const CHAINS = [
  { id: "chain-status", turns: ["How is my account doing over the last 7 days?", "Which campaigns drive that?", "Why did the worst one drop?", "So what should I do about it?", "And compared with last month?"] },
  { id: "chain-ads", turns: ["Show me my top 5 ads by purchases in the last 7 days.", "Which of those has the best ROAS?", "Is it tired yet?", "Should I scale it, and by how much?", "Which audience is it running on?"] },
  { id: "chain-switch", turns: ["Which campaign has the best ROAS in the last 7 days?", "Is my pixel healthy?", "Back to that campaign: what is its cost per purchase?", "And its best ad set?", "What would you change in it?"] },
];

const FIG = /(?:₹|Rs\.?\s?|INR\s?)\s?\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?\s?x\b|\b\d+(?:\.\d+)?\s?%|\b\d[\d,]{2,}\b/g;
const COMPARE = /\b(vs\.?|versus|against|compared|than|up from|down from|from \d|from ₹|previous|prior|before|last week|last month|average|account'?s? (?:roas|average)|▲|▼|[+−-]\d+(?:\.\d+)?%)/i;
const CAUSE = /\b(because|driven|driver|drivers|due to|behind|mostly|mainly|caused|result of|thanks to|pulled|dragged|explains?|explained|reason|as a result|which is why|contributed)\b/i;
const NEXT = /\b(next step|should|consider|check|try|test|scale|pause|raise|cut|move|shift|review|look at|worth|recommend|suggest|start with|i('| wi)ll|let me know|want me to)\b/i;

/** -> { ok, misses: [what is missing], stats } . Flags a thin answer; a person still reads every flagged one. */
export function scoreAnswer(text, need) {
  const t = String(text || "");
  const figs = new Set((t.match(FIG) || []).map((x) => x.replace(/[\s,₹]/g, "").toLowerCase()));
  const names = (t.match(/\*\*[^*\n]{3,}\*\*|`[^`\n]{3,}`|"[^"\n]{3,}"/g) || []).length;
  const words = (t.replace(/[#*`|_>-]/g, " ").match(/\S+/g) || []).length;
  const misses = [];
  if (figs.size < (need.figures || 0)) misses.push(`only ${figs.size} figures, wanted ${need.figures}`);
  if (need.compare && !COMPARE.test(t)) misses.push("no comparison (vs before / vs account)");
  if (need.cause && !CAUSE.test(t)) misses.push("no cause or driver");
  if (need.next && !NEXT.test(t)) misses.push("no next step");
  if (names < (need.names || 0)) misses.push(`names fewer than ${need.names} items`);
  if (words < (need.words || 0)) misses.push(`only ${words} words, wanted ${need.words}`);
  return { ok: misses.length === 0, misses, stats: { figures: figs.size, names, words } };
}
export const rubricFor = (q) => RUBRICS[q.rubric || q.group] || RUBRICS.lookup;
