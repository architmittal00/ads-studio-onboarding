import { getServerSession } from "next-auth/next";
import { getToken } from "next-auth/jwt";
import { authOptions } from "../auth/[...nextauth]";
import { graphGetAllPages } from "@/lib/facebookGraph";
import { accountFor } from "@/lib/ltplan/access";
import { listPairs, savePair, deletePair } from "@/lib/ltplan/store";
import { adsAccessToken, assertAccess, AdsError } from "@/lib/googleAds";

// Which Google Ads account reports together with a Meta ad account (Media Plan (new) > Account pairs). One list for the team.
//   GET                                          -> { pairs: [...] } for the Meta accounts this person can use
//   POST   { metaAccountId, customerId, loginId, name } -> saves the pair (the person must be able to open both accounts)
//   DELETE ?metaAccountId=act_1                  -> removes it
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  try {
    if (req.method === "GET") {
      const found = await graphGetAllPages("/me/adaccounts", session.accessToken, { fields: "id", limit: 200 });
      const ids = (found.data || []).map((a) => a.id).filter((id) => /^act_\d+$/.test(id));
      return res.status(200).json({ pairs: await listPairs(ids) });
    }
    if (req.method === "POST") {
      const { metaAccountId, customerId, loginId = "", name = "" } = req.body || {};
      const acc = await accountFor(session, metaAccountId);
      if (acc.error) return res.status(acc.status).json({ error: acc.error });
      const cid = String(customerId || "").replace(/-/g, "");
      if (!/^\d{6,12}$/.test(cid) || (loginId && !/^\d{6,12}$/.test(String(loginId)))) return res.status(400).json({ error: "A valid Google Ads account is required." });
      await assertAccess(await adsAccessToken(req), cid, String(loginId));
      const t = await getToken({ req }).catch(() => null);
      await savePair({ metaAccountId, googleCustomerId: cid, googleLoginId: String(loginId), googleName: String(name).slice(0, 200), by: t?.googleEmail || session.user?.email || "unknown" });
      return res.status(200).json({ saved: true });
    }
    if (req.method === "DELETE") {
      const acc = await accountFor(session, req.query.metaAccountId);
      if (acc.error) return res.status(acc.status).json({ error: acc.error });
      await deletePair(String(req.query.metaAccountId));
      return res.status(200).json({ removed: true });
    }
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(e instanceof AdsError ? e.status : 500).json({ error: e.message });
  }
}
