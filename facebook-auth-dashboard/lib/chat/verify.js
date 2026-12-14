// The verifier: a second look at an answer before the person sees it. It never chooses a route; it only judges the OUTPUT against the question and the evidence the tools returned.
// One short judge call (the figure-grounding of the opening line stays in agent.js). A failed answer is retried by the orchestrator with the reasons.

const JUDGE = `You review an answer written by an ads analyst before the person sees it. Judge ONLY against the QUESTION and the EVIDENCE (what the tools returned). Reply with ONE JSON object and nothing else: {"pass": true|false, "problems": ["short problem", ...]}.
Fail (pass=false) ONLY for a clear problem:
1. It does not answer the question as worded: a ranking when a split was asked, a different item than the one named or pasted (name or id), a list with fewer rows than the evidence has, a count that disagrees with its own list, a period other than the one asked.
2. A figure or a name in the answer that is not in the evidence.
3. A claim the evidence contradicts (says paused when the evidence says active; says nothing spent when the evidence has no number for it; says the data could not be read when the evidence shows it).
4. It is an analytical question (numbers, a ranking, a list, a split, one item's performance, how things are going, why something changed, what to do) and the answer is a bare figure or list: it gives no comparison (with the period before, the account, the other side) or no concrete next step or thing to check naming a real item. A pure setup lookup must at least say whether it is healthy.
5. It recommends scaling retargeting on ROAS alone.
6. It calls a winner, or recommends pausing or scaling something, on a very small sample (a handful of purchases, or a tiny share of spend) without saying the volume is too thin to judge.
Do not fail for style, length, or small rounding. If the evidence is empty because a tool failed and the answer says so plainly, pass.`;

const parse = (t) => { const m = String(t || "").match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };

/**
 * -> { pass, problems, usage }. `complete(messages, {maxTokens})` is the caller's model call. Fails OPEN: a judge that errors or cannot be read never blocks an answer.
 */
export async function judgeAnswer({ question, answer, evidence = "", history = "", complete }) {
  const problems = [];
  try {
    const json = await complete([
      { role: "system", content: JUDGE },
      { role: "user", content: `QUESTION:\n${String(question).slice(0, 700)}\n\n${history ? `RECENT CONVERSATION:\n${history.slice(0, 1500)}\n\n` : ""}EVIDENCE (tool results, may be cut):\n${String(evidence).slice(-9000) || "(none)"}\n\nANSWER:\n${String(answer).slice(0, 5000)}` },
    ], { maxTokens: 300 });
    const out = parse(json.choices?.[0]?.message?.content) || null;
    if (out && out.pass === false && Array.isArray(out.problems)) problems.push(...out.problems.map((p) => String(p).slice(0, 220)).filter(Boolean).slice(0, 4));
    return { pass: problems.length === 0, problems, usage: json.usage || null };
  } catch {
    return { pass: problems.length === 0, problems, usage: null };
  }
}
