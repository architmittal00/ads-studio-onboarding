import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet } from "@/lib/facebookGraph";
import { singleVideoFit } from "@/lib/videoGoals";

// Whether each ad is a SINGLE video, for the Duplicate ads pop-up: a video-views ad set / campaign only takes single-video ads (an asset feed with several videos does not fit). One Graph call for
// all ads. `isVideo` is true / false, or null when it can't be told (a mixed flexible creative, or an existing post).
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const ids = String(req.query.ids || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!ids.length || ids.length > 50 || !ids.every((id) => /^\d+$/.test(id))) return res.status(400).json({ error: "ids (up to 50 ad ids) required" });
  try {
    const data = await graphGet("", session.accessToken, { ids: ids.join(","), fields: "creative{object_type,video_id,object_story_spec,asset_feed_spec{videos,images}}" });
    const types = {}; const multiVideo = {};
    for (const id of ids) {
      const c = data?.[id]?.creative;
      if (!c) { types[id] = null; continue; }
      const fit = singleVideoFit(c);
      const isVideo = fit.fits;
      if (fit.videos > 1) multiVideo[id] = fit.videos; // several videos in one flexible ad: can be offered as a single-video copy
      types[id] = isVideo;
    }
    res.setHeader("Cache-Control", "private, max-age=60");
    res.status(200).json({ types, multiVideo });
  } catch (err) {
    res.status(err.graphResponse ? 400 : 500).json({ error: err.message });
  }
}
