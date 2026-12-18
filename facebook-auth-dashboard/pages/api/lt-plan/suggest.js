import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { fetchDeliveredBuckets } from "@/lib/ltplan/delivered";
import { suggestFromTotals, suggestRange, suggestReach } from "@/lib/ltplan/suggest";

export const config = { maxDuration: 60 };

// ?accountId=act_1&month=2026-12 -> the plan numbers worked out from what the account did in the month before (November here): conversion campaigns -> values (the eight numbers) and facts, TOF / MOF campaigns -> reach.tof / reach.mof ({ values, facts } or null): { basisMonth, partial, through, values, facts, reach }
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
    // campaigns are split by name: the conversion numbers leave out TOF / MOF campaigns, which get their own suggestions
    const b = await fetchDeliveredBuckets(accountId, session.accessToken, range.since, range.until);
    const conv = suggestFromTotals(b.conversion);
    const reach = { tof: suggestReach(b.tof), mof: suggestReach(b.mof) };
    if (conv.empty && !reach.tof && !reach.mof) return res.status(200).json({ empty: true, basisMonth: range.month, reason: "This account did not deliver ads in that month, so there is nothing to suggest from." });
    return res.status(200).json({ basisMonth: range.month, partial: range.partial, through: range.partial ? range.until : null, values: conv.values, facts: conv.empty ? null : conv.facts, reach });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
