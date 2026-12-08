import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet } from "@/lib/facebookGraph";
import { FACT_KEYS, FACT_KEY_IDS, cleanFactValue } from "@/lib/chat/accountContext";
import { chatConfigured, deleteFact, listFacts, saveFact, updateFact } from "@/lib/chat/chatDb";

// Shared context for one ad account, readable and editable by everyone who can use that account in Meta.
//   GET    ?account=act_1                    -> { facts, keys }
//   POST   { account, key, value, eventDate? } -> { fact }       (single-valued kinds replace the old value)
//   PUT    { account, id, value }            -> { ok }
//   DELETE ?account=act_1&id=12              -> { ok }
// Access to the account is proven with the person's own Meta token (a person cannot read or write another business's context).
// Facts are business information only: no emails or phone numbers, and the author's email is never stored in clear or shown.
const accessCache = new Map(); // `${email}|${account}` -> expiry ms

async function canUseAccount(email, account, token) {
  const k = `${email}|${account}`;
  if ((accessCache.get(k) || 0) > Date.now()) return true;
  try { await graphGet(`/${account}`, token, { fields: "id" }); } catch { return false; }
  accessCache.set(k, Date.now() + 10 * 60 * 1000);
  return true;
}

export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email || !session?.accessToken) return res.status(401).json({ error: "Sign in to use the chat" });
  res.setHeader("Cache-Control", "no-store");
  if (!chatConfigured()) return res.status(503).json({ error: "The chat database is not configured" });
  const account = String(req.query.account || req.body?.account || "");
  if (!/^act_\d+$/.test(account)) return res.status(400).json({ error: "account (act_…) is required" });
  if (req.method !== "GET") {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
  }
  // The access proof (a Meta call, cached) and the database read run side by side; nothing is returned unless access is proven.
  const [allowed, preread] = await Promise.all([canUseAccount(email, account, session.accessToken), req.method === "GET" ? listFacts(account, email).catch(() => null) : null]);
  if (!allowed) return res.status(403).json({ error: "You do not have access to this ad account" });

  try {
    if (req.method === "GET") return res.status(200).json({ facts: preread || await listFacts(account, email), keys: FACT_KEY_IDS.map((k) => ({ key: k, ...FACT_KEYS[k] })) });
    if (req.method === "POST") {
      const { key, value, eventDate } = req.body || {};
      const c = cleanFactValue(key, value);
      if (!c.ok) return res.status(400).json({ error: c.error });
      return res.status(200).json({ fact: await saveFact(account, email, { key, value: c.value, eventDate }) });
    }
    if (req.method === "PUT") {
      const id = Number(req.body?.id);
      const facts = await listFacts(account, email);
      const f = facts.find((x) => x.id === id);
      if (!f) return res.status(404).json({ error: "Not found" });
      const c = cleanFactValue(f.key, req.body?.value);
      if (!c.ok) return res.status(400).json({ error: c.error });
      return res.status(200).json({ ok: await updateFact(account, email, id, c.value) });
    }
    if (req.method === "DELETE") {
      const id = Number(req.query.id);
      if (!id) return res.status(400).json({ error: "id required" });
      return res.status(200).json({ ok: await deleteFact(account, id) });
    }
    res.setHeader("Allow", "GET, POST, PUT, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("chat context failed:", err?.message);
    return res.status(500).json({ error: String(err?.message || "Could not reach the chat database").slice(0, 160) });
  }
}
