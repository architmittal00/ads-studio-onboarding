import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphPost } from "@/lib/facebookGraph";

// TEMPORARY PROBE (to be removed): which asset_feed_spec shapes does Meta accept for two placement media + several texts? Every call is validate-only: nothing is created.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, pageId, igId, videos, link } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId)) || !pageId || !Array.isArray(videos) || videos.length < 2) return res.status(400).json({ error: "bad input" });
  const [main, story] = videos; // { video_id, thumbnail_url }
  const texts = ["Text one for the probe", "Text two for the probe", "Text three for the probe"];
  const spec = { publisher_platforms: ["facebook", "instagram"], facebook_positions: ["story", "facebook_reels"], instagram_positions: ["story", "reels"] };
  const base = { page_id: pageId, ...(igId ? { instagram_user_id: igId } : {}) };
  const media = (a, b) => [{ video_id: main.video_id, thumbnail_url: main.thumbnail_url, adlabels: [{ name: a }] }, { video_id: story.video_id, thumbnail_url: story.thumbnail_url, adlabels: [{ name: b }] }];
  const common = { link_urls: [{ website_url: link }], call_to_action_types: ["SHOP_NOW"], titles: [{ text: "Probe headline" }] };
  const shapes = {
    S0_current_unlabelled_bodies: { videos: media("main", "story"), bodies: texts.map((text) => ({ text })), ...common, ad_formats: ["SINGLE_VIDEO"], asset_customization_rules: [{ customization_spec: spec, video_label: { name: "story" }, priority: 1 }, { customization_spec: { publisher_platforms: ["facebook", "instagram"] }, video_label: { name: "main" }, priority: 2 }] },
    S1_all_bodies_one_label: { videos: media("main", "story"), bodies: texts.map((text) => ({ text, adlabels: [{ name: "txt" }] })), ...common, ad_formats: ["SINGLE_VIDEO"], asset_customization_rules: [{ customization_spec: spec, video_label: { name: "story" }, body_label: { name: "txt" }, priority: 1 }, { customization_spec: { publisher_platforms: ["facebook", "instagram"] }, video_label: { name: "main" }, body_label: { name: "txt" }, priority: 2 }] },
    S2_one_rule_per_body: { videos: media("main", "story"), bodies: texts.map((text, i) => ({ text, adlabels: [{ name: `b${i}` }] })), ...common, ad_formats: ["SINGLE_VIDEO"], asset_customization_rules: [...texts.map((_, i) => ({ customization_spec: spec, video_label: { name: "story" }, body_label: { name: `b${i}` }, priority: i + 1 })), ...texts.map((_, i) => ({ customization_spec: { publisher_platforms: ["facebook", "instagram"] }, video_label: { name: "main" }, body_label: { name: `b${i}` }, priority: texts.length + i + 1 }))] },
    S3_one_label_all_assets_placement: { videos: media("main", "story"), bodies: texts.map((text) => ({ text, adlabels: [{ name: "txt" }] })), titles: [{ text: "Probe headline", adlabels: [{ name: "ttl" }] }], link_urls: [{ website_url: link, adlabels: [{ name: "lnk" }] }], call_to_action_types: ["SHOP_NOW"], ad_formats: ["SINGLE_VIDEO"], optimization_type: "PLACEMENT", asset_customization_rules: [{ customization_spec: spec, video_label: { name: "story" }, body_label: { name: "txt" }, title_label: { name: "ttl" }, link_url_label: { name: "lnk" }, priority: 1 }, { customization_spec: { publisher_platforms: ["facebook", "instagram"] }, video_label: { name: "main" }, body_label: { name: "txt" }, title_label: { name: "ttl" }, link_url_label: { name: "lnk" }, priority: 2 }] },
    S4_labels_automatic_format: { videos: media("main", "story"), bodies: texts.map((text) => ({ text, adlabels: [{ name: "txt" }] })), titles: [{ text: "Probe headline" }], link_urls: [{ website_url: link }], call_to_action_types: ["SHOP_NOW"], ad_formats: ["AUTOMATIC_FORMAT"], asset_customization_rules: [{ customization_spec: spec, video_label: { name: "story" }, body_label: { name: "txt" }, priority: 1 }, { customization_spec: { publisher_platforms: ["facebook", "instagram"] }, video_label: { name: "main" }, body_label: { name: "txt" }, priority: 2 }] },
  };
  const out = {};
  for (const [name, feed] of Object.entries(shapes)) {
    try {
      const r = await graphPost(`/${accountId}/adcreatives`, session.accessToken, { name: `probe ${name}`, object_story_spec: base, asset_feed_spec: feed, execution_options: ["validate_only"] });
      out[name] = { accepted: true, response: r };
    } catch (e) {
      out[name] = { accepted: false, error: String(e?.graphResponse?.error?.error_user_msg || e?.message || e).slice(0, 300) };
    }
  }
  res.status(200).json(out);
}
