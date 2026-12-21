// Google Ads (read-only for now): who the signed-in person can reach, and one account's performance for a date range.
// Access comes from the main Google sign-in (lib/googleTest.js flow): when GOOGLE_ADS_DEVELOPER_TOKEN is set, the sign-in also asks for the
// `adwords` scope and keeps Google's refresh token inside the encrypted session cookie (pages/api/auth/[...nextauth].js). It never reaches the browser.
// Env: GOOGLE_ADS_DEVELOPER_TOKEN (required), GOOGLE_ADS_LOGIN_CUSTOMER_ID (optional manager id to try first), GOOGLE_ADS_API_VERSION (optional, e.g. v26).
import { getToken } from "next-auth/jwt";
import { AD_UNITS as AD_UNIT_ORDER } from "./googlePlan/metrics";

export const ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
export const adsConfigured = () => !!(process.env.GOOGLE_ADS_DEVELOPER_TOKEN && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const VERSION = () => process.env.GOOGLE_ADS_API_VERSION || "v26";

export class AdsError extends Error { constructor(message, status = 500) { super(message); this.status = status; } }

/** A working Google access token for this request's session. Refreshes with the stored refresh token when the old one has expired. */
export async function adsAccessToken(req) {
  if (!adsConfigured()) throw new AdsError("Google Ads is not set up on this site yet (the developer token is missing).", 503);
  const t = await getToken({ req }).catch(() => null);
  if (!t?.googleEmail) throw new AdsError("Not authenticated", 401);
  if (!t.gRefresh) throw new AdsError("Sign in with Google again to allow Google Ads access.", 403);
  if (t.gAccess && Number(t.gExpires) > Date.now() + 60_000) return t.gAccess;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: t.gRefresh }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new AdsError("Google Ads access has expired. Sign out and sign in with Google again.", 403);
  return j.access_token;
}

const base = () => `https://googleads.googleapis.com/${VERSION()}`;
function headers(token, loginId) {
  return { Authorization: `Bearer ${token}`, "developer-token": process.env.GOOGLE_ADS_DEVELOPER_TOKEN, "Content-Type": "application/json", ...(loginId ? { "login-customer-id": String(loginId) } : {}) };
}
async function call(url, init) {
  const res = await fetch(url, init);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    const detail = e?.details?.[0]?.errors?.[0]?.message || e?.message || `HTTP ${res.status}`;
    throw new AdsError(`Google Ads: ${String(detail).slice(0, 240)}`, res.status === 401 || res.status === 403 ? 403 : 502);
  }
  return j;
}

/** Runs a GAQL query -> flat array of result rows (every page). */
export async function gaql(token, customerId, loginId, query) {
  const out = []; let pageToken;
  for (let i = 0; i < 50; i++) {
    const j = await call(`${base()}/customers/${customerId}/googleAds:search`, { method: "POST", headers: headers(token, loginId), body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }) });
    out.push(...(j.results || []));
    pageToken = j.nextPageToken; if (!pageToken) break;
  }
  return out;
}

/** Every advertiser account (not manager) the person can open: [{ id, name, loginId, currency, manager: false }]. A manager's clients come with that manager as loginId. */
export async function listAdsAccounts(token) {
  const first = process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID ? String(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID).replace(/\D/g, "") : "";
  const listed = await call(`${base()}/customers:listAccessibleCustomers`, { headers: headers(token) });
  const roots = [...new Set([first, ...(listed.resourceNames || []).map((r) => r.split("/")[1])].filter(Boolean))];
  const seen = new Map(), notes = [];
  await Promise.all(roots.map(async (root) => {
    try {
      const rows = await gaql(token, root, root, "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, customer_client.status, customer_client.currency_code FROM customer_client WHERE customer_client.status = 'ENABLED'");
      for (const r of rows) {
        const c = r.customerClient || {};
        if (c.manager || seen.has(String(c.id))) continue;
        seen.set(String(c.id), { id: String(c.id), name: c.descriptiveName || `Account ${c.id}`, loginId: root, currency: c.currencyCode || "" });
      }
    } catch (e) { notes.push(`${root}: ${e.message}`); }
  }));
  return { accounts: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)), notes, roots };
}

const TYPE_LABEL = { SEARCH: "Search", DISPLAY: "Display", SHOPPING: "Shopping", VIDEO: "Video", PERFORMANCE_MAX: "Performance Max", DEMAND_GEN: "Demand Gen", MULTI_CHANNEL: "App", SMART: "Smart", LOCAL: "Local", TRAVEL: "Travel", HOTEL: "Hotel" };
// The "Report Row" (ad unit) names the reference report uses: SERP, Dgen, Perfmax, Shopping, ...
const AD_UNIT = { SEARCH: "SERP", DEMAND_GEN: "Dgen", PERFORMANCE_MAX: "Perfmax", SHOPPING: "Shopping", VIDEO: "Video", DISPLAY: "Display", MULTI_CHANNEL: "App", SMART: "Smart", LOCAL: "Local", TRAVEL: "Travel", HOTEL: "Hotel" };
const ZERO = () => ({ cost: 0, impressions: 0, clicks: 0, conversions: 0, value: 0, videoViews: 0 });
const add = (a, r) => { a.cost += r.cost; a.impressions += r.impressions; a.clicks += r.clicks; a.conversions += r.conversions; a.value += r.value; a.videoViews += r.videoViews; return a; };

const flat = (r) => {
  const ch = r.campaign?.advertisingChannelType;
  return {
    date: r.segments?.date || "", id: String(r.campaign?.id || ""), name: r.campaign?.name || "", status: r.campaign?.status || "", channel: ch || "",
    type: TYPE_LABEL[ch] || String(ch || "Other"), adUnit: AD_UNIT[ch] || TYPE_LABEL[ch] || String(ch || "Other"),
    cost: Number(r.metrics?.costMicros || 0) / 1e6, impressions: Number(r.metrics?.impressions || 0), clicks: Number(r.metrics?.clicks || 0),
    conversions: Number(r.metrics?.conversions || 0), value: Number(r.metrics?.conversionsValue || 0), videoViews: Number(r.metrics?.videoTrueviewViews || r.metrics?.videoViews || 0),
  };
};

/** Pure: GAQL campaign rows (one per campaign per day, or per campaign) -> { totals, byType, byAdUnit, campaigns, daily } (cost in the account's currency). */
export function summarise(rows) {
  const daily = rows.map(flat).filter((c) => c.cost > 0 || c.impressions > 0 || c.clicks > 0).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const camp = new Map(), byTypeMap = new Map(), unitMap = new Map(); const totals = ZERO();
  for (const d of daily) {
    add(camp.get(d.id) || camp.set(d.id, { id: d.id, name: d.name, status: d.status, type: d.type, adUnit: d.adUnit, ...ZERO() }).get(d.id), d);
    add(totals, d);
    add(unitMap.get(d.adUnit) || unitMap.set(d.adUnit, { adUnit: d.adUnit, type: d.type, ...ZERO() }).get(d.adUnit), d);
  }
  const campaigns = [...camp.values()].sort((a, b) => b.cost - a.cost);
  for (const c of campaigns) { const t = byTypeMap.get(c.type) || byTypeMap.set(c.type, { type: c.type, campaigns: 0, ...ZERO() }).get(c.type); add(t, c); t.campaigns++; }
  const rank = (u) => { const i = AD_UNIT_ORDER.indexOf(u); return i < 0 ? 99 : i; };
  return { totals, byType: [...byTypeMap.values()].sort((a, b) => b.cost - a.cost), byAdUnit: [...unitMap.values()].sort((a, b) => rank(a.adUnit) - rank(b.adUnit) || a.adUnit.localeCompare(b.adUnit)), campaigns, daily };
}

/** One account's numbers for since..until (YYYY-MM-DD), a row per campaign per day. */
export async function accountSummary(token, { customerId, loginId, since, until }) {
  const id = String(customerId).replace(/\D/g, "");
  const base = "campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value";
  const q = (extra) => `SELECT ${base}${extra} FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}'`;
  // video views are a nice-to-have for the Video block: when this API version does not know the field the report is made without them
  const rows = await gaql(token, id, loginId, q(", metrics.video_trueview_views")).catch((e) => { if (/unrecognized field|video_trueview/i.test(e.message)) return gaql(token, id, loginId, q("")); throw e; });
  const meta = await gaql(token, id, loginId, "SELECT customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer LIMIT 1").catch(() => []);
  const c = meta[0]?.customer || {};
  return { accountId: id, accountName: c.descriptiveName || `Account ${id}`, currency: c.currencyCode || "", timeZone: c.timeZone || "", since, until, ...summarise(rows) };
}

/** Throws unless this token can open the account (the Google Ads API itself says no for accounts the person cannot see). */
export async function assertAccess(token, customerId, loginId) {
  await gaql(token, String(customerId).replace(/\D/g, ""), loginId, "SELECT customer.id FROM customer LIMIT 1").catch((e) => { throw new AdsError(`You do not have access to that Google Ads account. ${e.message}`, 403); });
}
