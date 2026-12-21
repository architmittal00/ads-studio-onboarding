import { adsAccessToken, accountSummary, AdsError } from "@/lib/googleAds";
import { getPlan } from "@/lib/ltplan/store";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// ?customerId=123&loginId=456&since=2026-12-01&until=2026-12-20 -> account totals, split by campaign type, and every campaign.
export default async function handler(req, res) {
  const { customerId, loginId = "", since, until } = req.query;
  if (!/^\d{6,12}$/.test(String(customerId || "").replace(/-/g, ""))) return res.status(400).json({ error: "customerId is required" });
  if (loginId && !/^\d{6,12}$/.test(String(loginId))) return res.status(400).json({ error: "loginId must be digits" });
  if (!DAY.test(String(since || "")) || !DAY.test(String(until || "")) || since > until) return res.status(400).json({ error: "since and until must be dates like 2026-12-01, since first" });
  if ((new Date(until) - new Date(since)) / 86400000 > 366) return res.status(400).json({ error: "Pick at most a year at a time." });
  try {
    const token = await adsAccessToken(req);
    const cid = String(customerId).replace(/-/g, "");
    const out = await accountSummary(token, { customerId: cid, loginId: String(loginId), since, until });
    // the month's saved Google media plan, when the dates sit inside one month (the plan is the whole month, delivered is what ran in the dates)
    if (since.slice(0, 7) === until.slice(0, 7)) {
      const p = await getPlan(`gads_${cid}`, since.slice(0, 7), "google").catch(() => null);
      if (p) out.plan = { month: since.slice(0, 7), lines: p.lines, uploadedBy: p.uploadedBy, uploadedAt: p.uploadedAt };
    }
    return res.status(200).json(out);
  } catch (e) {
    return res.status(e instanceof AdsError ? e.status : 500).json({ error: e.message });
  }
}
