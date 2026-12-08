// A deterministic stand-in for the model, so a whole conversation runs offline through the real engine. It is deliberately a little SLOPPY in the ways the real
// model has been sloppy (a period read out of "3 NOV", a ranking guess for everything), because the engine must hold up against that: the point of these tests is the
// code around the model, not the model's prose. The writer stand-in follows the brief: it quotes facts as {F#} and writes one sentence when the answer size is one line.

const textFrom = (messages, role) => messages.filter((m) => m.role === role).map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
const reply = (content) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 60, cost: 0 } });

const METRIC_WORDS = [["cost_per_purchase", /cost per purchase|cpa/i], ["roas", /roas|return on/i], ["ctr", /\bctr\b|click[- ]through/i], ["cpm", /\bcpm\b/i], ["spend", /\bspend|spent\b/i], ["purchases", /purchases?|orders/i], ["reach", /\breach\b/i], ["frequency", /frequency/i]];

/** What a sloppy model would classify a message as. `script` overrides per question (to replay a specific model mistake). */
export function understandStub(message, script = null) {
  if (script) return script;
  const q = String(message || "");
  const level = /\bad ?sets?\b/i.test(q) ? "adset" : /\b(ads|creatives?)\b/i.test(q) ? "ad" : "campaign";
  const metric = (METRIC_WORDS.find(([, re]) => re.test(q)) || ["spend"])[0];
  // the real bug: a number next to a month, or the word "period", became "last 1 day"
  const sloppyDays = /\bperiod\b|\bthis day\b|\b\d{1,2} ?nov\b/i.test(q) ? 1 : null;
  if (/^\s*(pause|resume|turn (off|on|back on)|switch (off|on)|(increase|raise|cut|reduce|decrease) (the )?budget)/i.test(q)) return { off_topic: false, intent: "take_action", slots: { action: /pause|turn off|switch off/i.test(q) ? "pause" : /resume|turn (on|back on)|switch on/i.test(q) ? "resume" : /cut|reduce|decrease/i.test(q) ? "cut_budget" : "raise_budget", name: q.replace(/^\s*\w+( \w+)?( the)?( budget of)?\s*/i, "").replace(/\b(campaign|ad set|ad)\b.*/i, "").trim(), pct: Number((q.match(/(\d+)\s*%/) || [])[1]) || null }, events: [], facts: [] };
  if (/\bwhat (does|is)\b.*\b(mean|stand for)\b|^\s*explain\b/i.test(q)) return { off_topic: false, intent: "explain_concept", slots: { topic: q.slice(0, 60) }, events: [], facts: [] };
  if (/\baudit\b|review my (website|page)/i.test(q)) return { off_topic: false, intent: "site_audit", slots: {}, events: [], facts: [] };
  if (/\b(top|best|worst|highest|lowest|most|least|which|what)\b/i.test(q)) return { off_topic: false, intent: "performance_lookup", slots: { level, metric, order: /\b(worst|lowest|least|bottom)\b/i.test(q) ? "bottom" : "top", top_n: 5, last_n_days: sloppyDays }, events: [], facts: [] };
  return { off_topic: false, intent: "explore", slots: { last_n_days: sloppyDays }, events: [], facts: [] };
}

/** The writer stand-in: reads the evidence JSON the engine sends and writes what a model following the brief would. */
export function writerStub(userContent) {
  let body = {};
  try { body = JSON.parse(String(userContent).split("\n\n")[0]); } catch { /* an unparseable evidence message writes a generic answer */ }
  const facts = String(body.facts_you_may_quote || "").split("\n").map((l) => l.match(/^\{(F\d+)\} = (.*?)\s{3}\((.*)\)$/)).filter(Boolean).map((m) => ({ id: m[1], text: m[2], label: m[3] }));
  const oneLine = body.answer_size === "one_line";
  if (facts.length) {
    // a ranking leads with its #1 item, anything else with its first fact
    const lead = facts.find((f) => /^#1 /.test(f.label)) || facts[0];
    const head = `${lead.label}: {${lead.id}}`;
    if (oneLine) return `${head}.`;
    const rest = facts.filter((f) => f !== lead).slice(0, 11).map((f) => `- ${f.label}: {${f.id}}`).join("\n");
    return `# ${head}.\n\n${rest}\n\n\`\`\`followups\n["What changed?", "Which of these matter most?", "Show the same for last week"]\n\`\`\``;
  }
  if (oneLine) return "Here is the answer.";
  return `# Here is what I found.\n\nQuestion: ${body.question || ""}\n\n\`\`\`followups\n["What changed?", "Which of these matter most?", "Show the same for last week"]\n\`\`\``;
}

/** The chat() replacement. script: { understand?: (message) => obj | null } lets a scenario force a specific model answer for one question. */
export function makeStubChat({ script = {} } = {}) {
  return async function chatStub({ messages }) {
    const system = textFrom(messages, "system");
    // the writer gets earlier turns as history: only the LAST user message is the evidence
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const user = typeof lastUser?.content === "string" ? lastUser.content : textFrom(messages, "user");
    if (/You turn one message from a marketer/.test(system)) {
      const message = (user.match(/Message: ([\s\S]*)$/) || [])[1] || user;
      return reply(JSON.stringify(understandStub(message, script.understand ? script.understand(message) : null)));
    }
    if (/You turn a marketer's question about their Meta ads account into data queries/.test(system)) return reply(JSON.stringify({ queries: [], modules: [], ask: null, unsupported: "not available in the test model" }));
    if (/You check whether an answer addresses a question/.test(system)) return reply(JSON.stringify({ addresses: true, reason: "ok" }));
    if (/You suggest what a marketer will ask next/.test(system)) return reply(JSON.stringify({ followups: ["What changed?", "Which of these matter most?", "Show the same for last week"] }));
    return reply(writerStub(user));
  };
}
