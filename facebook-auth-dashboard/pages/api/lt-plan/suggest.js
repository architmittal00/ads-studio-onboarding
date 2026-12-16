import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { fetchDelivered } from "@/lib/ltplan/delivered";
import { suggestFromTotals, suggestRange } from "@/lib/ltplan/suggest";

export const config = { maxDuration: 60 };

// ?accountId=act_1&month=2026-12 -> the eight plan numbers worked out from what the account did in the month before (November here): { basisMonth, partial, through, values, facts }
// or { empty: true, reason }. Reading only.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, month } = req.query;
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "month must look like 2026-12" });
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  try {
    const range = suggestRange(month);
    if (!range) return res.status(200).json({ empty: true, reason: "The month before the plan month has no complete day yet." });
    const totals = await fetchDelivered(accountId, session.accessToken, range.since, range.until);
    const s = suggestFromTotals(totals);
    if (s.empty) return res.status(200).json({ empty: true, basisMonth: range.month, reason: "This account did not deliver ads in that month, so there is nothing to suggest from." });
    return res.status(200).json({ basisMonth: range.month, partial: range.partial, through: range.partial ? range.until : null, ...s });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
