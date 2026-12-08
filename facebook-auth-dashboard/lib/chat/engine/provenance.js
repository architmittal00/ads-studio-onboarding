// What an answer was built from, in a form the NEXT question can ask about ("what period did you consider?", "what is the gap?", "I didn't get it").
// Stored with the answer (never sent to the browser) and read back by the explain_previous skill; nothing here calls Meta or a model.
const small = (v) => { try { const t = JSON.stringify(v); return t && t.length <= 400 ? v : undefined; } catch { return undefined; } };

/** The period(s) a set of results covered, as text lines. */
export function periodsOf(results) {
  const out = [];
  for (const r of results || []) {
    const p = r.data?.period || r.data?.period_a;
    if (p?.since && p?.until) { const t = p.since === p.until ? p.since : `${p.since} to ${p.until}`; if (!out.includes(t)) out.push(t); }
  }
  return out;
}

export function buildProvenance({ question, intent, slots, results, gaps, facts, notes, defaults, size }) {
  return {
    size: size || "full",
    question: String(question || "").slice(0, 300),
    intent,
    periods: periodsOf(results),
    defaults: (defaults || []).slice(0, 4),
    tools: (results || []).slice(0, 8).map((r) => ({ tool: r.name, args: small(r.args) })),
    limits: (gaps || []).slice(0, 6).map((g) => String(g).slice(0, 300)),
    facts: (facts || []).slice(0, 45).map((f) => ({ label: f.label, text: f.text })),
    scope: small(slots?.scope ? { scope: slots.scope.name || slots.scope } : slots?.entity ? { item: slots.entity.name } : null),
  };
}
