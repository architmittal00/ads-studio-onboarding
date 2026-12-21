import { adsAccessToken, accountSummary, assertAccess, AdsError } from "@/lib/googleAds";
import { VALID_MONTH } from "@/lib/ltplan/access";
import { getPlan, listMonths, savePlan } from "@/lib/ltplan/store";
import { suggestRange } from "@/lib/ltplan/suggest";
import { suggestLines } from "@/lib/googlePlan/suggest";
import { LABELS, derive, inputsOf, kindForUnit, missingInputs, normaliseUnit } from "@/lib/googlePlan/metrics";
import { getToken } from "next-auth/jwt";

export const config = { maxDuration: 60 };

// A Google media plan is stored like a Meta one (lib/ltplan/store.js) with platform "google" and the account id "gads_<customer id>".
//   GET  ?customerId=&loginId=               -> { months: [...] } with a saved plan
//   GET  ?customerId=&loginId=&month=2026-12 -> { exists: { uploadedBy, uploadedAt, fileName, lines } | null }
//   GET  ...&suggest=1                       -> plan lines worked out from the month before: { basisMonth, partial, lines } | { empty, reason }
//   POST { customerId, loginId, month, fileName, lines, overwrite? } -> saves (409 with who saved it when one exists and overwrite is not true)
const key = (id) => `gads_${String(id).replace(/\D/g, "")}`;

export default async function handler(req, res) {
  const src = req.method === "POST" ? req.body || {} : req.query;
  const { customerId, loginId = "", month } = src;
  if (!/^\d{6,12}$/.test(String(customerId || "").replace(/-/g, ""))) return res.status(400).json({ error: "customerId is required" });
  if (loginId && !/^\d{6,12}$/.test(String(loginId))) return res.status(400).json({ error: "loginId must be digits" });
  const cid = String(customerId).replace(/-/g, "");
  try {
    const token = await adsAccessToken(req);
    await assertAccess(token, cid, String(loginId));
    if (req.method === "GET") {
      if (!month) return res.status(200).json({ months: await listMonths(key(cid), "google") });
      if (!VALID_MONTH.test(String(month))) return res.status(400).json({ error: "month must look like 2026-12" });
      if (req.query.suggest) {
        const range = suggestRange(String(month));
        if (!range) return res.status(200).json({ empty: true, reason: "The month before the plan month has no complete day yet." });
        const s = await accountSummary(token, { customerId: cid, loginId: String(loginId), since: range.since, until: range.until });
        const lines = suggestLines(s.byAdUnit);
        if (!lines.length) return res.status(200).json({ empty: true, basisMonth: range.month, reason: "This account did not deliver ads in that month, so there is nothing to suggest." });
        return res.status(200).json({ basisMonth: range.month, partial: range.partial, through: range.partial ? range.until : null, lines });
      }
      const p = await getPlan(key(cid), String(month), "google");
      return res.status(200).json({ exists: p ? { uploadedBy: p.uploadedBy, uploadedAt: p.uploadedAt, fileName: p.fileName, lines: p.lines } : null });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    if (!VALID_MONTH.test(String(month || ""))) return res.status(400).json({ error: "Choose the month of the plan." });
    const { lines, fileName, overwrite } = req.body || {};
    if (!Array.isArray(lines) || !lines.length || lines.length > 30) return res.status(400).json({ error: "The plan has no lines." });
    const clean = [];
    for (const l of lines) {
      const labels = {};
      for (const k of LABELS.map((x) => x.key)) if (l?.labels?.[k]) labels[k] = String(l.labels[k]).slice(0, 200);
      labels.adUnit = normaliseUnit(labels.adUnit);
      if (!labels.adUnit) return res.status(400).json({ error: `Line ${clean.length + 1} needs an ad unit.` });
      const kind = kindForUnit(labels.adUnit);
      const typed = {};
      for (const m of inputsOf(kind)) { const v = l?.values?.[m.key]; if (v !== null && v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) return res.status(400).json({ error: `${m.label} needs a number (line ${clean.length + 1}).` }); typed[m.key] = v ?? null; }
      const miss = missingInputs(kind, typed);
      if (miss.length) return res.status(400).json({ error: `Line ${clean.length + 1} (${labels.adUnit}) still needs: ${miss.join(", ")}.` });
      clean.push({ kind, labels, values: { ...typed, ...Object.fromEntries(Object.entries(derive(kind, typed)).filter(([, v]) => v != null)) } });
    }
    const t = await getToken({ req }).catch(() => null);
    const out = await savePlan({ accountId: key(cid), month: String(month), platform: "google", lines: clean, fileName: String(fileName || "").slice(0, 200), email: t?.googleEmail || "unknown", overwrite: overwrite === true });
    if (out.exists) return res.status(409).json({ error: "A Google media plan already exists for this account and month.", exists: { uploadedBy: out.exists.uploadedBy, uploadedAt: out.exists.uploadedAt, fileName: out.exists.fileName } });
    return res.status(200).json({ saved: true, replaced: out.replaced });
  } catch (e) {
    return res.status(e instanceof AdsError ? e.status : 500).json({ error: e.message });
  }
}
