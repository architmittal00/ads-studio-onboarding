import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { activeRun, chatConfigured, deleteThread, getAllowance, getThread, listThreads, publicAllowance, runningThreadIds } from "@/lib/chat/chatDb";

// GET            -> { threads, running: [thread ids being answered], allowance: {fiveHour, week, blocked} in percentages }
// GET ?id=<id>   -> { thread, messages, run: {status, plan, step, text} | null }
// DELETE ?id=<id> -> { ok }   (spend already counted stays counted)
// Always scoped to the signed-in Google email.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email) return res.status(401).json({ error: "Sign in to use the chat" });
  res.setHeader("Cache-Control", "no-store");
  if (!chatConfigured()) return res.status(503).json({ error: "The chat database is not configured" });
  const id = typeof req.query.id === "string" ? req.query.id.slice(0, 64) : "";
  try {
    if (req.method === "GET") {
      if (!id) {
        const [threads, running, allowance] = await Promise.all([listThreads(email), runningThreadIds(email), getAllowance(email)]);
        return res.status(200).json({ threads, running, allowance: publicAllowance(allowance) });
      }
      // Opening a conversation is the hot path: the queries run side by side and the allowance (which the page already has) is skipped.
      const [found, run] = await Promise.all([getThread(email, id), activeRun(email, id)]);
      if (!found) return res.status(404).json({ error: "Conversation not found" });
      return res.status(200).json({ ...found, run });
    }
    if (req.method === "DELETE") {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
      if (!id) return res.status(400).json({ error: "id required" });
      return res.status(200).json({ ok: await deleteThread(email, id) });
    }
    res.setHeader("Allow", "GET, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("chat threads failed:", err?.message);
    return res.status(500).json({ error: "Could not reach the chat database" });
  }
}
