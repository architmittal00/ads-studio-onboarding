import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { getPlan, listMonths } from "@/lib/ltplan/store";

// ?accountId=act_1 -> the months that have a saved plan.   ?accountId=act_1&month=2026-11 -> who saved that month's plan and its lines (or null): shown in the plan form so a person edits what is saved.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const acc = await accountFor(session, req.query.accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  try {
    if (req.query.month) {
      if (!VALID_MONTH.test(String(req.query.month))) return res.status(400).json({ error: "month must look like 2026-11" });
      const p = await getPlan(req.query.accountId, String(req.query.month));
      return res.status(200).json({ exists: p ? { uploadedBy: p.uploadedBy, uploadedAt: p.uploadedAt, fileName: p.fileName, lines: p.lines } : null });
    }
    return res.status(200).json({ months: await listMonths(req.query.accountId) });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
