import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet, graphPost } from "@/lib/facebookGraph";
import { cleanRec, recordRecActions } from "@/lib/recLogDb";
import { NON_VIDEO_REFUSAL, singleVideoFit } from "@/lib/videoGoals";
import { CREATIVE_MISMATCH, createCompatibleCreative, describeMismatch, planCompatibleCreative, readSourceCreative } from "@/lib/adCreativeClone";

// Same id-format guard as entity-action.js — both ids below land directly in
// a Graph API URL path or POST body.
const VALID_ID = /^\d+$/;

// Creates one new ad that's an exact replica of an existing one — the new ad
// points at the SAME creative, by id, rather than re-creating it (same
// reasoning as pages/api/fb/adsets-list.js's ?adsetId= comment, applied to a
// single ad instead of a whole ad set's worth of them): a creative is a
// standalone, reusable Graph object, and re-deriving its full spec to clone
// it would be a much larger, riskier surface than this needs — including for
// anything this app has no special handling for today (a partnership/
// branded-content ad, a dynamic creative, asset_feed_spec, …), which this
// approach reproduces correctly for free since nothing about the creative
// itself is touched. The source ad's creative id is re-fetched here rather
// than trusted from the client, so this endpoint's own Graph call is the
// only thing that decides what actually gets duplicated.
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) {
    return res.status(401).json({ error: "Not authenticated" });
  }

  // `rec` (optional): present when an ad is pushed from a recommendation — the push is then logged (lib/recLogDb.js).
  // `newCreative: true`: the person agreed to a new, simpler creative because Meta refused to reuse the original one for this
  // campaign; `reuseCreativeId`: one made for an earlier copy of the same ad, used again for this one.
  const { accountId, sourceAdId, destinationAdsetId, name, status, rec, newCreative, reuseCreativeId } = req.body || {};
  // Paused unless the caller explicitly asks for ACTIVE (the UI's "Launch as" choice).
  const adStatus = status === "ACTIVE" ? "ACTIVE" : "PAUSED";

  if (!accountId || !VALID_ID.test(String(sourceAdId)) || !VALID_ID.test(String(destinationAdsetId))) {
    return res.status(400).json({ error: "accountId, sourceAdId, and destinationAdsetId are required" });
  }

  const token = session.accessToken;
  const logPush = async ({ newAdId, name: adName, error }) => {
    if (!rec) return;
    const r = cleanRec(rec) || {};
    await recordRecActions(session, [
      {
        rec: r,
        accountId: String(accountId),
        entityType: "ad",
        entityId: newAdId || String(sourceAdId),
        entityName: adName || r.entityName,
        action: "PUSH_AD",
        field: "ad_added_to_adset",
        oldValue: null,
        newValue: adStatus,
        success: !error,
        error: error ? String(error).slice(0, 1000) : null,
        details: { sourceAdId: String(sourceAdId), destinationAdsetId: String(destinationAdsetId), pushed: !error, requestedStatus: adStatus, score: rec?.score ?? null, creativeId: rec?.creativeId ?? null },
      },
    ]);
  };

  try {
    const source = await graphGet(`/${sourceAdId}`, token, { fields: "name,creative{id}" });
    if (!source.creative?.id) {
      await logPush({ error: "This ad has no creative to duplicate." });
      return res.status(400).json({ error: "This ad has no creative to duplicate." });
    }
    // Paused by default, same safety pattern as every other object this app
    // creates (pages/api/fb/launch-campaign.js, pages/api/fb/launch-strategy.js)
    // — a duplicate is reviewed in Ads Manager before it can spend anything —
    // unless the user chose to launch it active.
    const adName = (name && name.trim()) || `${source.name} - Copy`;
    let creativeId = source.creative.id;
    let madeCreative = null;
    if (reuseCreativeId && VALID_ID.test(String(reuseCreativeId))) {
      creativeId = String(reuseCreativeId);
    } else if (newCreative === true) {
      madeCreative = await createCompatibleCreative(token, accountId, await readSourceCreative(token, source.creative.id), adName);
      creativeId = madeCreative.id;
    }
    let json;
    try {
      json = await graphPost(`/${accountId}/ads`, token, { name: adName, adset_id: destinationAdsetId, creative: { creative_id: creativeId }, status: adStatus });
    } catch (adErr) {
      // Meta won't take this creative for that campaign's objective: nothing is created, the person is asked first.
      if (newCreative !== true && !reuseCreativeId && CREATIVE_MISMATCH.test(adErr.message || "")) {
        let src = null;
        try { src = await readSourceCreative(token, source.creative.id); } catch { /* still explain the refusal */ }
        const info = await describeMismatch(token, { destinationAdsetId, source: src, adName });
        return res.status(409).json({ error: `${info.reason} (Meta: ${adErr.message})`, needsNewCreative: true, ...info });
      }
      // An image (or other non-video) ad in an ad set that optimizes for video views: no creative change can fix this.
      if (NON_VIDEO_REFUSAL.test(adErr.message || "")) {
        // A flexible ad that holds several videos can be offered as a single-video ad: the first video with the first text, headline, button and link
        // (the person confirms first; the others are not carried over). Anything else that is not a single video cannot be fixed by a new creative.
        if (newCreative !== true && !reuseCreativeId) {
          let src = null;
          try { src = await readSourceCreative(token, source.creative.id); } catch { /* falls through to the plain refusal */ }
          const plan = src?.asset_feed_spec && (src.asset_feed_spec.videos || []).length > 1 ? planCompatibleCreative(src, adName) : null;
          if (plan?.kind === "video") {
            let adsetInfo = null;
            try { adsetInfo = await graphGet(`/${destinationAdsetId}`, token, { fields: "name,campaign{name,objective}" }); } catch { /* the message works without it */ }
            const where = adsetInfo?.name ? `\u201c${adsetInfo.name}\u201d${adsetInfo.campaign?.name ? ` (in the campaign \u201c${adsetInfo.campaign.name}\u201d)` : ""}` : "that ad set";
            return res.status(409).json({
              error: `Meta won\u2019t take this ad in ${where}: it holds ${src.asset_feed_spec.videos.length} videos in one flexible ad, and a Video views campaign only takes a single video. (Meta: ${adErr.message})`,
              needsNewCreative: true, reason: `This ad holds ${src.asset_feed_spec.videos.length} videos in one flexible ad, but ${where} is under a Video views campaign, which only takes a single video.`,
              canRebuild: true, plan: plan.summary, adsetName: adsetInfo?.name || "", objective: adsetInfo?.campaign?.objective || "",
            });
          }
        }
        let adset = null;
        try { adset = await graphGet(`/${destinationAdsetId}`, token, { fields: "name,optimization_goal,campaign{name,objective}" }); } catch { /* the message works without it */ }
        // what the source really is: "2 videos in one flexible ad" is not a single video even though it is all video
        let fit = null;
        try { fit = singleVideoFit((await graphGet(`/${source.creative.id}`, token, { fields: "object_type,video_id,object_story_spec,asset_feed_spec{videos,images}" }))); } catch { /* the message works without it */ }
        const where = adset?.name ? `\u201c${adset.name}\u201d${adset.campaign?.name ? ` (in the campaign \u201c${adset.campaign.name}\u201d)` : ""}` : "that ad set";
        // which of the two rules refused it: the campaign's objective or the ad set's performance goal
        const byObjective = /1885873|ad format must be/i.test(adErr.message || "");
        return res.status(422).json({
          notVideo: true,
          error: `\u201c${source.name}\u201d ${fit?.videos > 1 ? `has ${fit.videos} videos in one flexible ad, so it isn\u2019t a single-video ad` : "isn\u2019t a single-video ad"}, but ${where} ${byObjective ? "is under a campaign whose objective is Video views" : "optimizes for video views (ThruPlay)"}, which only takes single-video ads. Use a version with exactly one video, or pick an ad set in a campaign with another objective (for example Traffic or Sales). (Meta: ${adErr.message})`,
        });
      }
      throw adErr;
    }
    await logPush({ newAdId: json.id, name: adName });
    res.status(200).json({ success: true, id: json.id, status: adStatus, ...(madeCreative ? { newCreativeId: madeCreative.id, newCreativeSummary: madeCreative.summary } : {}) });
  } catch (err) {
    await logPush({ error: err.message || "Request failed" });
    res.status(err.graphResponse ? 400 : 500).json({ error: err.message || "Request failed" });
  }
}
