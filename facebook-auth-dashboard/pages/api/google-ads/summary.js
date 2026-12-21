import { adsAccessToken, accountSummary, AdsError } from "@/lib/googleAds";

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
    return res.status(200).json(await accountSummary(token, { customerId: String(customerId).replace(/-/g, ""), loginId: String(loginId), since, until }));
  } catch (e) {
    return res.status(e instanceof AdsError ? e.status : 500).json({ error: e.message });
  }
}
