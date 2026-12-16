import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { chat, textOf } from "@/lib/chat/llm";
import { UNDERSTAND_MODEL } from "@/lib/chat/models";
import { readPage } from "@/lib/chat/pageReader";
import { estimateSelection, loadManifest } from "@/lib/audience/service";
import { planAudiences } from "@/lib/audience/planner";
import { rememberPlan } from "@/lib/audience/store";

// The Audience Builder's chat: what the person typed (and earlier turns) -> up to five suggested audiences with sizes.
//   body: { messages: [{ role: "user" | "assistant", text }] }   ->   { reply, business, suggestions: [{ id, tier, name, why, selection, estimate, low, high, exact }], notes }
// Reads any public website the person gives (their own or a competitor's), asks the model to pick from the real categories, checks and sizes each.
const HOURLY_LIMIT = 30;
const used = new Map(); // email -> [timestamps]; per server instance, enough to stop a runaway loop

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const who = session.user?.email || "unknown";
  const now = Date.now();
  const recent = (used.get(who) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= HOURLY_LIMIT) return res.status(429).json({ error: "That is a lot of suggestions in an hour. Try again a little later." });
  used.set(who, [...recent, now]);
  // the chat sends just `text`; the page sends the whole conversation
  const messages = typeof req.body?.text === "string" && !req.body?.messages ? [{ role: "user", text: req.body.text.slice(0, 3000) }] : Array.isArray(req.body?.messages) ? req.body.messages.slice(-8).map((m) => ({ role: m?.role === "assistant" ? "assistant" : "user", text: String(m?.text || "").slice(0, 3000) })) : [];
  try {
    const manifest = await loadManifest();
    if (!manifest) return res.status(409).json({ error: "The audience data has not been uploaded yet." });
    const chatJson = async (msgs, o) => textOf((await chat({ messages: msgs, model: UNDERSTAND_MODEL.id, maxTokens: o?.maxTokens || 800, fast: true, timeoutMs: 40000, temperature: 0.3 }))?.choices?.[0]?.message);
    const out = await planAudiences({ messages, manifest, estimate: estimateSelection, readPage, chatJson });
    try { await rememberPlan(who, out.suggestions); } catch { /* the page sends the selection itself; only the chat relies on this */ }
    return res.status(200).json(out);
  } catch (err) {
    return res.status(500).json({ error: String(err?.message || err).slice(0, 200) });
  }
}
