// A quoted name in the answer's opening line must exist in what the tools returned (or in the conversation). The model sometimes
// writes the headline first and fills in plausible-sounding campaign names ("Retargeting - Studio Bagru") that do not exist.
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, " ");

export function ungroundedQuotes(line, knownText) {
  const known = norm(knownText);
  const out = [];
  for (const m of String(line).matchAll(/["“”]([^"“”]{5,160})["“”]/g)) {
    if (!known.includes(norm(m[1]))) out.push(m[1]);
  }
  return out;
}

/** The opening "# " line of an answer, or null. */
export const headlineOf = (answer) => String(answer).split("\n").find((l) => /^#\s/.test(l.trim()))?.trim() || null;

/** Last resort: drop the names we cannot verify, keeping the sentence readable. */
export function stripUngrounded(line, bad) {
  let out = line;
  for (const b of bad) out = out.replace(new RegExp(`["“”]${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["“”]`, "g"), "these");
  return out;
}
