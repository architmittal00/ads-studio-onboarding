import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet, graphPost } from "@/lib/facebookGraph";

// TEMPORARY diagnostic (to be removed): what kinds of ads live in a campaign, and whether Meta would accept an existing
// creative in an ad set (validate_only: nothing is created).
//  GET ?mode=inspect&campaignId=   -> the campaign's ads with the shape of their creatives
//  GET ?mode=validate&accountId=&adsetId=&creativeId= -> Meta's verdict on creating an ad there
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const token = session.accessToken;
  const { mode, campaignId, accountId, adsetId, creativeId } = req.query;
  try {
    if (mode === "inspect" && campaignId) {
      const r = await graphGet(`/${campaignId}/ads`, token, {
        fields: "id,name,effective_status,adset{id,name,promoted_object},creative{id,object_type,product_set_id,object_story_spec,asset_feed_spec{ad_formats}}",
        limit: 40,
      });
      const kind = (c) => {
        const o = c?.object_story_spec || {};
        if (o.template_data) return "catalog template (dynamic product ads)";
        if (o.video_data) return "video";
        if (o.link_data) return o.link_data.child_attachments ? "carousel" : "image/link";
        if (c?.asset_feed_spec) return "asset feed (flexible/dynamic)";
        return c?.object_type || "other";
      };
      const counts = {};
      const sample = [];
      for (const a of r.data || []) {
        const k = kind(a.creative);
        counts[k] = (counts[k] || 0) + 1;
        if (sample.length < 6) sample.push({ ad: a.id, adset: a.adset?.name, kind: k, creative: a.creative?.id, productSet: a.creative?.product_set_id || null });
      }
      return res.status(200).json({ counts, sample });
    }
    if (mode === "validate" && accountId && adsetId && creativeId) {
      try {
        const r = await graphPost(`/${accountId}/ads`, token, { name: "validate-only probe", adset_id: adsetId, creative: { creative_id: creativeId }, status: "PAUSED", execution_options: ["validate_only"] });
        return res.status(200).json({ ok: true, response: r });
      } catch (e) {
        return res.status(200).json({ ok: false, error: String(e.message).replace(/\s+/g, " ").slice(0, 400) });
      }
    }
    if (mode === "creative" && creativeId) {
      const c = await graphGet(`/${creativeId}`, token, { fields: "id,name,object_type,object_story_spec,asset_feed_spec,degrees_of_freedom_spec,url_tags,call_to_action_type,effective_object_story_id,instagram_actor_id,product_set_id,template_url_spec" });
      return res.status(200).json(c);
    }
    res.status(400).json({ error: "mode=inspect&campaignId= or mode=validate&accountId=&adsetId=&creativeId=" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
