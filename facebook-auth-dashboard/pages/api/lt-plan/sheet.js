import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { getReportSheet, saveReportSheet } from "@/lib/ltplan/store";
import { reportType } from "@/lib/ltplan/report";

// The Google Sheet made for a report, so the next report of that account and month can update the same file instead of making another.
// GET ?accountId=&month=&type=  ->  { sheet: { url, createdBy, updatedBy, updatedAt } | null }      POST { accountId, month, type, sheetId, url, fresh? }  ->  remembers it.
// The sheet lives in the Drive of whoever made it; only its link and id are kept here, never any Google token.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const src = req.method === "GET" ? req.query : req.body || {};
  const { accountId, month, type = "meta_lt" } = src;
  if (!reportType(type)) return res.status(400).json({ error: "Unknown report type." });
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "month must look like 2026-11" });
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  try {
    if (req.method === "GET") return res.status(200).json({ sheet: await getReportSheet(accountId, month, type) });
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const { sheetId, url, fresh } = req.body;
    if (!/^[\w-]{10,100}$/.test(String(sheetId || ""))) return res.status(400).json({ error: "That is not a Google Sheet id." });
    if (!/^https:\/\/docs\.google\.com\/spreadsheets\//.test(String(url || ""))) return res.status(400).json({ error: "That is not a Google Sheets link." });
    await saveReportSheet({ accountId, month, type, sheetId, url, by: session.user?.email || "unknown", fresh });
    return res.status(200).json({ sheet: await getReportSheet(accountId, month, type) });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
