// Sends one email with an attachment through Resend (https://resend.com): needs RESEND_API_KEY and MAIL_FROM (an address on a domain verified in
// Resend, e.g. "reports@yourdomain.com"). The sender's own address goes in Reply-To, so replies reach the person who pressed Send.
export const mailConfigured = () => !!process.env.RESEND_API_KEY && !!process.env.MAIL_FROM;

export const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
export const cleanEmail = (s) => String(s || "").trim().toLowerCase();

/** attachments: [{ filename, bytes: Uint8Array }]. -> { ok } | { ok: false, error } */
export async function sendMail({ to, subject, text, html, replyTo, fromName, attachments = [] }) {
  if (!mailConfigured()) return { ok: false, error: "Sending email is not set up on this server yet (RESEND_API_KEY and MAIL_FROM are missing)." };
  const from = `${String(fromName || "Sentinel").replace(/["<>\r\n]/g, "").slice(0, 60)} <${process.env.MAIL_FROM}>`;
  let res, body;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(25000),
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject, text, html, reply_to: replyTo || undefined, attachments: attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.bytes).toString("base64") })) }),
    });
    body = await res.json().catch(() => ({}));
  } catch { return { ok: false, error: "The email service did not answer. Try again." }; }
  if (!res.ok) return { ok: false, error: `The email service refused it: ${String(body?.message || body?.error || res.status).slice(0, 200)}` };
  return { ok: true, id: body?.id };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const inr = (v) => (v == null || !Number.isFinite(v) ? "—" : `₹${Math.round(v).toLocaleString("en-IN")}`);
const pct = (v) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

/** The email for a report: a short dummy text for now (account, month, spend vs plan, orders), the Excel attached. */
export function reportEmail({ report, monthLabel, senderName, senderEmail, note }) {
  const s = report.summary; const d = report.total.delivered;
  const subject = `Meta report - ${report.accountName} - ${monthLabel}`;
  const lines = [
    `Hi,`,
    ``,
    `${senderName || senderEmail} has shared the Meta media report for ${report.accountName} (${monthLabel}).`,
    note ? `\nNote from ${senderName || senderEmail}: ${note}\n` : ``,
    ...(report.hasPlan === false
      ? [`Spent so far: ${inr(d?.cost)}`, `Revenue: ${inr(d?.revenue)}`, `Orders: ${s.deliveredOrders != null ? Math.round(s.deliveredOrders).toLocaleString("en-IN") : "—"}`, ``, `There is no media plan for this month, so the report shows delivered numbers only (Summary and Meta Report sheets). It is attached as an Excel file.`]
      : [`Planned budget: ${inr(s.plannedBudget)}`,
    `Spent so far: ${inr(d?.cost)} (${pct(s.budgetConsumed)} of the budget)`,
    `Revenue achieved: ${pct(s.revenueAchieved)} of plan`,
    `Orders: ${s.plannedOrders != null ? Math.round(s.plannedOrders).toLocaleString("en-IN") : "—"} planned, ${s.deliveredOrders != null ? Math.round(s.deliveredOrders).toLocaleString("en-IN") : "—"} delivered`,
    ``,
    `The full report (Summary, Media Plan and Meta Report sheets) is attached as an Excel file.`]),
    ``,
    `Sent from Sentinel on behalf of ${senderEmail}. Reply to this email to reach them.`,
  ];
  const text = lines.filter((l) => l !== undefined).join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;line-height:1.5">${lines.map((l) => (l === "" ? "<br>" : `<div>${esc(l)}</div>`)).join("")}</div>`;
  return { subject, text, html };
}
