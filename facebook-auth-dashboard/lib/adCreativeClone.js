import { graphGet, graphPost } from "./facebookGraph";
import { objectiveLabel } from "./campaignLaunch";

// Duplicating an ad normally points the new ad at the SAME creative (by id). Meta refuses that when the creative's type doesn't
// suit the destination campaign's objective, e.g. a flexible-format creative (several images and texts, "automatic format",
// Shop features) in an Awareness campaign: "Creative and objective mismatch" (code 100, subcode 1815159). The fix is a NEW,
// simpler creative built from the source's own assets, which Meta accepts there (a plain image or video creative was
// accepted in the same Awareness ad set). It is only ever created after the person confirms it (pages/api/fb/duplicate-ad.js).

/** Meta's refusal of a creative that doesn't match the campaign's objective. */
export const CREATIVE_MISMATCH = /\b1815159\b|Creative and objective mismatch|creative type that matches the objective/i;

const CREATIVE_FIELDS = "id,name,object_type,object_story_spec,asset_feed_spec,url_tags,effective_object_story_id";

export const readSourceCreative = (token, creativeId) => graphGet(`/${creativeId}`, token, { fields: CREATIVE_FIELDS });

/**
 * What a replacement creative would be, or null when this kind can't be rebuilt automatically (e.g. a creative that is an
 * existing post). `payload` is what is sent to Meta; `summary` is what the person is shown before agreeing.
 */
export function planCompatibleCreative(source, adName) {
  const name = `${adName} - Creative`;
  const oss = source.object_story_spec || {};
  const keepTags = source.url_tags ? { url_tags: source.url_tags } : {};
  const afs = source.asset_feed_spec;

  if (afs) {
    const link = afs.link_urls?.[0]?.website_url;
    if (!oss.page_id || !link) return null;
    const who = { page_id: oss.page_id, ...(oss.instagram_user_id ? { instagram_user_id: oss.instagram_user_id } : {}) };
    const message = afs.bodies?.[0]?.text || "";
    const headline = afs.titles?.[0]?.text || "";
    const description = afs.descriptions?.[0]?.text || "";
    const cta = { type: afs.call_to_action_types?.[0] || "LEARN_MORE", value: { link } };
    const video = afs.videos?.[0];
    const image = afs.images?.[0];
    const counts = `${(afs.images || []).length + (afs.videos || []).length} image/video, ${(afs.bodies || []).length} text${(afs.bodies || []).length === 1 ? "" : "s"}`;
    const thumb = video?.thumbnail_hash ? { image_hash: video.thumbnail_hash } : video?.thumbnail_url ? { image_url: video.thumbnail_url } : null;
    if (video?.video_id && thumb) {
      return {
        kind: "video",
        summary: `a standard video ad made from the first video and the first text of the flexible-format creative (it has ${counts}; the others are not carried over)`,
        payload: { name, object_story_spec: { ...who, video_data: { video_id: video.video_id, ...thumb, message, ...(headline ? { title: headline } : {}), ...(description ? { link_description: description } : {}), call_to_action: cta } }, ...keepTags },
      };
    }
    if (image?.hash || image?.url) {
      return {
        kind: "image",
        summary: `a standard image ad made from the first image and the first text of the flexible-format creative (it has ${counts}; the others are not carried over)`,
        payload: { name, object_story_spec: { ...who, link_data: { ...(image.hash ? { image_hash: image.hash } : { picture: image.url }), link, message, ...(headline ? { name: headline } : {}), ...(description ? { description } : {}), call_to_action: cta } }, ...keepTags },
      };
    }
    return null;
  }

  if (oss.link_data || oss.video_data) {
    // A copy of the same ad content as a fresh creative, without the automatic enhancements the old one had opted into.
    return { kind: "copy", summary: "a new creative with the same image or video, text and button, without the automatic enhancements", payload: { name, object_story_spec: oss, ...keepTags } };
  }
  return null;
}

/** Why Meta refused, in plain words, for the confirmation question. */
export async function describeMismatch(token, { destinationAdsetId, source, adName }) {
  let adset = null;
  try { adset = await graphGet(`/${destinationAdsetId}`, token, { fields: "name,campaign{name,objective}" }); } catch { /* the message works without it */ }
  const plan = source ? planCompatibleCreative(source, adName) : null;
  const where = adset ? `“${adset.name}”${adset.campaign?.objective ? ` (${objectiveLabel(adset.campaign.objective)} campaign)` : ""}` : "that ad set";
  const flexible = !!source?.asset_feed_spec;
  const reason = flexible
    ? `Meta won’t let this ad run in ${where}: its creative is a flexible-format one (several images and texts, automatic format), and that campaign’s objective doesn’t accept it.`
    : `Meta won’t let this ad run in ${where}: its creative doesn’t match that campaign’s objective.`;
  return { reason, canRebuild: !!plan, plan: plan?.summary || "", adsetName: adset?.name || "", objective: adset?.campaign?.objective || "" };
}

/** Creates the replacement creative; returns its id. Throws if this kind can't be rebuilt. */
export async function createCompatibleCreative(token, accountId, source, adName) {
  const plan = planCompatibleCreative(source, adName);
  if (!plan) throw new Error("This kind of creative can’t be rebuilt automatically. Open it in Ads Manager and create a version for that campaign.");
  const json = await graphPost(`/${accountId}/adcreatives`, token, plan.payload);
  return { id: json.id, summary: plan.summary };
}
