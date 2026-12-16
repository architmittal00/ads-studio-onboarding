import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { getPlan, listRecipients, logSend } from "@/lib/ltplan/store";
import { fetchDelivered } from "@/lib/ltplan/delivered";
import { buildMetaLtReport, reportRange, reportType } from "@/lib/ltplan/report";
import { reportWorkbookBytes, reportFileName } from "@/lib/ltplan/reportWorkbook";
import { mailConfigured, reportEmail, sendMail } from "@/lib/ltplan/mail";

export const config = { maxDuration: 60 };

// Emails the report (Excel attached) to the ad account's shared recipient list. body: { accountId, month, type?, note? }
// The report is made again here from the saved plan and Meta's numbers, never taken from the browser. Every send is logged.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const used = new Map(); // email -> timestamps, per server instance: stops a runaway loop
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, month, type = "meta_lt", note } = req.body || {};
  if (!reportType(type)) return res.status(400).json({ error: "Unknown report type." });
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "month must look like 2026-11" });
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  if (!mailConfigured()) return res.status(503).json({ error: "Sending email is not set up on this server yet. Ask an admin to add the email service keys." });
  const me = session.user?.email || "unknown";
  const now = Date.now();
  const recent = (used.get(me) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= 20) return res.status(429).json({ error: "That is a lot of emails in an hour. Try again a little later." });
  try {
    const recipients = (await listRecipients(accountId)).map((r) => r.email);
    if (!recipients.length) return res.status(400).json({ error: "Add at least one email address first." });
    const plan = await getPlan(accountId, month, reportType(type).platform);
    if (!plan) return res.status(404).json({ error: "There is no saved media plan for this account and month." });
    const range = reportRange(month);
    const delivered = range.state === "not_started" ? null : await fetchDelivered(accountId, session.accessToken, range.since, range.through);
    const report = buildMetaLtReport({ plan: { ...plan, month }, delivered, range, accountName: acc.name });
    const monthLabel = `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
    const mail = reportEmail({ report, monthLabel, senderName: session.user?.name, senderEmail: me, note: String(note || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 500) });
    const out = await sendMail({ to: recipients, ...mail, replyTo: me, fromName: `${session.user?.name || me} via Sentinel`, attachments: [{ filename: reportFileName(report), bytes: reportWorkbookBytes(report) }] });
    try { await logSend({ accountId, month, type, by: me, recipients, subject: mail.subject, status: out.ok ? "sent" : "failed", error: out.error }); } catch { /* the log is a record, not a gate */ }
    if (!out.ok) return res.status(502).json({ error: out.error });
    used.set(me, [...recent, now]);
    return res.status(200).json({ sent: true, to: recipients });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
