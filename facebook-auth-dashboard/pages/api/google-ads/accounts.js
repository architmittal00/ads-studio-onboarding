import { adsAccessToken, listAdsAccounts, AdsError } from "@/lib/googleAds";

// The Google Ads accounts the signed-in person can open (needs Google sign-in with Google Ads access; see lib/googleAds.js).
export default async function handler(req, res) {
  try {
    const token = await adsAccessToken(req);
    return res.status(200).json(await listAdsAccounts(token));
  } catch (e) {
    return res.status(e instanceof AdsError ? e.status : 500).json({ error: e.message });
  }
}
