// How BIG an answer should be. A question with a one-line answer gets one line: no headline card, no chart, no "The detail", no action list. The bigger view is
// offered ("Show the numbers behind this"), never forced. Pure functions; the engine applies them and lib/chat/testkit scenarios assert them.

const WANTS_MORE = /\b(breakdown|break down|in detail|details?|chart|table|list|all of (them|my)|full|trend|why|how come)\b|\btop \d+\b|\bshow me\b|\bcompare\b/i;
// a question for ONE item: "Which campaign has the best ROAS?", "Which ad set drove the most reach?" (singular noun; "top 5 ad sets" is a list)
const ONE_ITEM = /\b(which|what)\s+(?:is\s+|was\s+)?(?:the\s+)?(campaign|ad ?set|ad|creative)\b(?!s)[^.?!]*\b(has|had|have|drove|got|spent|is|was|gets|made|generated|returned)\b/i;
/** The detail request that follows a one-line answer ("show the numbers behind this", "show details", "show the full ranking"). */
export const DETAIL_Q = /^\s*(please\s+)?(show|give)\s+(me\s+)?(the\s+)?(numbers|breakdown|details?|chart|table|full (ranking|list)|more)\b|^\s*(more|full)\s+details?\b|^\s*details\s*\??\s*$/i;

/** -> "one_line" | "short" | "full" */
export function answerSize({ intent, slots = {}, message = "" }) {
  const q = String(message || "");
  if (WANTS_MORE.test(q) && intent !== "explain_previous") return "full";
  if (intent === "count_items") return "one_line";
  if (intent === "account_metrics") return (slots.metrics || []).length <= 2 ? "one_line" : "full";
  if (intent === "performance_lookup") return (!slots.breakdown || slots.breakdown === "none") && (slots.top_n === 1 || ONE_ITEM.test(q)) ? "one_line" : "full";
  if (intent === "landing_pages") return /\b(most|top|main|biggest|majority)\b/i.test(q) && !/\b(pages|urls|links|list)\b/i.test(q) ? "one_line" : "full";
  if (intent === "entity_metrics") return (slots.metrics || []).length <= 4 ? "one_line" : "full";
  if (intent === "entity_compare") return "short";
  if (intent === "recall") return "short";
  if (intent === "explain_previous") return "short";
  return "full";
}

const sentences = (t) => String(t || "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
/** The written answer cut to its size: no fenced blocks (actions, follow-ups), no headings, lists or tables; one_line keeps at most two sentences, short keeps a few paragraphs. */
export function shrinkAnswer(text, size) {
  const plain = String(text || "").replace(/```[\s\S]*?(```|$)/g, "").split("\n").filter((l) => !/^\s*\|/.test(l)).map((l) => l.replace(/^\s*#+\s*/, "").replace(/^\s*[-*]\s+/, "").replace(/^\s*\d+\.\s+/, "")).join("\n").trim();
  if (size === "short") return plain.split(/\n{2,}/).slice(0, 4).join("\n\n").trim();
  const first = plain.split(/\n{2,}/)[0] || plain;
  const s = sentences(first);
  const out = s.slice(0, 3).join(" ");
  return (out.length > 520 ? s.slice(0, 2).join(" ") : out).trim();
}

/** Extra evidence for the writer: how big to write. */
export function sizeInstruction(size) {
  if (size === "one_line") return "Write at most THREE short sentences, under 75 words: (1) the answer with its figure and the period it covers; (2) how it compares (with the period before, or with the account average / the other item) and what most likely explains it, only if the facts show it; (3) one specific next step or what to check, naming the item. Never bare numbers. No heading, no list, no table, no action block, no follow-ups block. Quote figures as the {F#} ids from facts_you_may_quote.";
  if (size === "short") return "Write a short plain answer in 2 to 4 short paragraphs: the answer, the comparison and likely cause, and one next step. No heading, no table, no action block.";
  return null;
}
