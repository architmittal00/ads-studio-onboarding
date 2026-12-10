import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountMeta } from "@/lib/chat/tools";
import { describePlan, executePlan, reviewPlan } from "@/lib/chat/launchPlan";

// Launch a campaign from a PLAN (the same plan the chat builds from a conversation: lib/chat/launchPlan.js). A screen in the app can post the plan from a form and get
// the same checks, the same plain-words summary and the same launcher; nothing here knows about the chat.
// POST { op: "review", accountId, plan } -> { ready, questions, notes, plan (names and ids resolved), summary }
// POST { op: "run", accountId, plan }    -> { ok, done, steps, campaignId } | { ok: false, error }   (everything is created paused)
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
  const { op, accountId, plan } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ error: "accountId must be an ad account id like act_123" });
  try {
    const { currency } = await accountMeta(accountId, session.accessToken);
    if (op === "review") {
      const r = await reviewPlan(plan, { token: session.accessToken, accountId, currency, cache: {} });
      return res.status(200).json({ ready: r.ready, questions: r.questions, notes: r.notes, plan: r.plan, summary: r.ready ? describePlan(r.plan, currency) : "" });
    }
    if (op === "run") return res.status(200).json(await executePlan({ token: session.accessToken, accountId, plan, currency }));
    return res.status(400).json({ error: "Unknown operation" });
  } catch (err) {
    console.error("launch-plan failed:", err?.message);
    return res.status(502).json({ ok: false, error: "Could not reach Meta: nothing was created" });
  }
}
