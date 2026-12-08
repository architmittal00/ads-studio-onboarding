import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { EVAL_CASES, PLAN_CASES } from "@/lib/chat/evalSet";
import { planQueries } from "@/lib/chat/engine/plan";
import { understand } from "@/lib/chat/engine/understand";
import { ON_TOPIC } from "@/lib/chat/router";
import { runChecks } from "@/lib/chat/checks";
import { getTrace, listTraces } from "@/lib/chat/traces";
import { replayCapture } from "@/lib/chat/replay";
import { SPECS } from "@/lib/chat/skillspec";
import { skillMatches } from "@/lib/chat/engine/matchers";
import { periodFromText, datesFromText } from "@/lib/chat/engine/guards";

// GET -> runs the understanding step over the fixed question set and reports what it got wrong. Owner only (CHAT_EVAL_EMAILS, default
// the project owner). No workflows run and no account data is read: it costs a fraction of a cent.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = String(session?.googleEmail || "").toLowerCase();
  const allowed = (process.env.CHAT_EVAL_EMAILS || "archit.mittal@pickrr.com").split(",").map((x) => x.trim().toLowerCase());
  if (!email || !allowed.includes(email)) return res.status(403).json({ error: "Not allowed" });
  // ?checks=1: the regression checks built from real failed answers (code only: no model, no Meta, free)
  if (req.query.checks) return res.status(200).json(runChecks());
  // ?traces=1 lists recorded answers; ?trace=<id> exports one (the capture to save as a golden fixture); ?trace=<id>&replay=1 re-runs today's display code over it
  // ?skills=1: the declarative skills (what each is for, its plan, rules and example questions) without their writer briefs
  if (req.query.skills) return res.status(200).json({ skills: SPECS.map(({ answer, ...rest }) => ({ ...rest, answer: { widgets: answer.widgets, followups: answer.followups } })) });
  // ?route=<question>: which wording-based skills claim it, and the period it reads (no model, no Meta)
  if (req.query.route) { const q = String(req.query.route).slice(0, 400); const today = new Date().toISOString().slice(0, 10); return res.status(200).json({ question: q, skills: skillMatches(q, today).map((m) => m.id), period_days: periodFromText(q, today), dates: datesFromText(q, today) }); }
  if (req.query.traces) return res.status(200).json({ traces: await listTraces(Math.min(Number(req.query.limit) || 40, 100)) });
  if (req.query.trace) {
    const t = await getTrace(String(req.query.trace));
    if (!t) return res.status(404).json({ error: "No such trace" });
    return res.status(200).json(req.query.replay ? { id: t.id, question: t.question, replay: replayCapture(t.capture) } : t);
  }
  if (!process.env.OPENROUTER_API_KEY) return res.status(503).json({ error: "OPENROUTER_API_KEY is not set" });
  const today = new Date().toISOString().slice(0, 10);
  if (req.query.planner) {
    const out = [];
    for (const c of PLAN_CASES) {
      const plan = await planQueries({ question: c.q, today }).catch((e) => ({ queries: [], error: String(e.message || e) }));
      const problems = [];
      if (c.unsupported) { if (!plan.unsupported) problems.push("should say it is not available"); }
      else {
        if (plan.unsupported) problems.push(`wrongly unsupported: ${plan.unsupported}`);
        for (const want of c.expect) {
          const q = plan.queries.find((x) => (!want.level || x.level === want.level) && (!want.breakdown || x.breakdown === want.breakdown));
          if (!q) { problems.push(`no query with level ${want.level || "any"} / breakdown ${want.breakdown || "any"}`); continue; }
          for (const m of want.metrics || []) if (!q.metrics.includes(m)) problems.push(`metric ${m} missing`);
          if (want.increment && q.time.increment !== want.increment) problems.push(`increment ${q.time.increment}, expected ${want.increment}`);
          if (want.compare_previous && !q.compare_previous) problems.push("compare_previous missing");
          for (const [k, v] of Object.entries(want.filter || {})) if (!String(q.filter[k] || "").toLowerCase().includes(v)) problems.push(`filter ${k} missing`);
        }
      }
      for (const m of c.expectModules || []) if (!(plan.modules || []).some((x) => x.module === m)) problems.push(`module ${m} missing`);
      out.push({ q: c.q.slice(0, 80), problems, queries: plan.queries.length, ...(plan.error ? { error: plan.error } : {}) });
    }
    const failures = out.filter((r) => r.problems.length);
    return res.status(200).json({ passed: out.length - failures.length, total: out.length, failures });
  }
  const failures = [];
  const results = [];
  for (let i = 0; i < EVAL_CASES.length; i += 6) {
    const batch = EVAL_CASES.slice(i, i + 6);
    results.push(...await Promise.all(batch.map(async (c) => {
      const u = await understand({ message: c.q, today, pending: c.pending || null });
      const problems = [];
      const refused = u.offTopic && !ON_TOPIC.test(c.q);
      if (c.offTopic) { if (!refused) problems.push("should be refused as off topic"); }
      else {
        if (refused) problems.push("wrongly refused as off topic");
        if (u.intent !== c.intent) problems.push(`intent ${u.intent}, expected ${c.intent}`);
        for (const [k, v] of Object.entries(c.slots || {})) {
          const got = u.slots?.[k];
          const ok = typeof v === "string" ? String(got || "").toLowerCase().includes(v.toLowerCase()) : got === v;
          if (!ok) problems.push(`slot ${k}: ${JSON.stringify(got)}, expected ${JSON.stringify(v)}`);
        }
        if (c.fact && !(u.facts || []).some((f) => f?.key === c.fact)) problems.push(`fact ${c.fact} not extracted`);
      }
      return { q: c.q.slice(0, 90), problems, ...(u.error ? { error: u.error } : {}) };
    })));
  }
  for (const r of results) if (r.problems.length) failures.push(r);
  res.status(200).json({ passed: results.length - failures.length, total: results.length, failures });
}
