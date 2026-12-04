import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet, graphPost } from "@/lib/facebookGraph";

// TEMPORARY diagnostic (to be removed): what Meta's Detailed Targeting search returns across classes, and whether Meta
// accepts behaviors / demographics in an ad set's flexible_spec (validate_only: nothing is created).
//  GET ?mode=search&accountId=&q=            -> /{act}/targetingsearch
//  GET ?mode=legacy&q=                       -> /search?type=adinterest (what the app uses today)
//  GET ?mode=browse&accountId=&limit=        -> /{act}/targetingbrowse (first items)
//  GET ?mode=validate&accountId=&campaignId=&items=[{"type":"behaviors","id":"..","name":".."}]
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const token = session.accessToken;
  const { mode, accountId, q, campaignId, items, limit } = req.query;
  const safe = async (fn) => { try { return await fn(); } catch (e) { return { error: String(e.message).replace(/\s+/g, " ").slice(0, 300) }; } };
  try {
    if (mode === "search") return res.status(200).json(await safe(() => graphGet(`/${accountId}/targetingsearch`, token, { q, limit: 30 })));
    if (mode === "legacy") return res.status(200).json(await safe(() => graphGet("/search", token, { type: "adinterest", q, limit: 30 })));
    if (mode === "browse") return res.status(200).json(await safe(() => graphGet(`/${accountId}/targetingbrowse`, token, { limit: Number(limit) || 30 })));
    if (mode === "validate") {
      const list = JSON.parse(items || "[]");
      const group = {};
      for (const it of list) (group[it.type] ||= []).push({ id: it.id, name: it.name });
      // `flex` (JSON) replaces the flexible_spec group, `top` (JSON) is merged into targeting itself: to try other shapes.
      const flex = req.query.flex ? JSON.parse(req.query.flex) : [group];
      const top = req.query.top ? JSON.parse(req.query.top) : {};
      const payload = {
        name: "validate-only probe",
        campaign_id: campaignId,
        status: "PAUSED",
        billing_event: "IMPRESSIONS",
        optimization_goal: "OFFSITE_CONVERSIONS",
        promoted_object: { pixel_id: "879465232999849", custom_event_type: "PURCHASE" },
        destination_type: "WEBSITE",
        targeting: { geo_locations: { countries: ["IN"] }, age_min: 18, age_max: 65, ...(Object.keys(flex[0] || {}).length ? { flexible_spec: flex } : {}), ...top, targeting_automation: { advantage_audience: 0 } },
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        daily_budget: "300000",
        execution_options: ["validate_only"],
      };
      return res.status(200).json(await safe(() => graphPost(`/${accountId}/adsets`, token, payload)));
    }
    res.status(400).json({ error: "mode=search|legacy|browse|validate" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
