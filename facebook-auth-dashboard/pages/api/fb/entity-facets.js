import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet } from "@/lib/facebookGraph";
import { fetchAdsBatchForListing, adTypeTags } from "@/lib/adCopy";
import { conversionEventOf, ctaTypesOf } from "@/lib/copyAdsFilters";

const MAX_IDS = 600;
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// What Custom Views filters on beyond the insight numbers, for an exact list of entities (read in the background once a person adds such a filter):
//   level "ad"    -> { [adId]: { adTypes, ctas, conversionEvent } }   (creative: ad type + call-to-action buttons; ad set: what it is optimised for)
//   level "adset" -> { [adsetId]: { conversionEvent } }
// body: { level, ids: [...] } (at most 600 ids). The Meta token of the signed-in person decides what can be read.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });
  const { level, ids } = req.body || {};
  if (!["ad", "adset"].includes(level)) return res.status(400).json({ error: "level must be ad or adset" });
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: "ids is required" });
  const clean = [...new Set(ids.map(String).filter((id) => /^\d+$/.test(id)))].slice(0, MAX_IDS);
  const facets = {};
  const failures = [];
  await Promise.all(chunk(clean, 50).map(async (batch) => {
    try {
      if (level === "ad") {
        const got = await fetchAdsBatchForListing(session.accessToken, batch);
        for (const ad of Object.values(got || {})) if (ad?.id) facets[ad.id] = { adTypes: adTypeTags(ad), ctas: ctaTypesOf(ad), conversionEvent: conversionEventOf(ad.adset) };
      } else {
        const got = await graphGet("", session.accessToken, { ids: batch.join(","), fields: "optimization_goal,promoted_object{custom_event_type,custom_event_str,custom_conversion_id}" });
        for (const a of Object.values(got || {})) if (a?.id) facets[a.id] = { conversionEvent: conversionEventOf(a) };
      }
    } catch (e) { failures.push(e.message); }
  }));
  return res.status(200).json({ facets, ...(failures.length ? { error: `Some could not be read (${failures[0]})` } : {}) });
}
