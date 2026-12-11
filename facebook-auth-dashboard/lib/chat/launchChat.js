// Hints, not routes: cheap checks that a message PROBABLY concerns the account's setup, so it goes to the operator (lib/chat/operator.js) without first asking the
// classifier. The operator is a model with tools and hands the message back (hand_off) when it is not about the setup, so a wrong hint costs one model call and
// never a wrong answer.
const START = /\b(launch|create|set ?up|build|make|start|run)\b[^?.!]{0,60}\b(campaigns?|ad ?sets?)\b/i;
const QUESTION = /^\W*(when|what|which|who|why|how|where|show|list|compare|did|do|does|is|are|was|were)\b/i;
const LAUNCH_WORDS = /\b(cbo|abo|daily budget|lifetime budget|ad ?sets?|ad ?sense|campaigns?|ambience|ambiance|custom audience|lookalike|paused state)\b/i;

/** A message that asks to launch / build a campaign (not a question about one that was launched). Voice typing turns "campaign" into "ambience", so launch vocabulary counts too. */
export const launchFromText = (m) => {
  const q = String(m || "").trim();
  if (q.length < 9 || QUESTION.test(q) || /\b(launched|created|built)\b/i.test(q)) return false;
  return START.test(q) || (/\b(launch|create|set ?up|build|make)\b/i.test(q) && LAUNCH_WORDS.test(q));
};

/** A message that mentions the account's audiences (not how they perform: that is a reporting question). */
export const audienceMention = (m) => /\baudiences?\b/i.test(String(m || "")) && !/\b(roas|cpa|cpm|ctr|spend|spent|cost per|perform\w*|compare|breakdown)\b/i.test(String(m || ""));
