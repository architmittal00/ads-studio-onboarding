import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { getPlan } from "@/lib/ltplan/store";
import { fetchDelivered } from "@/lib/ltplan/delivered";
import { buildMetaLtReport, reportRange, reportType } from "@/lib/ltplan/report";

export const config = { maxDuration: 60 };

// The report of a saved plan: ?accountId=act_1&month=2026-11&type=meta_lt. Delivered numbers are read from Meta now, for the days the month has had so far.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, month, type = "meta_lt" } = req.query;
  if (!reportType(type)) return res.status(400).json({ error: "Unknown report type." });
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "month must look like 2026-11" });
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  try {
    const plan = await getPlan(accountId, month, reportType(type).platform);
    if (!plan) return res.status(404).json({ error: "There is no saved media plan for this account and month. Upload one first." });
    const range = reportRange(month);
    const delivered = range.state === "not_started" ? null : await fetchDelivered(accountId, session.accessToken, range.since, range.through);
    return res.status(200).json(buildMetaLtReport({ plan: { ...plan, month }, delivered, range, accountName: acc.name }));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
