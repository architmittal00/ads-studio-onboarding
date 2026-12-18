import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGetAllPages } from "@/lib/facebookGraph";
import { VALID_MONTH } from "@/lib/ltplan/access";
import { listPlansForMonth, listSheetsForMonth } from "@/lib/ltplan/store";
import { overviewRows } from "@/lib/ltplan/overview";
import { reportType } from "@/lib/ltplan/report";

// ?month=2026-12 -> every ad account the person can use, with whether it has a media plan for that month and the Google Sheet already made for its report.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { month, type = "meta_lt" } = req.query;
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "month must look like 2026-12" });
  const rt = reportType(type);
  if (!rt) return res.status(400).json({ error: "Unknown report type." });
  try {
    const found = await graphGetAllPages("/me/adaccounts", session.accessToken, { fields: "id,name", limit: 200 });
    const accounts = (found.data || []).filter((a) => /^act_\d+$/.test(a.id));
    const ids = accounts.map((a) => a.id);
    const [plans, sheets] = await Promise.all([listPlansForMonth(ids, month, rt.platform), listSheetsForMonth(ids, month, type)]);
    return res.status(200).json({ month, rows: overviewRows({ accounts, plans, sheets }) });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
