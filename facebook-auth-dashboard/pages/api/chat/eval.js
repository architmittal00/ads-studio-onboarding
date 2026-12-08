import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { EVAL_CASES } from "@/lib/chat/evalSet";
import { understand } from "@/lib/chat/engine/understand";
import { ON_TOPIC } from "@/lib/chat/router";

// GET -> runs the understanding step over the fixed question set and reports what it got wrong. Owner only (CHAT_EVAL_EMAILS, default
// the project owner). No workflows run and no account data is read: it costs a fraction of a cent.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = String(session?.googleEmail || "").toLowerCase();
  const allowed = (process.env.CHAT_EVAL_EMAILS || "archit.mittal@pickrr.com").split(",").map((x) => x.trim().toLowerCase());
  if (!email || !allowed.includes(email)) return res.status(403).json({ error: "Not allowed" });
  if (!process.env.OPENROUTER_API_KEY) return res.status(503).json({ error: "OPENROUTER_API_KEY is not set" });
  const today = new Date().toISOString().slice(0, 10);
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
      return { q: c.q.slice(0, 90), problems };
    })));
  }
  for (const r of results) if (r.problems.length) failures.push(r);
  res.status(200).json({ passed: results.length - failures.length, total: results.length, failures });
}
