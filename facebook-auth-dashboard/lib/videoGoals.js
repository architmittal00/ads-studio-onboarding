// Performance goals that only take video ads: Meta refuses an image or other non-video ad in such an ad set with
// "Non-video post is not valid for Video Views performance goal" (code 100, subcode 1815503).
export const VIDEO_VIEW_GOALS = ["THRUPLAY", "VIDEO_VIEWS", "TWO_SECOND_CONTINUOUS_VIDEO_VIEWS", "CONTINUOUS_VIDEO_VIEWS"];

export const isVideoViewGoal = (goal) => VIDEO_VIEW_GOALS.includes(String(goal || ""));

/** Meta's refusal of a non-video ad in a video-views ad set. */
export const NON_VIDEO_REFUSAL = /\b1815503\b|Non-video post is not valid|post without video/i;
