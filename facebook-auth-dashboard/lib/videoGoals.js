// Performance goals that only take video ads: Meta refuses an image or other non-video ad in such an ad set with
// "Non-video post is not valid for Video Views performance goal" (code 100, subcode 1815503).
export const VIDEO_VIEW_GOALS = ["THRUPLAY", "VIDEO_VIEWS", "TWO_SECOND_CONTINUOUS_VIDEO_VIEWS", "CONTINUOUS_VIDEO_VIEWS"];

export const isVideoViewGoal = (goal) => VIDEO_VIEW_GOALS.includes(String(goal || ""));

/** Meta's refusal of a non-video ad in a video-views ad set. */
// Two refusals, one cause: the destination only takes video ads. 1815503 is the AD SET'S performance goal (ThruPlay / video views);
// 1885873 is the CAMPAIGN'S objective ("video views": "the ad format must be single video").
export const NON_VIDEO_REFUSAL = /\b1815503\b|\b1885873\b|Non-video post is not valid|post without video|ad format must be (?:a )?(?:"|\u201c)?single video/i;
