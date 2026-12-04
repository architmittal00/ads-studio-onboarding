import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet, graphPost } from "@/lib/facebookGraph";

// TEMPORARY diagnostic (to be removed): asks Meta to *validate* (execution_options: validate_only, nothing is created) an
// ad set like the duplicate flow would build, with different promoted_object shapes, to find which one a catalog
// campaign accepts. GET ?accountId=&adsetId=<source>&campaignId=<destination>&run=control|all
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, adsetId, campaignId, run = "control" } = req.query;
  if (!accountId || !adsetId || !campaignId) return res.status(400).json({ error: "accountId, adsetId, campaignId required" });
  const token = session.accessToken;
  try {
    const [src, camp] = await Promise.all([
      graphGet(`/${adsetId}`, token, { fields: "name,optimization_goal,billing_event,bid_strategy,destination_type,promoted_object,attribution_spec" }),
      graphGet(`/${campaignId}`, token, { fields: "name,objective,promoted_object,smart_promotion_type,special_ad_categories" }),
    ]);
    const po = src.promoted_object || {};
    const base = {
      name: "validate-only probe",
      campaign_id: campaignId,
      status: "PAUSED",
      billing_event: src.billing_event || "IMPRESSIONS",
      optimization_goal: src.optimization_goal,
      targeting: { geo_locations: { countries: ["IN"] }, age_min: 18, age_max: 65, targeting_automation: { advantage_audience: 1 } },
      bid_strategy: src.bid_strategy || "LOWEST_COST_WITHOUT_CAP",
      attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 7 }, { event_type: "VIEW_THROUGH", window_days: 1 }],
      daily_budget: "300000",
      execution_options: ["validate_only"],
    };
    const pixel = po.pixel_id;
    const cc = po.custom_conversion_id;
    const variants = [
      ["control: pixel + OTHER + custom_event_str New_Purchase", { pixel_id: pixel, custom_event_type: "OTHER", custom_event_str: "New_Purchase" }],
      ["cc only", { custom_conversion_id: cc }],
      ["pixel + cc", { pixel_id: pixel, custom_conversion_id: cc }],
      ["pixel + OTHER + cc", { pixel_id: pixel, custom_event_type: "OTHER", custom_conversion_id: cc }],
      ["pixel + OTHER + pixel_rule + cc", { pixel_id: pixel, custom_event_type: "OTHER", pixel_rule: po.pixel_rule, custom_conversion_id: cc }],
      ["pixel + OTHER + pixel_rule", { pixel_id: pixel, custom_event_type: "OTHER", pixel_rule: po.pixel_rule }],
      ["pixel + OTHER + cc + smart_pse_enabled false", { pixel_id: pixel, custom_event_type: "OTHER", custom_conversion_id: cc, smart_pse_enabled: false }],
      ["pixel + OTHER + cc + product_catalog_id", { pixel_id: pixel, custom_event_type: "OTHER", custom_conversion_id: cc, product_catalog_id: camp.promoted_object?.product_catalog_id }],
    ];
    const dests = [["no destination_type", undefined], ["WEBSITE", "WEBSITE"]];
    const jobs = [];
    variants.forEach(([label, promoted_object], i) => {
      if (run === "control" && i !== 0) return;
      dests.forEach(([dlabel, dest]) => jobs.push({ label: `${label} | ${dlabel}`, payload: { ...base, ...(dest ? { destination_type: dest } : {}), promoted_object } }));
    });
    const results = await Promise.all(jobs.map(async (j) => {
      try { const r = await graphPost(`/${accountId}/adsets`, token, j.payload); return { variant: j.label, ok: true, response: r }; }
      catch (e) { return { variant: j.label, ok: false, error: String(e.message).replace(/\s+/g, " ").slice(0, 260) }; }
    }));
    res.status(200).json({ source: { name: src.name, goal: src.optimization_goal, dest: src.destination_type, po }, destination: { name: camp.name, objective: camp.objective, po: camp.promoted_object, smart: camp.smart_promotion_type }, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
