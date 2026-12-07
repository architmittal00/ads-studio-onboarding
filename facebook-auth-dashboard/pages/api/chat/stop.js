import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { chatConfigured, requestStop } from "@/lib/chat/chatDb";

// POST { threadId } -> asks the answer being worked on for this conversation to stop. The run notices within about two seconds,
// cancels the model call in flight and saves a "Stopped" note; what was already spent still counts.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email) return res.status(401).json({ error: "Sign in to use the chat" });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
  const threadId = typeof req.body?.threadId === "string" ? req.body.threadId.slice(0, 64) : "";
  if (!threadId || !chatConfigured()) return res.status(400).json({ error: "threadId required" });
  try {
    res.status(200).json({ ok: await requestStop(email, threadId) });
  } catch (err) {
    console.error("chat stop failed:", err?.message);
    res.status(500).json({ error: "Could not stop right now" });
  }
}
