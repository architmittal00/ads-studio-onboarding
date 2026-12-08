import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { addPin, chatConfigured, listPins, removePin } from "@/lib/chat/chatDb";

// The pinned board: widgets a person keeps from answers, scoped to their Google email.
// GET ?account=act_1   -> { pins: [{ id, key, title, visual, createdAt }] }
// POST { accountId, key, title, visual } -> { pin }      (key = "<message id>:<visual id>", pinning twice updates the snapshot)
// DELETE ?id=<id> | ?account=act_1&key=<key> -> { ok }
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email) return res.status(401).json({ error: "Sign in to use the chat" });
  res.setHeader("Cache-Control", "no-store");
  if (!chatConfigured()) return res.status(503).json({ error: "The chat database is not configured" });
  const q = (k) => (typeof req.query[k] === "string" ? req.query[k].slice(0, 200) : "");
  try {
    if (req.method === "GET") {
      const account = q("account");
      if (account && !/^act_\d+$/.test(account)) return res.status(400).json({ error: "Bad ad account" });
      return res.status(200).json({ pins: (await listPins(email, account || null)) || [] });
    }
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
    if (req.method === "POST") {
      const { accountId, key, title, visual } = req.body || {};
      if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ error: "Bad ad account" });
      if (typeof key !== "string" || key.length < 3 || key.length > 120) return res.status(400).json({ error: "Bad key" });
      if (!visual || typeof visual !== "object" || typeof visual.type !== "string" || visual.type === "screenshots") return res.status(400).json({ error: "This widget cannot be pinned" });
      if (JSON.stringify(visual).length > 120000) return res.status(413).json({ error: "This widget is too large to pin" });
      const { refresh, ...keep } = visual; // a pinned snapshot is fixed: no period buttons
      void refresh;
      try { return res.status(200).json({ pin: await addPin(email, accountId, { key, title: String(visual.title || "Widget").slice(0, 160), visual: keep }) }); }
      catch (e) { return res.status(409).json({ error: String(e.message || e) }); }
    }
    if (req.method === "DELETE") {
      const id = q("id");
      if (!id && !(q("account") && q("key"))) return res.status(400).json({ error: "id, or account and key, required" });
      return res.status(200).json({ ok: await removePin(email, { id: id && /^\d+$/.test(id) ? id : null, key: q("key"), accountId: q("account") }) });
    }
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("chat pins failed:", err?.message);
    return res.status(500).json({ error: "Could not reach the chat database" });
  }
}
