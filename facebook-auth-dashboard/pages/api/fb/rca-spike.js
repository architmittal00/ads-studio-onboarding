import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { runRca } from "@/lib/rcaSpike/agent";
import { canUseRcaLab } from "@/lib/rcaSpike/access";

// TEMPORARY spike (to be removed): POST { accountId, question } -> the agent's answer, tool trace and cost. Read-only tools;
// the model is fixed server-side (no way to pick an expensive one); capped steps and cost per question.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  if (!canUseRcaLab(session)) return res.status(403).json({ error: "Not allowed" });
  if (!process.env.OPENROUTER_API_KEY) return res.status(503).json({ error: "OPENROUTER_API_KEY is not set" });
  const { accountId, question, model } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId)) || typeof question !== "string" || question.trim().length < 5 || question.length > 600) return res.status(400).json({ error: "accountId (act_…) and a question (5-600 chars) are required" });
  try {
    res.status(200).json(await runRca({ token: session.accessToken, accountId, question: question.trim(), model }));
  } catch (e) {
    res.status(500).json({ error: String(e.message || e).slice(0, 400) });
  }
}
