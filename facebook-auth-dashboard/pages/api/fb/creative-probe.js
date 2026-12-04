import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphPost } from "@/lib/facebookGraph";

// TEMPORARY diagnostic (to be removed): asks Meta to validate (execution_options: validate_only, nothing is created)
// an ad creative payload. POST { accountId, payload }.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, payload } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId)) || !payload || typeof payload !== "object") return res.status(400).json({ error: "accountId and payload required" });
  try {
    const r = await graphPost(`/${accountId}/adcreatives`, session.accessToken, { ...payload, execution_options: ["validate_only"] });
    res.status(200).json({ ok: true, response: r });
  } catch (e) {
    res.status(200).json({ ok: false, error: String(e.message).replace(/\s+/g, " ").slice(0, 500) });
  }
}
