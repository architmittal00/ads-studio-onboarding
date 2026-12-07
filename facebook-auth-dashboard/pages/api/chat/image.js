import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { chatConfigured, getImage } from "@/lib/chat/chatDb";

// GET ?id=<uuid> -> a page screenshot the agent took, only for the person whose conversation it belongs to.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email) return res.status(401).end();
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id) || !chatConfigured()) return res.status(404).end();
  try {
    const img = await getImage(email, id);
    if (!img) return res.status(404).end();
    res.setHeader("Content-Type", img.mime);
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:");
    res.status(200).send(img.buffer);
  } catch (err) {
    console.error("chat image failed:", err?.message);
    res.status(500).end();
  }
}
