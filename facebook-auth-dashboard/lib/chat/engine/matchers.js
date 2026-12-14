import { SPLIT_Q, FORMAT_Q, CART_LEAK_Q, DECIDE_Q, accountScalarFrame, countFrameFromText, metaQuestion, plainRankingFrame, landingFrameFromText, mentionsFromText, rankFrameFromText } from "./guards";

// Every wording-based question matcher in one list, so they can be tested TOGETHER: one question must be claimed by one skill (or by none, and then the
// general path answers it). The engine reads the same functions; lib/chat/routingCorpus.js is the labelled bank of questions that checks them all.
export const MATCHERS = [
  { id: "account_metrics", match: (q, today, lastFrame) => accountScalarFrame(q, today, lastFrame) },
  // only claims a question when there IS a previous answer to explain (the corpus always supplies one)
  { id: "explain_previous", match: (q) => (metaQuestion(q, true) ? { meta: true } : null) },
  { id: "count_items", match: (q, today, lastFrame) => countFrameFromText(q, today, lastFrame) },
  { id: "landing_pages", match: (q, today) => landingFrameFromText(q, today) },
  { id: "ranked_scope", match: (q) => rankFrameFromText(q) },
  { id: "ranking", match: (q, today, lastFrame) => plainRankingFrame(q, today, lastFrame) },
  { id: "entity_decision", match: (q) => (DECIDE_Q.test(q) && mentionsFromText(q).length ? { mention: mentionsFromText(q)[0] } : null) },
  // a ranking INSIDE a named campaign / ad set that is by cart-to-purchase belongs to the ranking skill
  { id: "cart_leak", match: (q) => (CART_LEAK_Q.test(q) && !rankFrameFromText(q) ? { cart_leak: true } : null) },
];

/** Every matcher that claims the question: [{ id, frame }]. */
export function skillMatches(question, today = "2026-12-09", lastFrame = null) {
  const out = [];
  if (SPLIT_Q.test(String(question || "")) || FORMAT_Q.test(String(question || ""))) return out;
  for (const m of MATCHERS) { const frame = m.match(String(question || ""), today, lastFrame); if (frame) out.push({ id: m.id, frame }); }
  // a question about the previous answer outranks everything: it never asks for new data
  const meta = out.find((m) => m.id === "explain_previous");
  return meta ? [meta] : out;
}
