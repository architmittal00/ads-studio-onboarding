import { graphGet, graphPost } from "../facebookGraph";

// "Duplicate this ad set N times in the same campaign": the copy is made by Meta (/copies), so targeting, budget, optimization and the ads come across exactly as they are.
// Copies are always created paused. The spec carries ids only; the ad set is read from Meta again before anything is written.

const ID = /^\d{5,}$/;
const MAX_COPIES = 5;
const plain = (x) => String(x || "").replace(/^act_/, "");

export async function computeCopy({ token, accountId, spec }) {
  if (!ID.test(String(spec?.adsetId || ""))) return { error: "I cannot tell which ad set to duplicate." };
  const copies = Math.round(Number(spec.copies) || 1);
  if (copies < 1 || copies > MAX_COPIES) return { error: `I can make 1 to ${MAX_COPIES} copies at a time.` };
  const adset = await graphGet(`/${spec.adsetId}`, token, { fields: "id,name,account_id,effective_status,campaign_id,campaign{name},ads.limit(50){id}" });
  if (plain(adset.account_id) !== plain(accountId)) return { error: "That ad set does not belong to the ad account of this conversation." };
  return { adset, copies, adCount: (adset.ads?.data || []).length };
}

export function describeCopy(c) {
  const n = c.copies;
  return [
    `**${c.adset.name}** (ad set in the campaign ${c.adset.campaign?.name || "this campaign"})`,
    `- ${n} ${n === 1 ? "copy" : "copies"}, named "${c.adset.name} - Copy 1"${n > 1 ? ` to "- Copy ${n}"` : ""}, in the same campaign`,
    `- Targeting, budget, goal and ${c.adCount ? `the ${c.adCount} ${c.adCount === 1 ? "ad" : "ads"}` : "ads"} are copied as they are`,
    "- The copies are created paused, so nothing spends until you turn them on",
  ].join("\n");
}

export async function runCopy({ token, accountId, spec }) {
  const c = await computeCopy({ token, accountId, spec });
  if (c.error) return { ok: false, error: c.error };
  const made = [];
  for (let i = 1; i <= c.copies; i++) {
    try {
      const r = await graphPost(`/${spec.adsetId}/copies`, token, { campaign_id: c.adset.campaign_id, deep_copy: true, status_option: "PAUSED", rename_options: { rename_suffix: ` - Copy ${i}` } });
      made.push(r.copied_adset_id || r.ad_object_ids?.[0]?.copied_id || "created");
    } catch (err) {
      const so = made.length ? `${made.length} of ${c.copies} copies were made before it stopped. ` : "";
      return { ok: false, error: `Meta did not accept the copy: ${err.message || "error"}. ${so}Check the campaign in Ads Manager.` };
    }
  }
  return { ok: true, ids: made, done: `Done. ${made.length} paused ${made.length === 1 ? "copy" : "copies"} of ${c.adset.name} ${made.length === 1 ? "was" : "were"} created in the same campaign: "${c.adset.name} - Copy 1"${made.length > 1 ? ` to "- Copy ${made.length}"` : ""}. Tell me which audiences to put on each.` };
}
