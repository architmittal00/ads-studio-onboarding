import { graphGet } from "../facebookGraph";

// Everything a person can do by hand in this app, as one catalog the chat can use. Each entry is one of the app's own API routes (pages/api/...): the chat calls the very same route the screen calls,
// with the person's own session, so every check the screen has (id formats, limits, Meta's error text) applies unchanged. New screen feature => one line here and the chat can do it.
//   read  : looked up by the model, result handed back (trimmed).
//   write : never run by the model. It is prepared, the code shows the exact request with names for the ids, and it runs only after the person confirms.
// `force` values are written over whatever the model sent (copies are always created paused, the ad account is always this conversation's).
// `ids` names the params holding ad objects of THIS ad account: each must belong to it, else nothing is prepared.
const A = (id, kind, method, path, about, params, extra = {}) => ({ id, kind, method, path, about, params, ...extra });

export const APP_ACTIONS = [
  // ---- looking things up
  A("campaigns", "read", "GET", "/api/fb/campaigns-list", "Campaigns with their full settings (budget, objective, bid strategy, status).", "accountId, campaignId?, since?, until? (YYYY-MM-DD), onlyWithSpend?"),
  A("adsets", "read", "GET", "/api/fb/adsets-list", "Ad sets with targeting, budget, goal, status; one campaign's ad sets or one ad set.", "accountId, campaignId?, adsetId?, since?, until?, onlyWithSpend?"),
  A("ad", "read", "GET", "/api/fb/ads-list", "One ad's basics: name, status, ad set, campaign, creative id. For its copy (primary text, headline, description, link) use ad_creative.", "adId"),
  A("ad_creative", "read", "GET", "/api/fb/ad-creative-raw", "One ad's creative exactly as Meta returns it: primary text, headline, description, link, call to action, media, and the post it uses. The way to read what an ad says.", "adId"),
  A("ad_identity", "read", "GET", "/api/fb/ad-identity", "Which Facebook Page and Instagram account ads run as.", "adIds (comma separated, up to 20)"),
  A("ad_landing_pages", "read", "POST", "/api/fb/ad-landing-pages", "The landing page URL of each ad.", "adIds (array)"),
  A("top_landing_pages", "read", "GET", "/api/fb/top-landing-pages", "The pages the account's ads send people to, ranked by spend.", "accountId"),
  A("entity_details", "read", "GET", "/api/fb/entity-details", "How one campaign / ad set / ad is set up right now.", "level (campaign|adset|ad), id"),
  A("entity_history", "read", "GET", "/api/fb/entity-history", "Activity log (who changed what) for one campaign / ad set / ad.", "accountId, level, entityId"),
  A("recent_changes", "read", "GET", "/api/fb/recent-changes", "What changed in the account lately.", "accountId, hours?"),
  A("custom_audiences", "read", "GET", "/api/fb/custom-audiences", "Custom audiences of the account (use list_audiences to show them to the person).", "accountId"),
  A("pixels", "read", "GET", "/api/fb/pixels", "Pixels with when each last fired.", "accountId"),
  A("pixel_events", "read", "GET", "/api/fb/pixel-events", "Events a pixel received in a date range.", "accountId, pixelId, since?, until? (YYYY-MM-DD)"),
  A("custom_conversions", "read", "GET", "/api/fb/custom-conversions", "Saved custom conversions.", "accountIds (comma separated)"),
  A("balances", "read", "GET", "/api/fb/account-balances", "Balance / money state per ad account.", ""),
  A("low_balance", "read", "GET", "/api/fb/low-balance", "Accounts running low on spend cap.", "accountIds (comma separated)"),
  A("ad_preview", "read", "GET", "/api/fb/ad-preview", "Rendered preview of an ad.", "adId"),
  A("ad_creative_info", "read", "POST", "/api/fb/ad-creative-info", "Name, landing page and creative kind for ads.", "adIds (array)"),
  A("account_creatives", "read", "GET", "/api/fb/account-creatives", "Existing creatives of the account (for swapping an ad's creative).", "accountId"),
  A("interest_search", "read", "GET", "/api/fb/interest-search", "Search interests to target.", "q, limit?, accountId"),
  A("targeting_search", "read", "GET", "/api/fb/targeting-search", "Search locations or languages for targeting.", "q, type (location|language), limit?"),
  A("copy_source_ads", "read", "GET", "/api/fb/copy-ads/source-ads", "Browse ads (any account the person can use) to copy. Each ad carries conversionEvent.label (what its ad set is optimised for: Purchases, Purchase value, Add to cart, Landing page views, ...) ctas (its call-to-action buttons: Shop now, Learn more, ...) and adTypes: filter by them when asked, e.g. only ads optimised for purchases.", "accountId, since?, until?"),
  A("copy_adset_ads", "read", "GET", "/api/fb/copy-ads/adset-ads", "Ads of one ad set, ready to copy.", "adsetId"),
  A("rules_check", "read", "GET", "/api/fb/rules/check", "Check an ad account against the account health rules.", "accountId"),
  A("custom_rules", "read", "GET", "/api/fb/custom-rules", "The person's saved custom alert rules.", ""),
  A("product_report", "read", "GET", "/api/launch-ad/meta/product-report", "Catalog products ranked for a date range: the products that sold most (best_sellers), got the most spend (most_spent), convert best (highest_converting) or return most (best_roas), or any metric. Rows carry retailerId, name, spend, purchases, revenue, roas, ctr_pct, conv_rate_pct. Reads the catalog the account's ads use. The same rules as the Create Product Set tab.", "since, until (YYYY-MM-DD), preset? (best_sellers|most_spent|highest_converting|best_roas), by? (spend|purchases|revenue|roas|ctr|cvr|clicks|impressions), limit? (1-50, default 20), catalog?", { account: "account" }),
  A("audience_options", "read", "GET", "/api/audience/options", "The Audience Builder's filters and categories: gender, high value shopper, prepaid affinity, frequent shopper, RTO risk, and the category tree (level 1, 2, 3) with how many people are in each. q narrows the categories by words in their name (use it to find the categories for what the person describes, e.g. q=healthy food).", "q?"),
  A("audience_estimate", "read", "GET", "/api/audience/estimate", "How many people an audience would have, from the Audience Builder's data: exact for filters only or one category, an estimate with a range for several categories. Also returns the condition it would be created with.", "selection (JSON object: gender? [\"1\" male, \"2\" female, \"0\" undefined], high_value_shopper? / prepaid_affinity? / frequent_shoppers? [\"1\" yes, \"0\" no], rto_risk? [\"low\",\"med\",\"high\"], categories? [{lvl: l1|l2|l3, cat: exact name from audience_options}]; several values of one filter mean any of them; filters together mean all of them)"),
  A("partnership_mine", "read", "GET", "/api/fb/partnership/mine", "The account's partnership ads.", "accountId, igUserId?, since?, until?"),
  A("partnership_overview", "read", "GET", "/api/fb/partnership/overview", "Partnership ads against normal ads: spend, ROAS and more.", "accountId, since, until (YYYY-MM-DD)"),
  A("partnership_permissions", "read", "GET", "/api/fb/partnership/permissions", "Partnership permission requests and their state.", "igUserId"),
  // ---- changing things (always confirmed first)
  A("ad_update", "write", "POST", "/api/fb/ad-update", "Edit one ad: rename, pause / turn on, change its copy, or swap in an existing creative.", "adId, name?, status? (ACTIVE|PAUSED), copy? {primaryText?, headline?, description?}, creativeId?", { ids: ["adId"] }),
  A("adset_update", "write", "POST", "/api/fb/adset-update", "Edit one ad set. Only list what changes.", "adsetId, edits {name?, status? ACTIVE|PAUSED, budget? (whole currency), bidStrategy?, bidAmount?, roasFloor?, startTime?, endTime?, attributionSetting?, ageMin?, ageMax?, gender?, locations?, excludedLocations?, languages?, interests?, customAudiences? [{id}], excludedCustomAudiences? [{id}], advantageAudience?, placementType?}", { ids: ["adsetId"] }),
  A("campaign_update", "write", "POST", "/api/fb/campaign-update", "Edit one campaign. Only list what changes.", "campaignId, edits {name?, status? ACTIVE|PAUSED, budget? (whole currency), bidStrategy?, spendCap? (null removes it), stopTime?}", { ids: ["campaignId"] }),
  A("campaign_budget_mode", "write", "POST", "/api/fb/campaign-budget-mode", "Switch a campaign between campaign budget (CBO) and ad set budgets (ABO).", "campaignId, to (campaign|adset), then for campaign: budget, budgetType (daily|lifetime); for adset: budgets [{adsetId, amount}] for EVERY ad set", { ids: ["campaignId"] }),
  A("entity_action", "write", "POST", "/api/fb/entity-action", "Pause, turn on, or set the daily / lifetime budget of one campaign, ad set or ad.", "entityId, action (pause|activate|set_daily_budget|set_lifetime_budget), value? (whole currency, for budgets)", { ids: ["entityId"] }),
  A("entity_action_batch", "write", "POST", "/api/fb/entity-action-batch", "Pause or turn on many campaigns / ad sets / ads at once (up to 50).", "entityIds (array), action (pause only)", { ids: ["entityIds"] }),
  A("duplicate_ad", "write", "POST", "/api/fb/duplicate-ad", "Copy one ad into an ad set of this account (same creative). Created paused.", "sourceAdId, destinationAdsetId, name?", { ids: ["sourceAdId", "destinationAdsetId"], force: { status: "PAUSED" }, account: "accountId" }),
  A("duplicate_campaign", "write", "POST", "/api/fb/duplicate-campaign", "Duplicate a whole campaign (ad sets and ads) in this account. Created paused.", "sourceCampaignId, name?", { ids: ["sourceCampaignId"], force: { status: "PAUSED" } }),
  A("copy_ads", "write", "POST", "/api/fb/copy-ads/copy", "Copy ads (even across ad accounts) into existing ad set(s). Take items from copy_source_ads / copy_adset_ads.", "sourceAccountId, destAccountId, destAdsetId | destAdsetIds, items [from the copy_* reads]", { force: { finalStatus: "PAUSED" } }),
  A("copy_adset", "write", "POST", "/api/fb/copy-ads/copy-adset", "Copy ad sets (with their ads) into another ad account or campaign.", "sourceAccountId, destAccountId, adsets [from the copy_* reads], destinationMode, destCampaignId?, campaignFields?, campaignBudget?", { force: { finalStatus: "PAUSED" } }),
  A("copy_campaign", "write", "POST", "/api/fb/copy-ads/copy-campaign", "Copy a campaign (ad sets and ads) into another ad account.", "sourceAccountId, destAccountId, sourceCampaignId, campaignFields?, campaignBudget?, adsets [from the copy_* reads]", { force: { finalStatus: "PAUSED" } }),
  A("create_product_set", "write", "POST", "/api/launch-ad/meta/create-product-set", "Create a product set (a named group of catalog products to use in catalog ads) from chosen products. Take the catalog id and the retailerIds from product_report (for 'make a product set of my best sellers': product_report with preset, then this with its catalog.id and the rows' retailerId). It only creates the set in the catalog; no ad is made.", "catalog, name, retailerIds (array of retailerId from product_report, up to 5000)"),
  A("lt_report", "read", "GET", "/api/lt-plan/report", "The 'Meta reporting for LT' report of this ad account for a month: the saved media plan (planned budget, impressions, clicks, CTR, CPC, CPM, LP views, ATC, checkouts, purchases, revenue, ROAS, CPP, AOV, CVR) next to what Meta delivered from the 1st of the month until today, with % budget consumed and % revenue achieved. Answers 'how are we against the media plan', 'did we hit the plan', 'budget consumed'. When no plan was uploaded for that month the report has delivered numbers only (hasPlan false, nothing planned): say so, do not invent plan figures. A plan can hold Conversion, TOF and MOF lines (TOF / MOF campaigns are found by those letters in the campaign name); the MTD types return them in reach.groups, and their total/lines are the conversion campaigns only.", "accountId, month (YYYY-MM, e.g. 2026-11), type? (meta_lt basic | meta_mtd the MTD report with TOF / MOF campaigns apart | meta_mtd_dod the same plus a day-on-day Meta Funnel sheet, slower)"),
  A("lt_sheet", "read", "GET", "/api/lt-plan/sheet", "The Google Sheet already made for an ad account's 'Meta reporting for LT' report of a month (link, who made it, when it was last updated), or null. The sheet is updated by a person from the Media Plan (new) > Reports page (it needs their Google sign-in), never from chat: say where to click.", "accountId, month (YYYY-MM), type? (meta_lt)"),
  A("lt_overview", "read", "GET", "/api/lt-plan/overview", "Which of the person's ad accounts have a media plan for a month (Media Plan (new) > Overview): one row per account with hasPlan, who saved the plan and when, its planned budget, and the Google Sheet already made for its report (link, last updated), plus pair (the paired Google Ads account) and googlePlan (that account's saved Google plan for the month: who, when, budget, lines) or null. Answers 'which accounts have their December plan', 'who is missing a plan'. Plans are added one account at a time and Google Sheets are made by a person from the Overview tab (it needs their Google sign-in), never from chat: say where to click.", "month (YYYY-MM, e.g. 2026-12)"),
  A("google_ads_accounts", "read", "GET", "/api/google-ads/accounts", "The Google Ads accounts the person can open (id, name, currency, loginId). Needs the person's Google sign-in with Google Ads access (Media Plan (new) > Google Ads tab); when that is missing the call says so: tell them to sign in with Google again there.", "none"),
  A("google_ads_summary", "read", "GET", "/api/google-ads/summary", "One Google Ads account's performance for a date range: totals (cost, impressions, clicks, conversions, conversion value), the split by campaign type (Search, Performance Max, Shopping, ...) and every campaign. Take customerId and loginId from google_ads_accounts. The Excel / Google Sheet export is made by a person from Media Plan (new) > Google Ads, never from chat: say where to click.", "customerId, loginId, since (YYYY-MM-DD), until (YYYY-MM-DD)"),
  A("google_ads_plan", "read", "GET", "/api/google-ads/plan", "The saved Google media plan of one Google Ads account for a month (Media Plan (new) > Google Ads > Media plan): who saved it and when, and its lines: ad unit (SERP, Dgen, Perfmax, Shopping, Video, Display), planned cost, impressions, clicks, CTR, CPC, CPM, orders, AOV, CPP, revenue, ROAS (a Video line has views, CPV, VTR). exists is null when no plan was saved. With suggest=1 it instead returns plan numbers worked out from what the account delivered the month before. Plans are typed, uploaded and saved by a person on that page, never from chat: say where to click. google_ads_summary also returns the month's plan (plan) when the dates sit inside one month.", "customerId, loginId (both from google_ads_accounts), month (YYYY-MM), suggest? (1)"),
  A("lt_pairs", "read", "GET", "/api/lt-plan/pairs", "Which Google Ads account is paired with each Meta ad account the person can use (Media Plan (new) > Account pairs): metaAccountId, googleCustomerId, googleName, who paired them, canUse (false: this person cannot open that Google account, so their report leaves Google out). A Meta account with no pair has no Google account in its combined 'Meta + Google MTD report' (report type combined_mtd / combined_mtd_dod: ask lt_overview with that type to see the pair next to the plan, and lt_report returns only the Meta part). Several Meta accounts can share one Google account: do not add their Google numbers together. Pairs are chosen by a person on that page, never from chat: say where to click.", "none"),
  A("plan_audiences", "read", "POST", "/api/audience/plan", "Suggests up to 5 audiences (close match, related, explore) with real sizes from what the person wants and/or ANY public website address (their own or a competitor's: it reads the site, works out the categories it sells, and picks from the real categories). Each suggestion has a ready `display` line with its size already written: paste the display lines exactly (never retype a size). Offer them with ask_user (multi) and create the ones the person picks with create_audiences, reusing each selection exactly.", "text (what the person wants and/or the website address, in their words; for a follow-up like 'make it broader' include the earlier request and the change)"),
  A("create_audience", "write", "POST", "/api/audience/create", "Create an audience in this ad account from the Audience Builder (customers from the data warehouse sent to Meta through the audience pipeline; it is built in the background and takes a few minutes). Use audience_estimate first so the person sees the size.", "audienceName (short, e.g. 'Healthy food, high value'; the code adds the 'SR - <account> - ' prefix), selection (same as audience_estimate)", { account: "accountId", force: { confirm: true } }),
  A("create_audiences", "write", "POST", "/api/audience/create-many", "Create several audiences (at most 5) in this ad account from the Audience Builder in one confirmation: the ones the person picked from plan_audiences. Each is built in the background and takes a few minutes. Use it for 2 or more; use create_audience for one.", "audiences (array of at most 5: { audienceName: EXACTLY the name of a suggestion from plan_audiences } — nothing else; the code uses the selection it sized for that suggestion. Another selection may be given only for an audience the person described by hand)", { account: "accountId", force: { confirm: true } }),
  A("custom_rule_toggle", "write", "PATCH", "/api/fb/custom-rules", "Turn one of the person's custom alert rules on or off, or rename it.", "id (from custom_rules), enabled?, name?"),
  A("custom_rule_delete", "write", "DELETE", "/api/fb/custom-rules", "Delete one of the person's custom alert rules.", "id (from custom_rules)"),
  A("partnership_request_permission", "write", "POST", "/api/fb/partnership/request-permission", "Ask a creator for permission to run their Instagram content as a partnership ad.", "igUserId, creatorIgId | creatorUsername"),
];

const BY_ID = new Map(APP_ACTIONS.map((a) => [a.id, a]));
export const appAction = (id) => BY_ID.get(String(id || ""));

/** One line per action for the model's prompt. */
export function catalogText() {
  const line = (a) => `- ${a.id}: ${a.about} Params: ${a.params || "none"}.`;
  return `LOOK UP (app_read):\n${APP_ACTIONS.filter((a) => a.kind === "read").map(line).join("\n")}\nCHANGE (app_write, always confirmed first):\n${APP_ACTIONS.filter((a) => a.kind === "write").map(line).join("\n")}`;
}

const plain = (x) => String(x || "").replace(/^act_/, "");
const idList = (v) => (Array.isArray(v) ? v : [v]).map(String).filter(Boolean);

/** The request the app route will get, from the model's params: this conversation's ad account, forced values, nothing else added. */
export function buildRequest(action, params, accountId) {
  const p = params && typeof params === "object" && !Array.isArray(params) ? { ...params } : {};
  Object.assign(p, action.force || {});
  if (action.account) p[action.account] = accountId;
  // The ad account is the conversation's, always: whatever the model typed for it (an invented or another account's id) is replaced, never trusted.
  if (/\baccountIds\b/.test(action.params)) p.accountIds = accountId;
  if (/\baccountId\b/.test(action.params)) p.accountId = accountId;
  return p;
}

/** Calls the app's own route as the signed-in person. -> { ok, status, data } */
export async function callApp(app, action, request) {
  if (!app?.origin) return { ok: false, status: 0, data: { error: "The app session is not available here." } };
  let url = `${app.origin}${action.path}`;
  const init = { method: action.method, headers: { cookie: app.cookie || "", accept: "application/json" } };
  if (action.method === "GET") {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(request)) if (v !== undefined && v !== null && v !== "") q.set(k, Array.isArray(v) ? v.join(",") : typeof v === "object" ? JSON.stringify(v) : String(v));
    url += `?${q}`;
  } else { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(request); }
  try {
    const r = await fetch(url, init);
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 200) }; }
    return { ok: r.ok, status: r.status, data };
  } catch (e) { return { ok: false, status: 0, data: { error: String(e?.message || e).slice(0, 200) } }; }
}

/** Checks that the ad objects named in the params are in this conversation's ad account; names them. -> { error } | { names: { id: name } } */
export async function checkIds(action, request, { token, accountId }) {
  const names = {};
  const ids = (action.ids || []).flatMap((k) => (request[k] === undefined ? [] : idList(request[k])));
  for (const id of ids) {
    if (!/^\d{5,}$/.test(id)) return { error: `"${id}" is not a Meta id. Look the item up first and use its id.` };
    try {
      const d = await graphGet(`/${id}`, token, { fields: "name,account_id" });
      if (d.account_id && plain(d.account_id) !== plain(accountId)) return { error: `${d.name || id} does not belong to the ad account of this conversation.` };
      names[id] = d.name || id;
    } catch { return { error: `I could not find ${id} in your ad account.` }; }
  }
  return { names };
}

const LABEL = (k) => k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
const show = (v, names) => (Array.isArray(v) ? v.map((x) => show(x, names)).join(", ") : v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k} ${show(x, names)}`).join("; ") : names[String(v)] ? `${names[String(v)]} (${v})` : String(v));

/** What the person is shown before confirming: the action and every value of the request, with names for the ids. */
// "Edit one ad set" as a sentence of what changes: the ad set's name, then each edit in plain words
const EDIT_WORDS = { name: "New name", status: "Status", budget: "Daily budget", bidStrategy: "Bid strategy", bidAmount: "Bid amount", roasFloor: "ROAS floor", startTime: "Start", endTime: "End", attributionSetting: "Attribution", gender: "Gender", locations: "Locations" };
function plainEdits(e) {
  if (!e || typeof e !== "object") return [];
  const out = []; const { ageMin, ageMax, ...rest } = e;
  if (ageMin != null || ageMax != null) out.push(`Ages: ${ageMin ?? "(same)"}-${ageMax ?? "(same)"}`);
  for (const [k, v] of Object.entries(rest)) out.push(`${EDIT_WORDS[k] || LABEL(k)}: ${show(v, {})}`);
  return out;
}
export function describeRequest(action, request, names) {
  if (action.id === "create_product_set") {
    const ids = idList(request.retailerIds);
    return `**Create product set "${request.name}"**\n- Catalog: ${names[String(request.catalog)] ? `${names[String(request.catalog)]} (${request.catalog})` : request.catalog}\n- Products: ${ids.length} (${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""})\n- Only creates the set in the catalog: no ad is made and nothing spends`;
  }
  if (action.id === "adset_update" && request.edits) {
    const who = show(request.adsetId, names);
    return `**Change ad set "${who}"**\n${plainEdits(request.edits).map((x) => `- ${x}`).join("\n")}\n- Nothing else about it changes`;
  }
  const lines = Object.entries(request).filter(([k]) => k !== "accountId" || action.id.startsWith("copy")).map(([k, v]) => `- ${LABEL(k)}: ${show(v, names).slice(0, 400)}`);
  return `**${action.about.split(/[.:]/)[0]}**\n${lines.join("\n")}${/^(copy_|duplicate_)/.test(action.id) ? "\n- Created paused: nothing spends until you turn it on" : ""}`;
}

/** Prepares (never runs) a write. -> { ok:false, problem } | { ok:true, spec:{action, params}, summary } */
export async function prepareWrite({ actionId, params, token, accountId, userText, app }) {
  const action = appAction(actionId);
  if (!actionId) return { ok: false, problem: "A change needs an action name from the list; none was given." };
  if (!action || action.kind !== "write") return { ok: false, problem: `"${actionId}" is not a change I can make. Check the list.` };
  const request = buildRequest(action, params, accountId);
  // Another ad account (source / destination of a cross-account copy) must be one the person named or this conversation's own: never one the model typed from nowhere.
  if (typeof userText === "string") for (const [k, v] of Object.entries(request)) {
    if (/^(source|dest)AccountId$/.test(k) && plain(v) !== plain(accountId) && !userText.replace(/\D/g, " ").split(/\s+/).includes(plain(v))) return { ok: false, problem: `Which ad account is that (${k})? I need the account the person named; I will not guess one.` };
  }
  // Deleting (or archiving) is never done from the chat, and the bulk endpoint can only pause: say so instead of showing a card that cannot do what it says.
  if (Object.values(request).some((v) => typeof v === "string" && /^(delete|deleted|remove|archive|archived)$/i.test(v.trim()))) return { ok: false, problem: "I do not delete or archive anything from the chat (it cannot be undone). I can pause it instead, or you can delete it in Ads Manager." };
  if (action.id === "entity_action_batch" && String(request.action || "").toLowerCase() !== "pause") return { ok: false, problem: "In bulk I can only pause. To turn items on, ask for one item at a time so I can show exactly what will change." };
  const c = await checkIds(action, request, { token, accountId });
  if (c.error) return { ok: false, problem: c.error };
  if (action.id === "create_audiences") {
    const list = Array.isArray(request.audiences) ? request.audiences : [];
    if (!list.length) return { ok: false, problem: "No audiences were given. Take them from plan_audiences." };
    if (list.length > 5) return { ok: false, problem: "At most 5 audiences can be created at once. Ask the person to choose up to 5." };
    const r = await callApp(app, action, { ...request, confirm: false });
    if (!r.ok) return { ok: false, problem: String(r.data?.error || `The audiences could not be prepared (error ${r.status}).`).slice(0, 300) };
    const rows = r.data?.results || [];
    const bad = rows.filter((x) => !x.ok);
    if (bad.length) return { ok: false, problem: `Not ready: ${bad.map((x) => `"${x.audienceName}": ${x.error}`).join("; ").slice(0, 300)}` };
    const num = (n) => Number(n).toLocaleString("en-IN");
    const lines = rows.map((x, i) => { const p = x.preview; return `${i + 1}. **${p.audienceName}** — ${p.exact ? `${num(p.estimate)} people (exact)` : `about ${num(p.estimate)} people (likely ${num(p.low)} to ${num(p.high)})`}\n   Who: ${p.conditions}`; });
    const summary = `**Create ${rows.length} audiences**\n- Ad account: ${rows[0].preview.accountName} (${rows[0].preview.accountId})\n${lines.join("\n")}\n- Sends your customers' hashed phone numbers and emails to this ad account through the audience pipeline; each is built in the background and takes a few minutes`;
    return { ok: true, action, spec: { action: action.id, params: request }, summary, title: `Create ${rows.length} audiences` };
  }
  if (action.id === "create_audience") {
    // the app's own route says exactly what would be sent (and refuses a bad selection or an empty audience): shown to the person before they say yes
    const r = await callApp(app, action, { ...request, confirm: false });
    if (!r.ok) return { ok: false, problem: String(r.data?.error || `The audience could not be prepared (error ${r.status}).`).slice(0, 300) };
    const p = r.data?.preview || {};
    const size = p.exact ? `${Number(p.estimate).toLocaleString("en-IN")} people (exact)` : `about ${Number(p.estimate).toLocaleString("en-IN")} people (likely ${Number(p.low).toLocaleString("en-IN")} to ${Number(p.high).toLocaleString("en-IN")})`;
    const summary = `**Create audience "${p.audienceName}"**\n- Ad account: ${p.accountName} (${p.accountId})\n- Size: ${size}\n- Who: ${p.conditions}\n- Sends your customers' hashed phone numbers and emails to this ad account through the audience pipeline; it is built in the background and takes a few minutes${(p.warnings || []).map((w) => `\n- Note: ${w}`).join("")}`;
    return { ok: true, action, spec: { action: action.id, params: request }, summary, title: "Create an audience" };
  }
  if (action.id === "create_product_set") {
    const ids = idList(request.retailerIds);
    if (!/^\d{5,}$/.test(String(request.catalog || ""))) return { ok: false, problem: "The catalog id is missing: take it from product_report (catalog.id)." };
    if (!String(request.name || "").trim()) return { ok: false, problem: "Give the product set a name." };
    if (!ids.length) return { ok: false, problem: "Choose at least one product: take the retailerIds from product_report." };
    try { const d = await graphGet(`/${request.catalog}`, token, { fields: "name" }); c.names[String(request.catalog)] = d.name || request.catalog; } catch { return { ok: false, problem: `I could not open catalog ${request.catalog}. Use the catalog id product_report returned.` }; }
  }
  // An ad built from an existing post (partnership ads, boosted posts), a catalog or a carousel cannot have its text changed: say so now, not after the person said yes.
  if (action.id === "ad_update" && request.copy && Object.values(request.copy).some(Boolean)) {
    try {
      const ad = await graphGet(`/${request.adId}`, token, { fields: "creative{id,product_set_id,effective_object_story_id,facebook_branded_content,instagram_branded_content,branded_content,object_story_spec{link_data{child_attachments}}}" });
      const c2 = ad.creative || {};
      const spec = c2.object_story_spec;
      const why = c2.product_set_id ? "Catalog ads use a template filled from the product set."
        : !spec && c2.effective_object_story_id ? (c2.facebook_branded_content || c2.instagram_branded_content || c2.branded_content ? "This is a partnership (branded content) ad built from an existing post: its text lives on the post, not the ad." : "This ad uses an existing Page or Instagram post: its text lives on the post, not the ad.")
        : spec?.link_data?.child_attachments?.length ? "Carousel ads cannot be edited here yet." : null;
      if (why) return { ok: false, problem: `${why} So I cannot change its text. I can rename it, pause it or turn it on, or swap in a different creative.` };
    } catch { /* the app route checks again when it runs */ }
  }
  return { ok: true, action, spec: { action: action.id, params: request }, summary: describeRequest(action, request, c.names), title: action.id === "adset_update" ? "Change an ad set" : action.about.split(/[.:]/)[0] };
}

/** Runs a confirmed write, re-checking the ids first. -> { ok, text, memo } */
export async function runWrite({ spec, token, accountId, app }) {
  const action = appAction(spec?.action);
  if (!action || action.kind !== "write") return { ok: false, text: "That request is no longer valid." };
  const request = buildRequest(action, spec.params, accountId);
  const c = await checkIds(action, request, { token, accountId });
  if (c.error) return { ok: false, text: c.error };
  const r = await callApp(app, action, request);
  if (!r.ok) return { ok: false, text: `The app did not accept it: ${String(r.data?.error || r.data?.message || `error ${r.status}`).slice(0, 300)}. Nothing was changed.` };
  if (action.id === "create_audiences") {
    const rows = r.data?.results || [];
    const ok = rows.filter((x) => x.ok && x.sent), failed = rows.filter((x) => !(x.ok && x.sent));
    return { ok: ok.length > 0, text: `${ok.length ? `Done: audience creation started for ${ok.map((x) => `"${x.preview?.audienceName || x.audienceName}"`).join(", ")}. They are built in the background and take a few minutes to appear under Audiences.` : "Nothing was created."}${failed.length ? ` Not created: ${failed.map((x) => `"${x.audienceName}": ${x.error || "not accepted"}`).join("; ")}.` : ""}`, memo: "create_audiences done at the person's confirmation", data: r.data };
  }
  if (action.id === "create_audience" && r.data?.sent) return { ok: true, text: `Done: audience creation started in the ad account${r.data.fileId ? ` (reference ${r.data.fileId})` : ""}. It is built in the background and takes a few minutes to appear under Audiences; the Audience Builder page shows when it does.`, memo: "create_audience done at the person's confirmation", data: r.data };
  const made = r.data?.data;
  const extra = made?.id ? ` New product set id: ${made.id} (${made.count} products).` : r.data?.id ? ` New id: ${r.data.id}.` : r.data?.copied_adset_id ? ` New id: ${r.data.copied_adset_id}.` : "";
  const warn = r.data?.renameError ? ` (renaming failed: ${r.data.renameError})` : "";
  const adBits = action.id === "ad_update" ? [request.name ? `renamed to ${request.name}` : "", request.status ? `status ${String(request.status).toLowerCase()}` : "", request.copy ? `copy updated (${Object.entries(request.copy).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("; ")})` : "", request.creativeId ? "creative swapped" : ""].filter(Boolean) : [];
  const did = action.id === "ad_update" && adBits.length ? `changed the ad (${adBits.join("; ")})` : action.id === "adset_update" && request.edits ? `changed the ad set (${plainEdits(request.edits).join("; ")})` : action.about.split(/[.:]/)[0].toLowerCase();
  return { ok: true, text: `Done: ${did}.${extra}${warn}`, memo: `${action.id} done at the person's confirmation`, data: r.data };
}

/** Result of a read, trimmed so it fits the model's window. */
export async function runRead({ actionId, params, accountId, app }) {
  const action = appAction(actionId);
  if (!action || action.kind !== "read") return { ok: false, problem: `"${actionId}" is not something I can look up. Check the list.` };
  const r = await callApp(app, action, buildRequest(action, params, accountId));
  if (!r.ok) return { ok: false, problem: String(r.data?.error || `error ${r.status}`).slice(0, 300) };
  const text = JSON.stringify(r.data);
  // A long list is never cut mid-way (the model then counts only the part it can see): the total and the count per status are computed here, and the rows are trimmed to the few fields that identify them.
  if (text.length > 11000) {
    const key = Object.keys(r.data || {}).find((k) => Array.isArray(r.data[k]) && r.data[k].length > 20 && r.data[k][0] && typeof r.data[k][0] === "object");
    if (key) {
      const rows = r.data[key];
      const statusOf = (x) => String(x.effectiveStatus || x.effective_status || x.status || "unknown").toLowerCase();
      const by_status = rows.reduce((m, x) => { const k = statusOf(x); m[k] = (m[k] || 0) + 1; return m; }, {});
      const slim = (x) => ({ id: x.id, name: x.name, status: statusOf(x), ...(x.objective ? { objective: x.objective } : {}), ...(x.dailyBudget != null ? { dailyBudget: x.dailyBudget } : {}) });
      const keep = rows.slice(0, 60).map(slim);
      return { total: rows.length, by_status, note: `Complete count above (${rows.length} ${key}); only the first ${keep.length} rows are listed. Use total and by_status for any count. For one item's details ask for it by id.`, [key]: keep };
    }
  }
  return text.length > 11000 ? { truncated: true, note: "The result is long: only the start is shown. Ask for one campaign / ad set or a shorter period.", data: text.slice(0, 11000) } : { data: r.data };
}

/** How the chat reaches the app's own routes as the person: this deployment's address and the cookie of the request. */
export function appSession(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (!host) return null;
  const proto = req.headers["x-forwarded-proto"] || (/^localhost|^127\./.test(host) ? "http" : "https");
  return { origin: `${String(proto).split(",")[0]}://${String(host).split(",")[0]}`, cookie: req.headers.cookie || "" };
}
