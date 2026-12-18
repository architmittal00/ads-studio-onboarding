import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { accountFor, VALID_MONTH } from "@/lib/ltplan/access";
import { savePlan } from "@/lib/ltplan/store";
import { LABELS, lineKind, metricsFor, OBJECTIVE_LABEL } from "@/lib/ltplan/metrics";

// Saves the media plan a person confirmed. body: { accountId, month: "2026-11", fileName, lines: [{ labels, values }], overwrite? }
// A plan that already exists for that account and month is replaced only with overwrite: true (the page asks first); otherwise 409 and who saved it.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, month, fileName, lines, overwrite } = req.body || {};
  if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "Choose the month of the plan." });
  const acc = await accountFor(session, accountId);
  if (acc.error) return res.status(acc.status).json({ error: acc.error });
  if (!Array.isArray(lines) || !lines.length || lines.length > 20) return res.status(400).json({ error: "The plan has no lines." });
  // only known columns with real numbers are stored
  const clean = [];
  for (const l of lines) {
    // a conversion line has the 19 plan columns; a TOF / MOF line the reach columns (a few of them optional)
    const kind = lineKind(l);
    const values = {};
    for (const m of metricsFor(kind)) {
      const v = l?.values?.[m.key];
      if (m.optional && (v === null || v === undefined)) { values[m.key] = null; continue; }
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return res.status(400).json({ error: `${m.label} needs a number (line ${clean.length + 1}).` });
      values[m.key] = v;
    }
    const labels = {};
    for (const k of LABELS.map((x) => x.key)) if (l?.labels?.[k]) labels[k] = String(l.labels[k]).slice(0, 200);
    if (kind !== "conversion") labels.objective = OBJECTIVE_LABEL[kind];
    clean.push({ labels, values });
  }
  try {
    const out = await savePlan({ accountId, month, lines: clean, fileName: String(fileName || "").slice(0, 200), email: session.user?.email || "unknown", overwrite: overwrite === true });
    if (out.exists) return res.status(409).json({ error: "A media plan already exists for this account and month.", exists: { uploadedBy: out.exists.uploadedBy, uploadedAt: out.exists.uploadedAt, fileName: out.exists.fileName } });
    return res.status(200).json({ saved: true, replaced: out.replaced, accountName: acc.name });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
