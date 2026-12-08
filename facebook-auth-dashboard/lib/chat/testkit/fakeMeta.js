// A fake Meta ad account for end-to-end conversation tests: realistic structure (5 campaigns, 12 ad sets, 360 ads with a long tail of tiny spenders, reused names),
// deterministic daily numbers, and a handler for the few Graph endpoints the chat reads (account, lists, entity, insights with filtering / sort / breakdowns).
// Dates are relative to `today` so the same scenarios run on any day. Nothing here touches the network.

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 100000) / 100000; };
export const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const eachDay = (since, until) => { const out = []; for (let d = since; d <= until; d = addDays(d, 1)) out.push(d); return out; };

export const CAMPAIGN_NAMES = [
  "SR1201_StudioBagru_Apparel_2026_Sales_AO_India_CPP_Interest_ABO_3_NOV_2026",
  "SR1201_StudioBagru_Apparel_2026_Sales_AO_India_CPP_ASC+_ABO_26June_2026_DPA",
  "SR1201_StudioBagru_Apparel_2026_Sales_AO_India_CPP_ASC+_CBO_26June_2026_Scalling",
  "SR1201_StudioBagru_Apparel_2026_Sales_AO_India_CPP_LAL_CBO_21_October_2026_DPA",
  "SR1201_StudioBagru_Apparel_2026_Sales_AO_India_CPP_LAL_CBO_21_September_2026",
];
const ADSET_NAMES = [
  ["AAA | Jackets | 3 Nov", "AAA | INT - Fashion Designers | 10 Nov", "AAA | INT - Engage Shoppers & Online Shopping | 10 Nov"],
  ["ASC+ | Catalogue | June 26", "AAA | june 26"],
  ["Creative Testing | 17 Nov", "AAA | Jackets | 3 Nov"],
  ["22/9/26 | 12:20 | PM | TOF | 1 % value pixel", "22/9/26 | 12:20 | PM | Catalogue"],
  ["22/9/26 | 12:20 | PM | TOF | 1 % value pixel", "29/9/26 | 17:20 | PM | Under 1,099 _All Products"],
];

export function makeAccount({ today, accountId = "act_789408628919163" }) {
  const id = String(accountId).replace(/^act_/, "");
  const state = { today, accountId: `act_${id}`, writes: [] };
  const campaigns = CAMPAIGN_NAMES.map((name, i) => ({ id: `12025000000${i + 1}0001`, name, objective: "OUTCOME_SALES", budget: i % 2 ? { daily_budget: "400000" } : null, created: addDays(today, -120 + i * 20) }));
  const adsets = [];
  ADSET_NAMES.forEach((names, ci) => names.forEach((name, k) => adsets.push({ id: `12025000${ci + 1}${k + 1}00002`, name, campaignId: campaigns[ci].id, budget: ci % 2 ? null : { daily_budget: String(300000 + k * 100000) }, created: addDays(today, -110 + ci * 18 + k * 3) })));
  const ads = [];
  const total = 360;
  for (let n = 0; n < total; n++) {
    const adset = adsets[n % adsets.length];
    const rank = n + 1;
    const weight = 1 / Math.pow(rank, 0.9);
    const startOff = -Math.floor(20 + hash(`s${n}`) * 120);
    const ended = hash(`e${n}`) < 0.2 && n > 30;
    const endOff = ended ? -Math.floor(2 + hash(`d${n}`) * 40) : 0;
    let name = `prs_Jackets_pre_ces_Video_${n}_cee_${(n % 28) + 1}Nov`;
    if (n === 40 || n === 53) name = "prs_Jackets_pre_ces_CAT_cee_3Nov"; // the same name twice, in different ad sets
    if (n === 3) name = "prs_Jackets_pre_ces_Video | Hook 2_cee_6Nov";
    ads.push({ id: `12025${String(n + 1).padStart(4, "0")}00003`, name, adsetId: adset.id, campaignId: adset.campaignId, weight, start: addDays(today, startOff), end: addDays(today, endOff), url: `https://thestudiobagru.com/products/${["reversible-quilted-jacket", "jacket-set", "winter-coat", "collections/jackets"][n % 4]}` });
  }
  const sumW = ads.reduce((t, a) => t + a.weight, 0);
  const DAILY_SPEND = 50000;

  /** The base measures of one ad on one day (0 outside its active window). */
  const day = (ad, d) => {
    if (d < ad.start || d > ad.end || d > today) return null;
    const noise = 0.6 + hash(`${ad.id}${d}`) * 0.8;
    const spend = (DAILY_SPEND * ad.weight / sumW) * noise;
    const cpm = 220 + hash(`c${ad.id}`) * 120;
    const impressions = (spend / cpm) * 1000;
    const freq = 1.2 + hash(`f${ad.id}`) * 0.9;
    const clicks = impressions * (0.03 + hash(`k${ad.id}`) * 0.03);
    const atc = clicks * (0.08 + hash(`a${ad.id}`) * 0.05);
    const purchases = atc * (0.1 + hash(`p${ad.id}`) * 0.1);
    const aov = 1500 + hash(`v${ad.id}`) * 400;
    return { spend, impressions, reach: impressions / freq, clicks, atc, purchases, revenue: purchases * aov };
  };
  const zero = () => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, atc: 0, purchases: 0, revenue: 0 });
  const add = (a, b) => { for (const k of Object.keys(a)) a[k] += b[k] || 0; return a; };
  const rowOf = (base, extra) => {
    const r2 = (v) => String(Math.round(v * 100) / 100);
    const reach = base.reach * (extra.multiDay ? 0.85 : 1);
    return {
      ...extra.ids, date_start: extra.since, date_stop: extra.until,
      spend: r2(base.spend), impressions: String(Math.round(base.impressions)), reach: String(Math.round(reach)), frequency: r2(reach ? base.impressions / reach : 0),
      inline_link_clicks: String(Math.round(base.clicks)), clicks: String(Math.round(base.clicks * 1.2)),
      actions: [{ action_type: "omni_add_to_cart", value: String(Math.round(base.atc)) }, { action_type: "omni_purchase", value: String(Math.round(base.purchases)) }, { action_type: "landing_page_view", value: String(Math.round(base.clicks * 0.9)) }],
      action_values: [{ action_type: "omni_purchase", value: r2(base.revenue) }],
    };
  };
  const idsOf = (level, ad) => ({
    campaign: { campaign_id: ad.campaignId, campaign_name: campaigns.find((c) => c.id === ad.campaignId).name },
    adset: { campaign_id: ad.campaignId, campaign_name: campaigns.find((c) => c.id === ad.campaignId).name, adset_id: ad.adsetId, adset_name: adsets.find((s) => s.id === ad.adsetId).name },
    ad: { campaign_id: ad.campaignId, campaign_name: campaigns.find((c) => c.id === ad.campaignId).name, adset_id: ad.adsetId, adset_name: adsets.find((s) => s.id === ad.adsetId).name, ad_id: ad.id, ad_name: ad.name },
    account: {},
  }[level]);
  const keyOf = (level, ad) => (level === "account" ? "acct" : level === "campaign" ? ad.campaignId : level === "adset" ? ad.adsetId : ad.id);

  const BREAKDOWN_SEGMENTS = {
    impression_device: [[{ impression_device: "android_smartphone" }, 0.74], [{ impression_device: "iphone" }, 0.24], [{ impression_device: "desktop" }, 0.02]],
    publisher_platform: [[{ publisher_platform: "instagram", platform_position: "instagram_reels" }, 0.34], [{ publisher_platform: "instagram", platform_position: "feed" }, 0.24], [{ publisher_platform: "facebook", platform_position: "facebook_reels" }, 0.22], [{ publisher_platform: "facebook", platform_position: "feed" }, 0.2]],
    age: [[{ age: "25-34", gender: "female" }, 0.4], [{ age: "35-44", gender: "female" }, 0.3], [{ age: "18-24", gender: "male" }, 0.2], [{ age: "45-54", gender: "male" }, 0.1]],
  };

  function insights(params) {
    const level = params.level || "account";
    const tr = params.time_range || { since: addDays(today, -6), until: today };
    const since = tr.since; const until = tr.until > today ? today : tr.until;
    const daily = String(params.time_increment) === "1";
    const filters = Array.isArray(params.filtering) ? params.filtering : [];
    const pass = (ad) => filters.every((f) => {
      if (f.field === "campaign.id") return f.value.includes(ad.campaignId);
      if (f.field === "adset.id") return f.value.includes(ad.adsetId);
      if (f.field === "ad.id") return f.value.includes(ad.id);
      return true; // effective_status filters: every ad is reported
    });
    const groups = new Map(); // key (+ day / segment) -> { base, ids, d }
    const days = eachDay(since, until);
    const breakdown = String(params.breakdowns || "").split(",")[0];
    const segs = BREAKDOWN_SEGMENTS[breakdown] || BREAKDOWN_SEGMENTS[String(params.breakdowns || "").split(",").find((b) => BREAKDOWN_SEGMENTS[b])] || null;
    for (const ad of ads) {
      if (!pass(ad)) continue;
      for (const d of days) {
        const b = day(ad, d);
        if (!b) continue;
        for (const [seg, share] of segs || [[{}, 1]]) {
          const k = `${keyOf(level, ad)}|${daily ? d : ""}|${JSON.stringify(seg)}`;
          const g = groups.get(k) || { base: zero(), ids: { ...idsOf(level, ad), ...seg }, d };
          const scaled = Object.fromEntries(Object.entries(b).map(([m, v]) => [m, v * share]));
          add(g.base, scaled); groups.set(k, g);
        }
      }
    }
    let rows = [...groups.values()].map((g) => rowOf(g.base, { ids: g.ids, since: daily ? g.d : since, until: daily ? g.d : until, multiDay: !daily && days.length > 1 }));
    if (Array.isArray(params.sort) && params.sort.includes("spend_descending")) rows.sort((a, b) => Number(b.spend) - Number(a.spend));
    if (params.limit && Number(params.limit) < rows.length && Array.isArray(params.sort)) rows = rows.slice(0, Number(params.limit));
    return { data: rows };
  }

  const effective = (e) => (e.end && e.end < today ? "PAUSED" : "ACTIVE");
  function list(kind, params) {
    const filt = (Array.isArray(params.filtering) ? params.filtering : []).find((f) => f.field === "name" && f.operator === "CONTAIN");
    let items = kind === "campaigns"
      ? campaigns.map((c) => ({ id: c.id, name: c.name, effective_status: "ACTIVE", objective: c.objective, ...(c.budget || {}), created_time: `${c.created}T10:00:00+0530` }))
      : kind === "adsets"
        ? adsets.map((s) => ({ id: s.id, name: s.name, effective_status: "ACTIVE", campaign: { name: campaigns.find((c) => c.id === s.campaignId).name }, ...(s.budget || {}), created_time: `${s.created}T10:00:00+0530` }))
        : ads.map((a) => ({ id: a.id, name: a.name, effective_status: effective(a), adset: { name: adsets.find((s) => s.id === a.adsetId).name }, campaign: { name: campaigns.find((c) => c.id === a.campaignId).name }, created_time: `${a.start}T10:00:00+0530` }));
    if (filt) items = items.filter((e) => String(e.name).toLowerCase().includes(String(filt.value).toLowerCase()));
    return { data: items };
  }

  async function graphGet(path, token, params = {}) {
    const p = String(path);
    if (p === `/${state.accountId}`) return { name: "Studio Bagru", currency: "INR", timezone_name: "Asia/Kolkata" };
    const m = p.match(new RegExp(`^/${state.accountId}/(\\w+)$`));
    if (m) {
      if (m[1] === "insights") return insights(params);
      if (["campaigns", "adsets", "ads"].includes(m[1])) return list(m[1], params);
      return { data: [] };
    }
    const one = p.match(/^\/(\d+)$/);
    if (one) {
      const e = campaigns.find((c) => c.id === one[1]) || adsets.find((s) => s.id === one[1]) || ads.find((a) => a.id === one[1]);
      if (!e) throw new Error("(#803) Some of the aliases you requested do not exist");
      const st = state.writes.filter((w) => w.id === e.id).pop();
      return { id: e.id, name: e.name, status: st?.status || "ACTIVE", effective_status: st?.status || "ACTIVE", account_id: id, ...(e.budget || {}), ...(st?.daily_budget ? { daily_budget: st.daily_budget } : {}) };
    }
    return { data: [] };
  }
  async function graphPost(path, token, params = {}) { state.writes.push({ id: String(path).replace(/^\//, ""), ...params }); return { success: true }; }

  return { state, campaigns, adsets, ads, graphGet, graphPost, insights, day };
}
