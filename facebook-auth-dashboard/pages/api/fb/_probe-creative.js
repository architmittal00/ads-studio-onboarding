import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphPost } from "@/lib/facebookGraph";
import { placementCreativeParams } from "@/launch-ad/lib/launch";

// TEMPORARY PROBE (to be removed): validate-only, nothing is created.
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { accountId, pageId, igId, videos, link } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId)) || !pageId || !Array.isArray(videos) || videos.length < 2) return res.status(400).json({ error: "bad input" });
  const [main, story] = videos;
  const t = (n) => ({ message: `Text ${n}`, headline: `Head ${n}`, description: `Desc ${n}` });
  const form = (extra, headlines, descs) => ({ ad: { kind: "UPLOAD", name: "Probe", ...t(1), description: descs ? "Desc 1" : "", extraTexts: extra.map((n) => ({ ...t(n), headline: headlines ? `Head ${n}` : "Head 1", description: descs ? `Desc ${n}` : "" })), ratio: "1:1", storyRatio: "9:16", videoId: main.video_id, imageHash: "unused", storyVideoId: story.video_id, storyImageHash: "unused", link, cta: "SHOP_NOW", pageId, instagramUserId: igId, urlTags: {} }, adset: { name: "Set", placement: "AUTO", platforms: [] } });
  const fix = (params) => { // real thumbnails instead of the missing image hashes
    const f = params.asset_feed_spec; f.videos = f.videos.map((v, i) => { const { thumbnail_hash, ...rest } = v; return { ...rest, thumbnail_url: [main, story][i === 0 ? 0 : 1].thumbnail_url }; }); return params;
  };
  const cases = {
    V1_current_3_texts_3_heads_3_descs: fix(placementCreativeParams(form([2, 3], true, true), true)),
    V2_current_3_texts_same_head_same_desc: fix(placementCreativeParams(form([2, 3], false, false), true)),
    V3_3_texts_3_heads_no_desc: fix(placementCreativeParams(form([2, 3], true, false), true)),
    V4_3_texts_1_head_3_descs: fix(placementCreativeParams(form([2, 3], false, true), true)),
  };
  const out = {};
  for (const [name, params] of Object.entries(cases)) {
    out[name] = { rules: params.asset_feed_spec.asset_customization_rules.map((r) => Object.keys(r).join(",")), descriptions: (params.asset_feed_spec.descriptions || []).length, titles: (params.asset_feed_spec.titles || []).length };
    try { out[name].result = await graphPost(`/${accountId}/adcreatives`, session.accessToken, { ...params, execution_options: ["validate_only"] }); }
    catch (e) { out[name].error = String(e?.graphResponse?.error?.error_user_msg || e?.message || e).slice(0, 260); }
  }
  res.status(200).json(out);
}
