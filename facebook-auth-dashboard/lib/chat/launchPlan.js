import { graphGet, graphGetAllPages, graphPost } from "../facebookGraph";
import { adsetPayloadVariants } from "../campaignLaunch";
import { buildGenericAdsetPayload, buildGenericCampaignPayload, toMinorUnits } from "../campaignLaunch";
import { searchDetailedTargeting } from "../metaInterestSearch";

// Launching a campaign from the chat. The person describes it in words; a model turns the words into a PLAN (this file's shape), and everything after that is code:
//  - cleanPlan: the model's plan reduced to values the launcher accepts (nothing is trusted as it came);
//  - reviewPlan: names found in the ad account (custom audiences, pixel, the ad whose creative is reused), defaults applied, and what is still missing turned into questions;
//  - describePlan: the exact thing that would be created, in words, for the person to confirm;
//  - executePlan: the same payload builders the Launch tab uses (lib/campaignLaunch.js), everything created PAUSED, nothing activated, nothing deleted.
// What is not supported yet is said so, never silently left out.

export const MAX_ADSETS = 10;
export const MAX_ADS = 5;
const ID = /^\d{5,}$/;

/** Objectives the chat can build, with the performance goals each allows (the first goal is the default). */
export const OBJECTIVES = {
  SALES: { meta: "OUTCOME_SALES", label: "Sales", goals: { purchases: { opt: "OFFSITE_CONVERSIONS", event: "PURCHASE", pixel: true, label: "purchases" }, purchase_value: { opt: "VALUE", event: "PURCHASE", pixel: true, label: "purchase value" }, add_to_cart: { opt: "OFFSITE_CONVERSIONS", event: "ADD_TO_CART", pixel: true, label: "add to cart" }, initiate_checkout: { opt: "OFFSITE_CONVERSIONS", event: "INITIATE_CHECKOUT", pixel: true, label: "initiate checkout" }, landing_page_views: { opt: "LANDING_PAGE_VIEWS", pixel: true, label: "landing page views" }, link_clicks: { opt: "LINK_CLICKS", label: "link clicks" } } },
  TRAFFIC: { meta: "OUTCOME_TRAFFIC", label: "Traffic", goals: { landing_page_views: { opt: "LANDING_PAGE_VIEWS", pixel: true, label: "landing page views" }, link_clicks: { opt: "LINK_CLICKS", label: "link clicks" } } },
  AWARENESS: { meta: "OUTCOME_AWARENESS", label: "Awareness", goals: { reach: { opt: "REACH", label: "reach" }, impressions: { opt: "IMPRESSIONS", label: "impressions" } } },
};

const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, max) : null);
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const list = (v, max, each = 120) => (Array.isArray(v) ? [...new Set(v.map((x) => str(typeof x === "string" ? x : x?.name, each)).filter(Boolean))].slice(0, max) : []);
const pick = (v, allowed) => { const k = String(v || "").trim().toLowerCase().replace(/[\s-]+/g, "_"); return allowed.find((a) => a.toLowerCase() === k) || null; };

/** The model's plan, reduced to what the launcher understands. Anything else is dropped. */
export function cleanPlan(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const c = p.campaign && typeof p.campaign === "object" ? p.campaign : {};
  const objective = pick(c.objective, Object.keys(OBJECTIVES));
  const mode = pick(c.budget_mode, ["ABO", "CBO"]);
  const adsets = (Array.isArray(p.adsets) ? p.adsets : []).slice(0, MAX_ADSETS).map((a) => {
    const x = a && typeof a === "object" ? a : {};
    const au = x.audience && typeof x.audience === "object" ? x.audience : {};
    const kind = pick(au.kind, ["custom", "interests", "broad", "advantage_plus"]);
    const countries = (Array.isArray(x.countries) ? x.countries : []).map((k) => String(k || "").trim().toUpperCase()).filter((k) => /^[A-Z]{2}$/.test(k));
    const ageMin = num(x.age_min, 13, 65); const ageMax = num(x.age_max, 13, 65);
    return {
      name: str(x.name, 120),
      audience: { kind, names: list(au.names, 10), exclude: list(au.exclude, 10) },
      countries: [...new Set(countries)].slice(0, 10),
      age_min: ageMin, age_max: ageMax && (!ageMin || ageMax >= ageMin) ? ageMax : null,
      gender: pick(x.gender, ["all", "male", "female"]),
      goal: pick(x.goal, ["purchases", "purchase_value", "add_to_cart", "initiate_checkout", "landing_page_views", "link_clicks", "reach", "impressions"]),
      budget_amount: num(x.budget_amount, 1, 100000000),
      pixel: str(x.pixel, 120),
      custom_conversion: str(x.custom_conversion, 120),
    };
  });
  const ads = (Array.isArray(p.ads) ? p.ads : []).slice(0, MAX_ADS).map((a) => ({ name: str(a?.name, 120), copy_from_ad: str(a?.copy_from_ad, 200), copy_from_ad_id: /^\d{8,}$/.test(String(a?.copy_from_ad_id || "")) ? String(a.copy_from_ad_id) : null })).filter((a) => a.copy_from_ad || a.copy_from_ad_id);
  return {
    campaign: { existing_id: ID.test(String(c.existing_campaign_id || c.existing_id || "")) ? String(c.existing_campaign_id || c.existing_id) : null, name: str(c.name, 120), objective, budget_mode: mode, budget_period: pick(c.budget_period, ["DAILY", "LIFETIME"]), budget_amount: num(c.budget_amount, 1, 100000000) },
    adsets, ads,
    unsupported: list(p.unsupported, 6, 200),
  };
}

/** The ad account's custom audiences (customer lists, website, engagement, lookalikes) with Meta's size range. Cached for one request in env.cache. */
export function fetchAudiences(env) {
  return (env.cache.audiences ||= graphGetAllPages(`/${env.accountId}/customaudiences`, env.token, { fields: "id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound,time_updated,time_created", limit: 200 }).then((r) => r.data || []).catch(() => []));
}
const compact = (n) => (n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1e3 ? `${Math.round(n / 100) / 10}K` : String(n));
/** Meta's size range in words. Meta reports "1000" for anything at or under 1,000 and -1 when it has no estimate. */
export function sizeText(a) {
  const lo = Number(a.approximate_count_lower_bound); const hi = Number(a.approximate_count_upper_bound);
  if (!(hi > 0) && !(lo > 0)) return "no size estimate yet";
  if (hi <= 1000) return "1,000 or fewer (too small to deliver, or still filling)";
  return lo > 0 && lo !== hi ? `${compact(lo)} to ${compact(hi)} people` : `about ${compact(hi)} people`;
}
export const TYPE_WORDS = { WEBSITE: "website visitors", ENGAGEMENT: "engagement", LOOKALIKE: "lookalike", CUSTOM: "customer list", IG_BUSINESS: "Instagram", CLAIM: "catalog" };

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** One item of `items` for a typed name: the exact name, else the only one that contains it (or is contained in it). { hit } or { options } (none or several). */
export function findByName(items, typed) {
  const k = norm(typed);
  if (!k) return { options: [] };
  const exact = items.filter((i) => norm(i.name) === k);
  if (exact.length === 1) return { hit: exact[0] };
  const near = exact.length ? exact : items.filter((i) => norm(i.name).includes(k) || (norm(i.name).length >= 4 && k.includes(norm(i.name))));
  return near.length === 1 ? { hit: near[0] } : { options: near.slice(0, 5) };
}

const money = (currency, n) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 2 }).format(n); } catch { return `${n}`; } };
const dateTag = (d = new Date()) => d.toISOString().slice(0, 10);

/**
 * Looks the plan up in the ad account and fills in the obvious. -> { plan (with ids and defaults), questions: [text], notes: [text], ready }
 * `env` = { token, accountId, currency, cache } (cache keeps the account's audiences / pixels between turns of one request).
 */
export async function reviewPlan(rawPlan, env) {
  const plan = cleanPlan(rawPlan);
  const questions = []; const notes = [];
  // Questions with a short, known set of answers also come as tappable options (the person can still type anything).
  const choices = [];
  const choose = (id, title, options) => { if (options.length && !choices.some((x) => x.id === id)) choices.push({ id, title, options: options.slice(0, 8) }); };
  const c = plan.campaign;
  if (c.existing_id) {
    // adding ad sets to a campaign that is already in the account: its goal, budget type and name come from Meta
    try {
      const e = await graphGet(`/${c.existing_id}`, env.token, { fields: "id,name,objective,daily_budget,lifetime_budget,account_id" });
      if (String(e.account_id).replace(/^act_/, "") !== String(env.accountId).replace(/^act_/, "")) throw new Error("other account");
      c.name = e.name; c.objective = Object.keys(OBJECTIVES).find((k) => OBJECTIVES[k].meta === e.objective) || null;
      c.budget_mode = e.daily_budget || e.lifetime_budget ? "CBO" : "ABO";
      if (c.budget_mode === "CBO") { c.budget_amount = Number(e.daily_budget || e.lifetime_budget) / 100; c.budget_period = e.daily_budget ? "DAILY" : "LIFETIME"; }
      if (!c.objective) questions.push(`The campaign "${e.name}" has a goal the chat cannot add ad sets to. Use the Launch tab.`);
    } catch { c.existing_id = null; questions.push("I could not open that campaign in this ad account. What is its name?"); }
  }
  // Proposing a NEW campaign whose name is already taken in this account: say so before anything is made (the person may have meant "add to it").
  if (!c.existing_id && c.name) {
    try {
      const r = await graphGet(`/${env.accountId}/campaigns`, env.token, { fields: "id,name,created_time", filtering: JSON.stringify([{ field: "name", operator: "EQUAL", value: c.name }]), limit: 5 });
      const same = (r.data || []).filter((x) => String(x.name).trim().toLowerCase() === c.name.toLowerCase());
      if (same.length) notes.push(`A campaign called "${c.name}" already exists in this account (created ${String(same[0].created_time || "").slice(0, 10) || "earlier"}). This would make a second one. To put ad sets into the existing campaign instead, say "add to the existing campaign".`);
    } catch { /* the check is a courtesy */ }
  }
  const obj = c.objective ? OBJECTIVES[c.objective] : null;
  if (!obj) choose("goal", "Campaign goal", [{ label: "Sales", send: "Sales" }, { label: "Traffic", send: "Traffic" }, { label: "Awareness", send: "Awareness" }]);
  if (!obj) questions.push("What is the goal of the campaign: **Sales**, **Traffic** or **Awareness**? (Leads, app installs and engagement campaigns are not available in the chat yet: use the Launch tab for those.)");
  if (!c.budget_mode) choose("budget_mode", "Where the budget sits", [{ label: "On each ad set (ABO)", send: "ABO, budget on each ad set" }, { label: "On the campaign (CBO)", send: "CBO, budget on the campaign" }]);
  if (!c.budget_mode) questions.push("Where should the budget sit: on **each ad set** (ABO) or on the **campaign** (CBO)?");
  if (c.budget_mode === "CBO") {
    if (!c.budget_amount) questions.push("What is the campaign budget, and is it daily or lifetime? (for example ₹3,000 a day)");
    else c.budget_period ||= "DAILY";
  }
  if (!plan.adsets.length) questions.push("How many ad sets should it have, and who should each one target? (for example: 3 ad sets, each a custom audience)");

  const needAudiences = plan.adsets.some((a) => a.audience.kind === "custom" || a.audience.exclude.length);
  const audiences = needAudiences ? await fetchAudiences(env) : [];
  const needPixel = obj && plan.adsets.length > 0; // also read for the summary: it names the pixel it will use
  const pixels = needPixel ? await (env.cache.pixels ||= graphGetAllPages(`/${env.accountId}/adspixels`, env.token, { fields: "id,name", limit: 100 }).then((r) => r.data || []).catch(() => [])) : [];

  // "optimise for <a custom conversion>": looked up in the account (a saved custom conversion carries its own event, so it needs no event type and no pixel choice)
  const wantsCC = plan.adsets.some((a) => a.custom_conversion);
  const conversions = wantsCC ? await (env.cache.conversions ||= graphGetAllPages(`/${env.accountId}/customconversions`, env.token, { fields: "id,name,pixel{id}", limit: 100 }).then((r) => r.data || []).catch(() => [])) : [];

  plan.adsets.forEach((a, i) => {
    const n = i + 1; const who = plan.adsets.length > 1 ? `Ad set ${n}` : "The ad set";
    a.countries = a.countries.length ? a.countries : ["IN"];
    if (!a.name) a.name = null; // named below, once the audience is known
    // audience
    const au = a.audience;
    const pre = plan.adsets.length > 1 ? `${who}: ` : "";
    if (!au.kind) choose(`aud_kind_${n}`, `${who === "The ad set" ? "Ad set" : who} audience`, [{ label: "Custom audience", send: `${pre}custom audience` }, { label: "Interests", send: `${pre}interests` }, { label: "Broad (Advantage+)", send: `${pre}broad, Advantage+` }]);
    if (!au.kind) questions.push(`${who}: who should it target? A **custom audience** (tell me which), **interests**, or **broad** (Advantage+)?`);
    au.resolved = []; au.excluded = [];
    if (au.kind === "custom") {
      if (!au.names.length) choose("aud_pick", "Custom audience", audiences.slice(0, 8).map((x) => ({ label: x.name, send: `${plan.adsets.length > 1 ? "all ad sets: " : ""}${x.name}` })));
      if (!au.names.length) questions.push(`${who}: which custom audience? ${audiences.length ? `Some in this account: ${audiences.slice(0, 6).map((x) => x.name).join(", ")}.` : ""}`);
      for (const typed of au.names) {
        const f = findByName(audiences, typed);
        if (f.hit) au.resolved.push({ id: f.hit.id, name: f.hit.name });
        else { if (f.options.length) choose(`aud_amb_${typed}`, `Which "${typed}"?`, f.options.map((x) => ({ label: x.name, send: x.name }))); questions.push(`${who}: ${f.options.length ? `"${typed}" matches more than one audience (${f.options.map((x) => x.name).join(", ")}). Which one?` : `I could not find a custom audience called "${typed}" in this ad account. What is it called?`}`); }
      }
    }
    if (au.kind === "interests" && !au.names.length) questions.push(`${who}: which interests?`);
    for (const typed of au.exclude) {
      const f = findByName(audiences, typed);
      if (f.hit) au.excluded.push({ id: f.hit.id, name: f.hit.name });
      else questions.push(`${who}: I could not find an audience to exclude called "${typed}". What is it called?`);
    }
    // goal
    const goalKey = a.goal || Object.keys(obj?.goals || {})[0] || null;
    const goal = obj && goalKey ? obj.goals[goalKey] : null;
    if (obj && a.goal && !goal) { notes.push(`${who}: "${a.goal.replace(/_/g, " ")}" is not a goal for a ${obj.label} campaign, so I used ${Object.values(obj.goals)[0].label}.`); a.goal = null; }
    a.goal = obj ? (goal ? goalKey : Object.keys(obj.goals)[0]) : a.goal;
    // custom conversion goal
    if (a.custom_conversion) {
      const f = findByName(conversions, a.custom_conversion);
      if (f.hit) { a.customConversionId = f.hit.id; a.customConversionName = f.hit.name; a.pixelId = f.hit.pixel?.id || null; a.goal = obj?.goals.purchases ? "purchases" : a.goal; }
      else { if (f.options.length) choose(`cc_${n}`, "Custom conversion", f.options.map((x) => ({ label: x.name, send: `${pre}${x.name}` }))); else choose(`cc_${n}`, "Custom conversion", conversions.slice(0, 8).map((x) => ({ label: x.name, send: `${pre}${x.name}` }))); questions.push(`${who}: ${f.options.length ? `"${a.custom_conversion}" matches more than one custom conversion (${f.options.map((x) => x.name).join(", ")}). Which one?` : `I could not find a custom conversion called "${a.custom_conversion}". This account has: ${conversions.slice(0, 12).map((x) => x.name).join(", ") || "none"}.`}`); }
    }
    // pixel
    const g = obj && a.goal ? obj.goals[a.goal] : null;
    if (g?.pixel && !a.customConversionId) {
      if (a.pixel) {
        const f = findByName(pixels, a.pixel);
        if (f.hit) a.pixelId = f.hit.id; else questions.push(`${who}: I could not find a pixel called "${a.pixel}". ${pixels.length ? `This account has: ${pixels.map((x) => x.name).join(", ")}.` : ""}`);
      } else if (pixels.length === 1) a.pixelId = pixels[0].id;
      else if (pixels.length > 1) { choose(`pixel_${n}`, "Pixel", pixels.slice(0, 8).map((x) => ({ label: x.name, send: `${pre}pixel ${x.name}` }))); questions.push(`${who}: which pixel should it track conversions with? This account has: ${pixels.map((x) => x.name).join(", ")}.`); }
      else questions.push(`${who}: this goal needs a pixel and the account has none I can use. Pick a goal that does not need one (link clicks), or set a pixel up first.`);
    }
    // budget
    if (c.budget_mode === "ABO" && !a.budget_amount) questions.push(`${who}: what daily budget? (for example ₹500 a day)`);
  });
  for (const a of plan.adsets) if (a.pixelId) a.pixelName = (pixels.find((x) => String(x.id) === String(a.pixelId)) || {}).name || null;
  // the same question for several ad sets is asked once
  const seen = new Set();
  for (let k = 0; k < questions.length; k++) {
    const generic = questions[k].replace(/^Ad set \d+: /, "");
    if (/^Ad set \d+: which custom audience\?/.test(questions[k])) {
      if (seen.has("aud")) { questions.splice(k--, 1); continue; }
      seen.add("aud"); questions[k] = `${plan.adsets.length > 1 ? "For each ad set: w" : "W"}hich custom audience? ${generic.replace(/^which custom audience\? ?/, "")}`.trim();
    }
  }
  // "all the same" budget, asked once instead of once per ad set
  if (c.budget_mode === "ABO") {
    const missing = plan.adsets.filter((a) => !a.budget_amount);
    if (missing.length > 1) {
      for (let k = questions.length - 1; k >= 0; k--) if (/what daily budget\?/.test(questions[k])) questions.splice(k, 1);
      questions.push("What daily budget for each ad set? (one amount for all of them, or one per ad set)");
    }
  }
  // ads whose creative is reused
  for (const ad of plan.ads) {
    // an ad picked from a ranking is known by its id: names repeat across ad sets, an id does not
    if (ad.copy_from_ad_id) {
      try {
        const x = await graphGet(`/${ad.copy_from_ad_id}`, env.token, { fields: "id,name,account_id,creative{id}" });
        if (String(x.account_id).replace(/^act_/, "") !== String(env.accountId).replace(/^act_/, "")) throw new Error("other account");
        if (!x.creative?.id) { questions.push(`The ad "${x.name}" has no creative I can reuse. Pick another one.`); continue; }
        ad.creativeId = x.creative.id; ad.sourceName = x.name; ad.sourceId = x.id; ad.name ||= x.name; ad.copy_from_ad ||= x.name;
      } catch { questions.push(`I could not open that ad (id ${ad.copy_from_ad_id}) in this ad account. Pick another one.`); }
      continue;
    }
    try {
      const r = await graphGet(`/${env.accountId}/ads`, env.token, { fields: "id,name,creative{id}", filtering: JSON.stringify([{ field: "name", operator: "CONTAIN", value: ad.copy_from_ad }]), limit: 25 });
      let f = findByName((r.data || []).filter((x) => x.creative?.id), ad.copy_from_ad);
      if (!f.hit && f.options.length > 1 && f.options.every((x) => x.name === f.options[0].name)) f = { hit: f.options[0], options: [] }; // several ads with one and the same name: that is one ad to the person
      if (f.hit) { ad.creativeId = f.hit.creative.id; ad.sourceName = f.hit.name; ad.sourceId = f.hit.id; ad.name ||= f.hit.name; }
      else questions.push(f.options.length ? `"${ad.copy_from_ad}" matches more than one ad (${f.options.map((x) => x.name).join(", ")}). Which one should I copy?` : `I could not find an ad called "${ad.copy_from_ad}" to copy. What is it called? (or say "no ads" and add them later)`);
    } catch { questions.push(`I could not look up the ad "${ad.copy_from_ad}" in Meta just now. Try again in a moment.`); }
  }
  // interests are looked up in Meta's own search; the top result is shown in the summary so the person can correct it
  for (const a of plan.adsets) {
    if (a.audience.kind !== "interests") continue;
    a.audience.interests = [];
    for (const typed of a.audience.names) {
      try {
        const found = await searchDetailedTargeting(env.token, env.accountId, typed, { limit: 5 });
        const best = findByName(found, typed).hit || found[0];
        if (best) a.audience.interests.push({ id: best.id, name: best.name, type: best.type || "interests" });
        else questions.push(`I could not find an interest called "${typed}". Try another word for it.`);
      } catch { questions.push(`I could not search Meta for "${typed}" just now. Try again in a moment.`); }
    }
  }
  // names
  if (obj) c.name ||= `${obj.label} - ${dateTag()}`;
  plan.adsets.forEach((a, i) => {
    const tag = a.audience.kind === "custom" ? a.audience.resolved.map((x) => x.name).join(" + ") : a.audience.kind === "interests" ? (a.audience.interests || []).map((x) => x.name).join(" + ") : a.audience.kind === "advantage_plus" ? "Advantage+" : a.audience.kind === "broad" ? "Broad" : "";
    a.name ||= `${c.name || "Campaign"} - Ad set ${i + 1}${tag ? ` - ${tag}` : ""}`.slice(0, 120);
  });
  if (plan.unsupported.length) notes.push(`Not available in the chat yet, so left out: ${plan.unsupported.join("; ")}.`);
  return { plan, questions, choices, notes, ready: !questions.length && !!obj && plan.adsets.length > 0 };
}

const budgetText = (plan, currency) => {
  const c = plan.campaign;
  if (c.budget_mode === "CBO") return `${money(currency, c.budget_amount)} ${c.budget_period === "LIFETIME" ? "lifetime" : "a day"}, shared across the ad sets by Meta`;
  const total = plan.adsets.reduce((s, a) => s + (a.budget_amount || 0), 0);
  return `${money(currency, total)} a day in total, set on each ad set`;
};

/** The thing that would be created, in words. */
export function describePlan(plan, currency) {
  const c = plan.campaign; const obj = OBJECTIVES[c.objective];
  const lines = [`**${c.existing_id ? "Adding to the existing campaign" : "Campaign"}:** ${c.name}`, `- Goal: ${obj.label} · budget on ${c.budget_mode === "CBO" ? "the campaign (CBO)" : "each ad set (ABO)"} · ${budgetText(plan, currency)}`];
  plan.adsets.forEach((a, i) => {
    const au = a.audience;
    const who = au.kind === "custom" ? `custom audience ${au.resolved.map((x) => x.name).join(" + ")}` : au.kind === "interests" ? `interests ${(au.interests || []).map((x) => x.name).join(", ")}` : au.kind === "advantage_plus" ? "Advantage+ audience" : "broad (no audience set)";
    const ex = au.excluded.length ? `, excluding ${au.excluded.map((x) => x.name).join(" + ")}` : "";
    const g = obj.goals[a.goal];
    lines.push(`${i + 1}. **${a.name}** · ${who}${ex} · ${a.countries.join(", ")} · ages ${a.age_min || 18}–${a.age_max || 65}${a.gender && a.gender !== "all" ? ` · ${a.gender}` : ""} · optimised for ${a.customConversionName ? `custom conversion ${a.customConversionName}` : g.label}${a.pixelId ? ` (pixel: ${a.pixelName || a.pixelId})` : ""}${c.budget_mode === "ABO" ? ` · ${money(currency, a.budget_amount)} a day` : ""}`);
  });
  lines.push(plan.ads.length ? `- Ads in every ad set: ${plan.ads.map((x) => `"${x.name}" (the creative of the existing ad "${x.sourceName}")`).join(", ")}` : "- No ads yet: the ad sets are created empty (add ads with Launch Ad or Bulk Launch Ads).");
  lines.push("- Everything is created **paused**, so nothing spends until you turn it on.");
  return lines.join("\n");
}

const fieldsFor = (plan, a, currency) => {
  const au = a.audience; const obj = OBJECTIVES[plan.campaign.objective]; const g = obj.goals[a.goal];
  return {
    name: a.name, optimizationGoal: g.opt, pixelId: a.pixelId, customEventType: a.customConversionId ? undefined : g.event, customConversionId: a.customConversionId || undefined,
    countries: a.countries.map((k) => ({ key: k, type: "country" })), ageMin: a.age_min || 18, ageMax: a.age_max || 65, gender: a.gender || "all",
    audienceType: au.kind === "custom" ? "custom_audience" : au.kind === "interests" ? "interest" : au.kind === "advantage_plus" ? "advantage_plus" : "broad",
    customAudiences: au.resolved, interests: au.interests || [],
    budgetStrategy: plan.campaign.budget_mode, budgetType: "DAILY", budgetAmountMinorUnits: plan.campaign.budget_mode === "ABO" ? toMinorUnits(a.budget_amount) : undefined,
  };
};

/** The payloads that would be sent, in order (campaign, then each ad set; ads need the ids so they are made later). Pure: used to run and to test. */
export function buildPayloads(plan, currency) {
  const c = plan.campaign; const obj = OBJECTIVES[c.objective];
  const campaign = buildGenericCampaignPayload({ name: c.name, objective: obj.meta, budgetStrategy: c.budget_mode, budgetType: c.budget_period || "DAILY", budgetAmountMinorUnits: c.budget_mode === "CBO" ? toMinorUnits(c.budget_amount) : undefined });
  const adsets = plan.adsets.map((a) => {
    const p = buildGenericAdsetPayload({ ...fieldsFor(plan, a, currency), campaignId: "{campaign}", bidStrategy: campaign.bid_strategy });
    if (a.audience.excluded.length) p.targeting.excluded_custom_audiences = a.audience.excluded.map((x) => ({ id: x.id }));
    // awareness goals take no destination
    if (obj.meta === "OUTCOME_AWARENESS") delete p.destination_type;
    return p;
  });
  return { campaign, adsets };
}

/** Meta's raw error ("Invalid parameter — Title — message — (code 100, subcode …, trace …)") as { why, fix }: no codes or trace ids. */
export function plainMetaError(raw) {
  const t = String(raw || "").replace(/\s*\(code \d+[^)]*\)\s*$/i, "").replace(/^Invalid parameter\s*—\s*/i, "").trim();
  const [first, ...rest] = t.split(/\s+—\s+/);
  const fixHint = rest.length ? rest.join(" — ") : "";
  if (/maximum age audience control/i.test(t)) return { why: "Advantage+ audience does not allow a maximum age below 65.", fix: "Use a custom or interest audience if you need a strict age range." };
  return { why: first || "Meta did not accept it.", fix: fixHint };
}

/** Creates the plan in Meta, everything paused. A step that fails is reported and does not stop the others; nothing is deleted or switched on. */
export async function executePlan({ token, accountId, plan: rawPlan, currency }) {
  const env = { token, accountId, currency, cache: {} };
  const reviewed = await reviewPlan(rawPlan, env);
  if (!reviewed.ready) return { ok: false, error: `This plan is not complete yet: ${reviewed.questions[0] || "something is missing"}`.replace(/\*\*/g, "") };
  const { plan } = reviewed;
  const { campaign, adsets } = buildPayloads(plan, currency);
  const steps = [];
  let campaignId = plan.campaign.existing_id || undefined;
  try {
    if (!campaignId) {
      campaignId = (await graphPost(`/${accountId}/campaigns`, token, campaign)).id;
      steps.push({ type: "campaign", name: campaign.name, success: true, id: campaignId });
    }
  } catch (err) {
    return { ok: false, steps: [{ type: "campaign", name: campaign.name, success: false, error: err.message }], error: `Meta did not accept the campaign: ${err.message}. Nothing was created.` };
  }
  for (let i = 0; i < adsets.length; i++) {
    const payload = { ...adsets[i], campaign_id: campaignId };
    let adsetId = null;
    try {
      // A custom conversion can be written into the ad set in a few shapes and which one Meta takes depends on the campaign (the Launch tab tries them in turn): so does this.
      let catalog = false;
      if (plan.campaign.existing_id && payload.promoted_object?.custom_conversion_id) { try { catalog = !!(await graphGet(`/${plan.campaign.existing_id}`, token, { fields: "promoted_object" }))?.promoted_object?.product_catalog_id; } catch { /* decide by trial */ } }
      const variants = adsetPayloadVariants(payload, { catalog });
      let made = null; let lastErr = null;
      for (let v = 0; v < variants.length; v++) {
        try { made = await graphPost(`/${accountId}/adsets`, token, variants[v]); break; }
        catch (err) { lastErr = err; if (!(v < variants.length - 1 && /subcode 1885014|Promoted Object Invalid/i.test(err.message || ""))) break; }
      }
      if (!made) throw lastErr || new Error("Meta did not accept the ad set.");
      adsetId = made.id;
      steps.push({ type: "adset", name: payload.name, success: true, id: adsetId });
    } catch (err) { steps.push({ type: "adset", name: payload.name, success: false, error: err.message }); continue; }
    for (const ad of plan.ads) {
      try {
        const made = await graphPost(`/${accountId}/ads`, token, { name: ad.name, adset_id: adsetId, creative: { creative_id: ad.creativeId }, status: "PAUSED" });
        steps.push({ type: "ad", name: ad.name, success: true, id: made.id });
      } catch (err) { steps.push({ type: "ad", name: ad.name, success: false, error: err.message }); }
    }
  }
  const okSets = steps.filter((s) => s.type === "adset" && s.success).length;
  const failed = steps.filter((s) => !s.success);
  const adsOk = steps.filter((s) => s.type === "ad" && s.success).length;
  const doneLine = `Created, paused: ${plan.campaign.existing_id ? `in the existing campaign "${campaign.name}",` : `the campaign "${campaign.name}" with`} ${okSets} of ${adsets.length} ad set${adsets.length === 1 ? "" : "s"}${plan.ads.length ? ` and ${adsOk} ad${adsOk === 1 ? "" : "s"}` : ""}. Nothing is switched on: review it in Ads Manager, or tell me to turn it on.`;
  const failBlock = failed.map((s) => { const e = plainMetaError(s.error); return `✗ ${s.type === "adset" ? "Ad set" : "Ad"} "${s.name}" was not created\n   Why: ${e.why}${e.fix ? `\n   Fix: ${e.fix}` : ""}`; }).join("\n");
  const done = `${doneLine}${failed.length ? `\n\n${failBlock}` : ""}`;
  return { ok: okSets > 0, steps, campaignId, done, error: okSets ? undefined : `${plan.campaign.existing_id ? "No ad set was created in the existing campaign" : "The campaign was created (paused) but Meta did not accept any ad set"}: ${failed[0]?.error || "unknown error"}` };
}
