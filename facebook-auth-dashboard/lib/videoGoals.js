// Performance goals that only take video ads: Meta refuses an image or other non-video ad in such an ad set with
// "Non-video post is not valid for Video Views performance goal" (code 100, subcode 1815503).
export const VIDEO_VIEW_GOALS = ["THRUPLAY", "VIDEO_VIEWS", "TWO_SECOND_CONTINUOUS_VIDEO_VIEWS", "CONTINUOUS_VIDEO_VIEWS"];

export const isVideoViewGoal = (goal) => VIDEO_VIEW_GOALS.includes(String(goal || ""));

/** Meta's refusal of a non-video ad in a video-views ad set. */
// Two refusals, one cause: the destination only takes video ads. 1815503 is the AD SET'S performance goal (ThruPlay / video views);
// 1885873 is the CAMPAIGN'S objective ("video views": "the ad format must be single video").
export const NON_VIDEO_REFUSAL = /\b1815503\b|\b1885873\b|Non-video post is not valid|post without video|ad format must be (?:a )?(?:"|\u201c)?single video/i;

/**
 * Can this creative go where only a SINGLE video is accepted (a video-views / ThruPlay goal or objective)? -> { fits: true | false | null, videos: number | null }.
 * One video (a video post, a video_id, or an asset feed with exactly one video and no images) fits. An image / link / carousel ad does not, and neither does a
 * flexible / multi-asset creative with several videos or a mix of videos and images (Meta: "Ad format must be single video"). null = cannot be told.
 */
export function singleVideoFit(creative) {
  const c = creative || {};
  const oss = c.object_story_spec || {};
  const afs = c.asset_feed_spec;
  if (afs) {
    const v = (afs.videos || []).length; const i = (afs.images || []).length;
    if (v === 1 && !i) return { fits: true, videos: 1 };
    return { fits: false, videos: v };
  }
  if (oss.video_data || c.video_id || c.object_type === "VIDEO") return { fits: true, videos: 1 };
  if (oss.link_data || oss.photo_data) return { fits: false, videos: 0 };
  return { fits: null, videos: null };
}
