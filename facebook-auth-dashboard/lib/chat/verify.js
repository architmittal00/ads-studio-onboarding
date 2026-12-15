// The verifier: a second look at an answer before the person sees it. It never chooses a route; it only judges the OUTPUT against the question and the evidence the tools returned.
// One short judge call (the figure-grounding of the opening line stays in agent.js). A failed answer is retried by the orchestrator with the reasons.

const JUDGE = `You review an answer written by an ads analyst before the person sees it. Judge ONLY against the QUESTION and the EVIDENCE (what the tools returned). Reply with ONE JSON object and nothing else: {"pass": true|false, "problems": [{"kind": "wrong"|"thin", "text": "short problem"}, ...]}. kind "wrong" = problems 1, 2, 3 and 5 below (the answer is wrong, off the question, ungrounded or contradicted); kind "thin" = problems 4 and 6 (right but missing the comparison, the next step or the small-sample caveat).
Fail (pass=false) ONLY for a clear problem:
1. It does not answer the question as worded: a ranking when a split was asked, a different item than the one named or pasted (name or id), a list with fewer rows than the evidence has, a count that disagrees with its own list, a period other than the one asked.
2. A figure or a name in the answer that is not in the evidence. Only when the EVIDENCE is marked COMPLETE: when it is marked CUT its beginning is missing, so never fail a figure you cannot find; fail only a figure that contradicts what you can see. Ignore chart markers like [[v1]].
3. A claim the evidence contradicts (says paused when the evidence says active; says nothing spent when the evidence has no number for it; says the data could not be read when the evidence shows it).
4. It is an analytical question (numbers, a ranking, a list, a split, one item's performance, how things are going, why something changed, what to do) and the answer is a bare figure or list: it gives no comparison (with the period before, the account, the other side) or no concrete next step or thing to check naming a real item. A pure setup lookup must at least say whether it is healthy.
5. It recommends scaling retargeting on ROAS alone.
6. It calls a winner, or recommends pausing or scaling something, on a very small sample (a handful of purchases, or a tiny share of spend) without saying the volume is too thin to judge.
Reading period pairs: in tool results a field ending _a (period_a, account_a, roas_a ...) is the period the person asked about (the recent one) and _b is the comparison period BEFORE it, unless the result says otherwise. "went X -> Y" reads before -> now: X is the _b value and Y the _a value. Before failing a comparison, restate it from the evidence with that rule; when the numbers match, the answer is right: never fail it for a "reversed" direction or "rose/fell" that follows from them. Do not fail for style, length, or small rounding. If the evidence is empty because a tool failed and the answer says so plainly, pass.`;

const parse = (t) => { const m = String(t || "").match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };

/**
 * -> { pass, problems, usage }. `complete(messages, {maxTokens})` is the caller's model call. Fails OPEN: a judge that errors or cannot be read never blocks an answer.
 */
export async function judgeAnswer({ question, answer, evidence = "", history = "", complete }) {
  const problems = [];
  try {
    const json = await complete([
      { role: "system", content: JUDGE },
      { role: "user", content: `QUESTION:\n${String(question).slice(0, 700)}\n\n${history ? `RECENT CONVERSATION:\n${history.slice(0, 1500)}\n\n` : ""}EVIDENCE (tool results, marked ${String(evidence).length > 45000 ? "CUT" : "COMPLETE"}):\n${String(evidence).slice(-45000) || "(none)"}\n\nANSWER:\n${String(answer).slice(0, 5000)}` },
    ], { maxTokens: 300 });
    const out = parse(json.choices?.[0]?.message?.content) || null;
    if (out && out.pass === false && Array.isArray(out.problems)) problems.push(...out.problems.map((p) => (typeof p === "string" ? { kind: "wrong", text: p } : { kind: p?.kind === "thin" ? "thin" : "wrong", text: String(p?.text || "") })).map((p) => ({ kind: p.kind, text: p.text.slice(0, 220) })).filter((p) => p.text).slice(0, 4));
    return { pass: problems.length === 0, problems, usage: json.usage || null };
  } catch {
    return { pass: problems.length === 0, problems, usage: null };
  }
}

const ADD = `You improve an answer written by an ads analyst. The reviewer found it correct but thin. Write ONLY the missing part, 2 to 4 sentences, in the same voice: how the number compares (with the period before, the account average or the other side) and ONE concrete next step naming a real campaign, ad set or ad, plus a one-line caveat if the sample is very small. Use ONLY figures and names that appear in the EVIDENCE; copy names exactly. No heading, no list, no repetition of what the answer already says. Reply with the text only.`;

/** The missing comparison / next step as a short addition to append, from the evidence only. "" when it cannot be written. */
export async function addMissing({ question, answer, evidence = "", problems = [], complete }) {
  try {
    const json = await complete([
      { role: "system", content: ADD },
      { role: "user", content: `QUESTION:\n${String(question).slice(0, 600)}\n\nREVIEWER FOUND:\n${problems.map((p) => `- ${p.text || p}`).join("\n")}\n\nEVIDENCE (tool results, may be cut):\n${String(evidence).slice(-8000) || "(none)"}\n\nANSWER SO FAR:\n${String(answer).slice(0, 4000)}` },
    ], { maxTokens: 350 });
    const t = String(json.choices?.[0]?.message?.content || "").trim();
    return { text: /<tool_call>|^\s*\{/.test(t) ? "" : t.slice(0, 900), usage: json.usage || null };
  } catch { return { text: "", usage: null }; }
}

const REPAIR = `You correct an answer written by an ads analyst. A reviewer found the problems listed below. Rewrite the WHOLE answer with exactly those problems fixed, using ONLY figures and names that appear in the EVIDENCE: correct or remove a wrong claim, never add a new figure that is not in the evidence. Keep everything that was right: the structure, headings, tables, chart markers like [[v1]], and the fenced \`\`\`actions and \`\`\`followups blocks (change an action or follow-up only if it repeats a wrong claim). If a problem cannot be fixed from the evidence (the data it needs is not shown), reply with exactly NEED_DATA. Reply with the corrected answer only.`;

/** The same answer with the reviewer's problems fixed from the evidence already gathered (one model call instead of a second full pass). "" when it needs more data or cannot be done. */
export async function repairAnswer({ question, answer, evidence = "", problems = [], complete }) {
  try {
    const json = await complete([
      { role: "system", content: REPAIR },
      { role: "user", content: `QUESTION:\n${String(question).slice(0, 600)}\n\nPROBLEMS:\n${problems.map((p) => `- ${p.text || p}`).join("\n")}\n\nEVIDENCE (tool results):\n${String(evidence).slice(-30000) || "(none)"}\n\nANSWER TO CORRECT:\n${String(answer).slice(0, 7000)}` },
    ], { maxTokens: 2200 });
    const t = String(json.choices?.[0]?.message?.content || "").trim();
    const ok = t && !/^NEED_DATA\b/.test(t) && !/<tool_call>/.test(t) && t.length >= String(answer).length * 0.5;
    return { text: ok ? t : "", usage: json.usage || null };
  } catch { return { text: "", usage: null }; }
}

/** Puts an addition at the end of the prose, before any fenced actions / follow-ups block. */
export function insertAddition(answer, addition) {
  if (!addition) return answer;
  const m = String(answer).match(/\n```(actions|followups)/);
  const at = m ? m.index : String(answer).length;
  return `${answer.slice(0, at).replace(/\s+$/, "")}\n\n${addition}\n${answer.slice(at)}`;
}
