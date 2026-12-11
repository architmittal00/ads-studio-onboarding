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

/** A question about what the previous answer itself showed ("the first change in the history you showed", "how many did you list"): read from the earlier messages, not from new data. */
export const recallMention = (m) => {
  const q = String(m || "");
  if (/\b(roas|cpa|cpm|ctr|cvr|cost per|revenue|purchases?)\b/i.test(q)) return false;
  return /\byou(?:'ve| have)?\s+(?:just\s+|already\s+|earlier\s+)?(showed|shown|listed|mentioned|said|gave|told me|wrote|displayed|returned)\b/i.test(q) || /\bdid you (list|show|mention|say|give)\b/i.test(q) || /\b(the|that|this) (list|table|history|log) (above|you|earlier|before)\b/i.test(q);
};

/** A question about how the account is SET UP rather than how it performed: custom conversions, pixels and their events, automated rules, partnership ads. The operator reads these from Meta with tools. */
export const setupMention = (m) => {
  const q = String(m || "");
  // Money state, change logs, targeting look-ups and previews are read from Meta with the operator's tools, even when a word like "spend" is in the question.
  if (/\b(low on balance|balance|spend(ing)? (cap|limit)|amount due|funding|payment method)\b/i.test(q) && !/\b(roas|cpa|cpm|ctr|cost per|perform\w*|compare|breakdown|trend|revenue)\b/i.test(q)) return true;
  if (/\b(search|find|look up|lookup|suggest|show)\b[^?]*\b(interests?|locations?|languages?)\b/i.test(q) && !/\b(roas|cpa|cpm|ctr|perform\w*|revenue)\b/i.test(q)) return true;
  if (/\b(what|which|anything)\b[^?]*\bchang\w*\b[^?]*\b(last|past|in the last|in past)\s+(\d+|an?|one|few)\s*(hours?|hrs?)\b|\bwho (changed|edited|paused|touched)\b/i.test(q) && !/\b(roas|cpa|cpm|ctr|perform\w*|revenue|metric)\b/i.test(q)) return true;
  if (/\bpreview\b[^?]*\bads?\b|\bads?\b[^?]*\bpreview\b/i.test(q)) return true;
  if (/\b(roas|cpa|cpm|ctr|spend|spent|cost per|perform\w*|compare|breakdown|trend|revenue|drop|increase|decrease)\b/i.test(q)) return false;
  return /\bcustom conversions?\b/i.test(q) || /\bpixels?\b/i.test(q) || /\b(what|which|list|show|share)\b[^?]*\b(conversion|pixel|standard|custom) events?\b/i.test(q) || /\b(custom|automated|automation) rules?\b/i.test(q) || /\bpartnership (ads?|permissions?|requests?)\b/i.test(q) || /\b(account|ad account) balance\b|\blow balance\b/i.test(q);
};
