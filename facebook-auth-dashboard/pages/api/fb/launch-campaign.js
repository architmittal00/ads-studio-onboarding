import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet, graphPost } from "@/lib/facebookGraph";
import { buildGenericCampaignPayload, buildGenericAdsetPayload, adsetPayloadVariants, toMinorUnits } from "@/lib/campaignLaunch";

// General-purpose campaign/ad-set creation for the Launch tab — separate
// from pages/api/fb/launch-strategy.js (which stays hardwired to the fixed
// STRATEGIES list for the Figure Out Strategy flow) so neither path can
// break the other. Exactly one of `campaign` (create a new one) or
// `existingCampaignId` (attach the new ad set to it) is provided. The
// "duplicate an existing ad set" entry point mostly lives client-side —
// pages/api/fb/adsets-list.js's ?adsetId= detail fetch pre-fills the same
// `adset` fields this endpoint takes from a source ad set's live settings
// instead of the Indian-D2C defaults, so this endpoint never needs to know a
// launch *started* from a duplicate — except for `duplicateAds`: the source
// ad set's own ads (also resolved by that same detail fetch), re-created
// here under the new ad set once it exists, each pointing at its original
// creative by id rather than a freshly re-created one (see adsets-list.js's
// comment for why).
//
// Same safety pattern as launch-strategy.js: everything is created PAUSED
// first regardless of the requested final status, only flipped to ACTIVE in
// a last step and only if every create succeeded — and only the objects
// *this request created* are touched, never a pre-existing campaign passed
// in via `existingCampaignId`. Streams newline-delimited JSON for the same
// reason (live progress instead of one blocking response).
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) {
    return res.status(401).json({ error: "Not authenticated" });
  }

  const { accountId, campaign, existingCampaignId, budgetStrategy, budgetType, budgetAmount, adset, duplicateAds, status, adsetSourceStatus } = req.body || {};
  const adsToCreate = Array.isArray(duplicateAds) ? duplicateAds.filter((a) => a?.creativeId) : [];

  if (!accountId || !adset?.name || !adset?.optimizationGoal) {
    return res.status(400).json({ error: "accountId and adset (with name, optimizationGoal) are required" });
  }
  if (!campaign && !existingCampaignId) {
    return res.status(400).json({ error: "Either campaign (to create one) or existingCampaignId is required" });
  }
  if (campaign && existingCampaignId) {
    return res.status(400).json({ error: "Provide only one of campaign or existingCampaignId, not both" });
  }
  if (campaign && !campaign.name) {
    return res.status(400).json({ error: "campaign.name is required" });
  }

  // A budget amount is only actually spent somewhere when this request is
  // creating a CBO campaign (budget lands on the campaign) or the ad set
  // itself is ABO (budget lands on the ad set) — attaching to an existing
  // CBO campaign needs no amount at all, since that campaign already funds
  // every ad set under it and Meta rejects a budget set on the ad set too.
  const budgetIsUsed = (campaign && budgetStrategy === "CBO") || budgetStrategy === "ABO";
  const budget = parseFloat(budgetAmount);
  if (budgetIsUsed && (!budget || budget <= 0)) {
    return res.status(400).json({ error: "budgetAmount must be a positive number" });
  }
  const budgetAmountMinorUnits = budget > 0 ? toMinorUnits(budget) : undefined;
  const finalStatus = status === "ACTIVE" ? "ACTIVE" : "PAUSED";
  // "AS_IS" (duplicating an ad set): the copy keeps the original's status. The ad set goes live only if the original was
  // active, and so does each ad that was active. Everything is still created paused first and switched on at the end.
  const asIs = status === "AS_IS";

  res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" });
  // `counts` ({ done, total }) is optional: the ad-creation loop sends it so the screen can show "12 of 37 ads".
  function progress(message, counts) {
    res.write(`${JSON.stringify({ type: "progress", message, ...(counts || {}) })}\n`);
  }
  function finish(body) {
    res.write(`${JSON.stringify({ type: "done", ...body })}\n`);
    res.end();
  }

  const token = session.accessToken;
  const steps = [];
  let overallSuccess = true;
  let campaignId = existingCampaignId || null;
  let weCreatedCampaign = false;

  if (campaign) {
    const campaignPayload = buildGenericCampaignPayload({ ...campaign, budgetStrategy, budgetType, budgetAmountMinorUnits });
    progress(`Creating campaign: ${campaignPayload.name}…`);
    try {
      const json = await graphPost(`/${accountId}/campaigns`, token, campaignPayload);
      campaignId = json.id;
      weCreatedCampaign = true;
      steps.push({ type: "campaign", label: "Campaign", name: campaignPayload.name, success: true, id: campaignId });
    } catch (err) {
      return finish({
        success: false,
        accountId,
        steps: [...steps, { type: "campaign", label: "Campaign", name: campaignPayload.name, success: false, error: err.message }],
      });
    }
  }

  // The ad set's bid strategy mirrors the campaign's choice when we created
  // one (Meta expects these consistent, especially under CBO) — falls back
  // to buildGenericAdsetPayload's own BID_STRATEGY default when attaching to
  // an existing campaign, whose bid strategy this request never fetched.
  const adsetPayload = buildGenericAdsetPayload({
    ...adset,
    campaignId,
    bidStrategy: campaign?.bidStrategy,
    budgetStrategy,
    budgetType,
    budgetAmountMinorUnits,
  });
  progress(`Creating ad set: ${adsetPayload.name}…`);
  let adsetId = null;
  try {
    // A custom conversion is written differently inside a catalog campaign than in an ordinary one, so look at the
    // campaign it goes into and try the likelier shape first; a refusal ("Promoted Object Invalid") moves on to the next.
    let catalog = false;
    if (existingCampaignId && adsetPayload.promoted_object?.custom_conversion_id) {
      try { catalog = !!(await graphGet(`/${existingCampaignId}`, token, { fields: "promoted_object" }))?.promoted_object?.product_catalog_id; } catch { /* decide by trial instead */ }
    }
    const variants = adsetPayloadVariants(adsetPayload, { catalog, pixelRule: adset.customPixelRule || "" });
    let json;
    const refusals = [];
    for (let i = 0; i < variants.length; i++) {
      try {
        json = await graphPost(`/${accountId}/adsets`, token, variants[i]);
        break;
      } catch (err) {
        refusals.push(err.message || "");
        const again = i < variants.length - 1 && /subcode 1885014|Promoted Object Invalid/i.test(err.message || "");
        if (!again) throw refusals.length > 1 ? new Error(`${refusals[0]} (then tried ${refusals.length - 1} other way${refusals.length > 2 ? "s" : ""} of setting the conversion; last answer: ${err.message})`) : err;
        progress("Meta refused the conversion setting; trying another way…");
      }
    }
    adsetId = json.id;
    steps.push({ type: "adset", label: "Ad set", name: adsetPayload.name, campaignId, success: true, id: adsetId });
  } catch (err) {
    overallSuccess = false;
    steps.push({ type: "adset", label: "Ad set", name: adsetPayload.name, campaignId, success: false, error: err.message });
  }

  // "Duplicate an ad set" means its ads too (pages/api/fb/adsets-list.js's
  // ?adsetId= detail fetch already resolved each one's existing creative id)
  // — each new Ad just points at that same creative by id rather than
  // re-creating it; see that file's comment for why. Can't run without a
  // real ad set id, so skipped entirely if the ad set itself failed above.
  const createdAdIds = [];
  const adIdsToActivate = [];
  if (adsetId && adsToCreate.length > 0) {
    // A few at a time instead of strictly one after another — ads are independent of each
    // other. Results are applied in the original order so the steps list reads the same.
    const AD_CREATE_CONCURRENCY = 5;
    let adsDone = 0;
    progress(`Creating ${adsToCreate.length} ad${adsToCreate.length === 1 ? "" : "s"}…`, { done: 0, total: adsToCreate.length });
    for (let start = 0; start < adsToCreate.length; start += AD_CREATE_CONCURRENCY) {
      const batch = adsToCreate.slice(start, start + AD_CREATE_CONCURRENCY);
      const results = await Promise.allSettled(
        batch.map((ad) =>
          graphPost(`/${accountId}/ads`, token, {
            name: ad.name,
            adset_id: adsetId,
            creative: { creative_id: ad.creativeId },
            status: "PAUSED",
          })
        )
      );
      results.forEach((r, k) => {
        const ad = batch[k];
        if (r.status === "fulfilled") {
          createdAdIds.push(r.value.id);
          if (finalStatus === "ACTIVE" || (asIs && ad.status === "ACTIVE")) adIdsToActivate.push(r.value.id);
          steps.push({ type: "ad", label: "Ad", name: ad.name, success: true, id: r.value.id });
        } else {
          overallSuccess = false;
          steps.push({ type: "ad", label: "Ad", name: ad.name, success: false, error: r.reason?.message || "Request failed" });
        }
      });
      adsDone += batch.length;
      progress(`Creating ads: ${adsDone} of ${adsToCreate.length}`, { done: adsDone, total: adsToCreate.length });
    }
  }

  const activateAdset = finalStatus === "ACTIVE" || (asIs && adsetSourceStatus === "ACTIVE");
  if ((activateAdset || adIdsToActivate.length > 0) && overallSuccess) {
    progress("Activating…");
    try {
      // Never flips a pre-existing campaign the user attached to — only
      // what this request itself created.
      if (weCreatedCampaign && finalStatus === "ACTIVE") await graphPost(`/${campaignId}`, token, { status: "ACTIVE" });
      if (activateAdset) await graphPost(`/${adsetId}`, token, { status: "ACTIVE" });
      await Promise.all(adIdsToActivate.map((id) => graphPost(`/${id}`, token, { status: "ACTIVE" })));
      steps.push({ type: "activation", label: "Activated", success: true });
    } catch (err) {
      overallSuccess = false;
      steps.push({
        type: "activation",
        label: "Activation",
        success: false,
        error: `Created successfully but failed to activate: ${err.message}. Everything is sitting paused in Ads Manager — activate it manually when ready.`,
      });
    }
  }

  finish({ success: overallSuccess, accountId, steps });
}
