import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { getPlan } from "@/lib/ltplan/store";
import { fetchDelivered } from "@/lib/ltplan/delivered";
import { buildMetaLtReport, reportRange, reportType } from "@/lib/ltplan/report";
import { reportWorkbookBytes } from "@/lib/ltplan/reportWorkbook";
import { createSheetFromXlsx, sheetsConfigured } from "@/lib/ltplan/googleSheets";

export const config = { maxDuration: 60 };

// Opens the report as a Google Sheet: ?accountId=&month=&type=  (POST). The report is made on the server, converted by Google Drive and shared with the
// person's own Google address. -> { url }. Without the Google keys the page falls back to downloading the Excel (503 here says so).
const used = new Map();
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, month, type = "meta_lt" } = req.body || {};
  if (!reportType(type)) return res.status(400).json({ error: "Unknown report type." });
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "month must look like 2026-11" });
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  if (!sheetsConfigured()) return res.status(503).json({ error: "Google Sheets is not set up on this server yet.", notConfigured: true });
  const me = session.user?.email;
  if (!me) return res.status(400).json({ error: "Your Google email is not known, so the sheet cannot be shared with you." });
  const now = Date.now();
  const recent = (used.get(me) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= 20) return res.status(429).json({ error: "That is a lot of sheets in an hour. Try again a little later." });
  try {
    const plan = await getPlan(accountId, month, reportType(type).platform);
    if (!plan) return res.status(404).json({ error: "There is no saved media plan for this account and month." });
    const range = reportRange(month);
    const delivered = range.state === "not_started" ? null : await fetchDelivered(accountId, session.accessToken, range.since, range.through);
    const report = buildMetaLtReport({ plan: { ...plan, month }, delivered, range, accountName: acc.name });
    const stamp = new Date(now + 5.5 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
    const out = await createSheetFromXlsx({ name: `Meta reporting for LT - ${acc.name} - ${month} (${stamp})`.replace(/[\\/:*?"<>|]/g, " "), bytes: reportWorkbookBytes(report), shareWith: me });
    used.set(me, [...recent, now]);
    return res.status(200).json({ url: out.url });
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err).slice(0, 240) });
  }
}
