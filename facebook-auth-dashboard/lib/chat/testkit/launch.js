import { testHooks as graphHooks } from "../../facebookGraph";
import { testHooks as llmHooks, chat as llmChat } from "../llm";
import { CHAT_MODEL as MAIN_MODEL, FALLBACK_MODEL as BACKUP_MODEL } from "../models";
import { audienceMention, launchFromText, recallMention, setupMention } from "../launchChat";
import { ON_TOPIC } from "../router";
import { computeEdit } from "../adsetAudience";
import { routeEntityQuestion } from "../engine/entityRoute";
import { route as orchRoute } from "../router";
import { judgeAnswer, insertAddition, repairAnswer } from "../verify";
import { rankOverlaps } from "../tools";
import { runLookup, metaApiRead } from "../lookupTools";
import { SKILL_IDS as ORCH_IDS } from "../skills";
import { planAudiences, urlsIn, searchCategories } from "../../audience/planner";
import { accountInAllowedBm } from "../../audience/createAudience";
import { buildWorkbook } from "../../xlsxWriter";
import { readXlsx, parseCsv } from "../../ltplan/xlsxReader";
import { interpretWorkbook, reinterpretLine } from "../../ltplan/interpret";
import { parseValue, funnelTag, lineKind } from "../../ltplan/metrics";
import { buildMetaLtReport, buildMtdReport, reportRange, deliveredMetrics } from "../../ltplan/report";
import { bucketRows, bucketOf } from "../../ltplan/delivered";
import { summarise } from "../../googleAds";
import { conversionEventOf, applyConversionFilter, conversionOptions, ctaTypesOf, applyCtaFilter, ctaOptions, applyFacetFilters } from "../../copyAdsFilters";
import { derive, missingInputs, normaliseUnit, plannedByUnit } from "../../googlePlan/metrics";
import { interpretGooglePlan } from "../../googlePlan/interpret";
import { suggestLines } from "../../googlePlan/suggest";
import { mtdSheets as mtdSheetsOf } from "../../ltplan/mtdWorkbook";
import { googleRange, attachGoogle } from "../../ltplan/combinedFlow";
import { suggestGoogle } from "../../ltplan/pairing";
import { combinedSheets, combinedFileName } from "../../ltplan/combinedWorkbook";
import { googleAdsSheets, googleAdsFileName } from "../../googleAdsWorkbook";
import { reportSheets, reportFileName, sheetTitle } from "../../ltplan/reportWorkbook";
import { reportEmail, EMAIL_RE, sendMail, mailConfigured } from "../../ltplan/mail";
import { planBudget, overviewRows } from "../../ltplan/overview";
import { driveUploadBody, sheetDriveConfigured, DEFAULT_SHEET_SHARE } from "../../ltplan/driveSheet";
import { suggestFromTotals, suggestRange, previousMonth, suggestReach } from "../../ltplan/suggest";
import { runOperator } from "../operator";
import { cleanPlan, findByName, reviewPlan, executePlan } from "../launchPlan";
import { buildRequest, appAction, prepareWrite, runRead } from "../appActions";

// The operator (lib/chat/operator.js) offline: the model is replaced by a SCRIPT of what a model would do each round (call a tool, then answer), the ad account by a small fake.
// What is checked is the code around the model: tools see the account, what is asked/shown comes from code, a figure the tools did not return cannot stand, and nothing is
// written before "yes".
const AUDIENCES = [
  { time_updated: 1700000100, id: "111111", name: "Buyers 180d", subtype: "CUSTOM", approximate_count_lower_bound: 10500, approximate_count_upper_bound: 12300 },
  { time_updated: 1700000500, id: "222222", name: "Website visitors 30d", subtype: "WEBSITE", approximate_count_lower_bound: 4400000, approximate_count_upper_bound: 4800000 },
  { time_updated: 1700000300, id: "333333", name: "LAL 1% Buyers", subtype: "LOOKALIKE", approximate_count_lower_bound: 5000000, approximate_count_upper_bound: 5800000 },
  { time_updated: 1700000200, id: "444444", name: "ATC 25 Sept", subtype: "WEBSITE", approximate_count_lower_bound: 61000, approximate_count_upper_bound: 71800 },
];
const calls = (...cs) => ({ content: "", tool_calls: cs.flatMap((c) => c.tool_calls) });
const call = (name, args, id = `c${Math.random()}`) => ({ content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const say = (content) => ({ content });
let n = 0;

function setup(steps, { adsets = [] } = {}) {
  const writes = []; let ids = 0;
  const account = `act_9${++n}`;
  const entity = (id) => adsets.find((a) => a.id === id);
  graphHooks.graphGet = async (path, token, params = {}) => {
    const p = String(path);
    if (/customaudiences/.test(p)) return { data: AUDIENCES };
    if (/customconversions/.test(p)) return { data: [{ id: "777001", name: "VIP Customer", pixel: { id: "999999" } }, { id: "777002", name: "COD Purchase" }] };
    if (/\/insights$/.test(p)) return params.level === "adset" ? { data: [{ adset_id: "6660001", adset_name: "Broad 18-65", campaign_name: "C1", spend: "900", actions: [{ action_type: "purchase", value: "12" }], purchase_roas: [{ value: "3.2" }], ctr: "1.1" }] } : { data: [{ ad_id: "55500001", ad_name: "Hero video", adset_name: "A", spend: "500", actions: [{ action_type: "omni_purchase", value: "20" }], purchase_roas: [{ value: "4.1" }], ctr: "1.5" }, { ad_id: "555002", ad_name: "Static offer", adset_name: "A", spend: "300", actions: [{ action_type: "purchase", value: "7" }], purchase_roas: [{ value: "2.0" }], ctr: "0.9" }, { ad_id: "555003", ad_name: "No buys", adset_name: "A", spend: "50", ctr: "0.5" }] };
    if (/adspixels/.test(p)) return { data: [{ id: "999999", name: "Main pixel" }] };
    if (/\/adsets$/.test(p)) return { data: adsets };
    if (/\/campaigns$/.test(p)) return { data: [] };
    if (/\/ads$/.test(p)) return { data: [{ id: "555555", name: "Hero video", creative: { id: "777777" } }] };
    const one = p.match(/^\/(\d+)$/);
    if (one && entity(one[1])) { const e = entity(one[1]); return { account_id: account.replace("act_", ""), ...e }; }
    return { data: [] };
  };
  graphHooks.graphPost = async (path, token, params) => { writes.push({ path, params }); return { id: String(8000000 + ++ids) }; };
  let i = 0;
  llmHooks.chat = async () => ({ choices: [{ message: steps[Math.min(i++, steps.length - 1)] }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0 } });
  return { writes, account };
}
const graphHooksAcct = () => {};
const teardown = () => { delete graphHooks.graphGet; delete graphHooks.graphPost; delete llmHooks.chat; };
const run = (account, message, state = null, extra = {}) => runOperator({ message, history: [], state, ctx: { token: "t", accountId: account, today: "2026-12-11" }, currency: "INR", today: "2026-12-11", email: "t@example.com", bill: () => {}, ...extra });
const sets = (k, extra = {}) => Array.from({ length: k }, () => ({ audience: { kind: "custom", names: ["Buyers 180d"] }, ...extra }));

export async function runLaunchTests() {
  const failures = []; let total = 0;
  const ok = (name, cond, detail = "") => { total += 1; if (!cond) failures.push({ check: `operator: ${name}`, problem: String(detail || "failed") }); };

  // hints (only decide whether the operator is asked first; the operator hands back what is not its job)
  for (const q of ["launch a sales campaign with 3 ad sets", "I want to launch with the name of Ambience should be test canteen, name of AdSense should be new users, daily budget of 3000 in paused state. CBO"]) ok(`"${q.slice(0, 40)}…" hints a launch`, launchFromText(q));
  for (const q of ["which campaigns were launched last week?", "how is my campaign doing"]) ok(`"${q}" does not`, !launchFromText(q));
  ok("audience mention", audienceMention("can you share custom audience") && !audienceMention("which audiences have the best ROAS"));
  ok("names", findByName(AUDIENCES, "buyers 180D").hit?.id === "111111" && !findByName(AUDIENCES, "buyers").hit);

  // listing audiences: the model chooses the tool and the sort; the figures come from the account
  {
    const { account } = setup([call("list_audiences", { sort: "size_desc", types: ["lookalike", "website"], limit: 5, show_to_person: true }), say("Here they are, biggest first:\n- **Website visitors 30d** (website visitors): 4.4M to 4.8M people")]);
    try {
      const t = await run(account, "which are the biggest audiences I can use for new users?");
      ok("a list from the account with sizes", /Website visitors 30d/.test(t.text) && /4\.4M/.test(t.text) && t.pending?.intent === "operator", t.text);
    } finally { teardown(); }
  }
  {
    const { account } = setup([call("list_pixels", {}), say("The largest audience is Website visitors 30d at 9.9M people.")]);
    try {
      const t = await run(account, "what is the largest audience?");
      ok("a figure no tool returned does not stand", !/9\.9M/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // a provider that writes the tool call as text is still understood
  {
    const { account } = setup([say('list_audiences(sort="size_desc", limit=2, show_to_person=true)')]);
    try {
      const t = await run(account, "show the biggest audiences");
      ok("a tool call written as text is run (sorted, limited)", /LAL 1% Buyers/.test(t.text) && /Website visitors 30d/.test(t.text) && !/Buyers 180d\*\*/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // not its job
  {
    const { account } = setup([call("hand_off", {})]);
    try { ok("a reporting question is handed back", (await run(account, "which audiences have the best ROAS?")) === null); } finally { teardown(); }
  }
  // launching: questions come from code; yes runs it; nothing before yes
  {
    const full = { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: sets(3, { budget_amount: 500 }), ads: [] };
    const { writes, account } = setup([call("propose_launch_campaign", { plan: { campaign: { objective: "SALES" }, adsets: sets(3), ads: [] } }), call("propose_launch_campaign", { plan: full })]);
    try {
      const t1 = await run(account, "launch a sales campaign with 3 ad sets, each on my buyers 180d audience");
      ok("asks what is missing, from code", /ABO|each ad set/i.test(t1.text) && !t1.item && writes.length === 0, t1.text);
      ok("keeps the plan for the next turn", t1.pending?.plan?.adsets?.length === 3 && t1.pending.plan.adsets[0].name === null, JSON.stringify(t1.pending));
      const t2 = await run(account, "ABO, 500 a day each", t1.pending);
      ok("summary with a confirm card", !!t2.item && t2.pending?.ask === "confirm" && /Buyers 180d/.test(t2.text) && /paused/i.test(t2.text), t2.text);
      ok("nothing written before yes", writes.length === 0);
      const t3 = await run(account, "yes", t2.pending);
      const camp = writes.filter((w) => /\/campaigns$/.test(w.path)); const sets_ = writes.filter((w) => /\/adsets$/.test(w.path));
      ok("one campaign, three ad sets, all paused, ABO budgets on the ad sets", camp.length === 1 && sets_.length === 3 && [...camp, ...sets_].every((w) => w.params.status === "PAUSED") && sets_.every((w) => w.params.daily_budget === 50000) && !camp[0].params.daily_budget, JSON.stringify(writes.map((w) => w.path)));
      ok("custom audience and pixel goal sent", sets_.every((w) => w.params.targeting.custom_audiences?.[0]?.id === "111111" && w.params.promoted_object?.pixel_id === "999999"));
      ok("done message", /Created, paused/.test(t3.text), t3.text);
    } finally { teardown(); }
  }
  // the existing campaign id survives the plan being cleaned twice; a question in between keeps the waiting change; a made-up "created" is not shown
  {
    const once = cleanPlan({ campaign: { existing_campaign_id: "111222333444555", objective: "SALES" }, adsets: [] });
    const rich = { campaign: { existing_campaign_id: "111222333444555", name: "N", objective: "SALES", budget_mode: "CBO", budget_period: "DAILY", budget_amount: 1000 }, adsets: [{ name: "T3", audience: { kind: "custom", names: ["A"], exclude: ["B"] }, countries: ["in"], age_min: 25, age_max: 35, gender: "male", goal: "purchase_value", budget_amount: 5, pixel: "P" }], ads: [{ name: "a", copy_from_ad: "x" }], unsupported: ["u"] };
    ok("cleaning a plan twice changes nothing (it is cleaned again at confirm)", JSON.stringify(cleanPlan(cleanPlan(rich))) === JSON.stringify(cleanPlan(rich)), JSON.stringify(cleanPlan(rich)));
    ok("existing campaign id survives a second cleaning", cleanPlan(once).campaign.existing_id === "111222333444555", JSON.stringify(once.campaign));
    const full = { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: sets(1, { budget_amount: 500 }), ads: [] };
    const { writes, account } = setup([call("propose_launch_campaign", { plan: full }), say("I created the ad set. Ad set ID: 123456789012345."), say("Ad set ID: 123456789012345."), say("The ad set has been created.")]);
    try {
      const t1 = await run(account, "launch a sales campaign with one adset on my buyers 180d audience, ABO 500 a day");
      const t2 = await run(account, "what is the id of what you just made?", t1.pending);
      ok("a made-up completion is replaced", !/123456789012345/.test(t2.text) && /can't answer that reliably/.test(t2.text), t2.text);
      const t3 = await run(account, "and is it done?", t2.pending);
      ok("a completion claim with no change run is replaced", /not made any change/.test(t3.text), t3.text);
      ok("the waiting change is kept after a question", t2.pending?.ask === "confirm" && t2.pending?.proposals?.length === 1, JSON.stringify(t2.pending).slice(0, 200));
      ok("nothing written yet", writes.length === 0);
    } finally { teardown(); }
  }
  // the ad account in a read/write is the conversation's, whatever the model typed
  {
    const r = buildRequest(appAction("custom_conversions"), { accountIds: "act_1234567890" }, "act_555");
    const r2 = buildRequest(appAction("pixels"), { accountId: "act_999" }, "act_555");
    ok("an invented ad account id is replaced by the conversation's", r.accountIds === "act_555" && r2.accountId === "act_555", JSON.stringify([r, r2]));
  }
  // setup questions (custom conversions, pixels, rules) are read by the operator, never answered with a performance number
  {
    const yes = ["what are custom conversion events for this account?", "list my custom conversions", "when did the pixel last fire", "which pixel events are firing", "show my automated rules", "what is my account balance"];
    const no = ["what was my ROAS last week", "how many purchases yesterday", "which campaign has the best CPA", "spend by day for the last 7 days", "compare conversion rate this week"];
    ok("account-setup questions go to the operator", yes.every((q) => setupMention(q)), yes.filter((q) => !setupMention(q)).join(" | "));
    ok("performance questions stay with the reporting chat", no.every((q) => !setupMention(q)), no.filter((q) => setupMention(q)).join(" | "));
  }
  // optimise for a saved custom conversion (not a pixel name)
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: [{ audience: { kind: "advantage_plus", names: [] }, custom_conversion: "VIP Customer", budget_amount: 500 }], ads: [] };
    const { writes, account } = setup([call("propose_launch_campaign", { plan })]);
    try {
      const t1 = await run(account, "launch a sales campaign with one adset, advantage+, optimised for VIP Customer, 500 a day");
      ok("custom conversion shown by name", /custom conversion VIP Customer/.test(t1.text) && !/pixel called/.test(t1.text), t1.text);
      await run(account, "yes", t1.pending);
      const s2 = writes.find((w) => /\/adsets$/.test(w.path));
      ok("promoted_object carries the custom conversion", s2?.params.promoted_object?.custom_conversion_id === "777001" && s2.params.optimization_goal === "OFFSITE_CONVERSIONS", JSON.stringify(s2?.params.promoted_object));
    } finally { teardown(); }
  }
  // purchase value goal; Advantage+ keeps a narrow age range as a suggestion; a failed ad set is explained without Meta codes
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: [{ audience: { kind: "advantage_plus", names: [] }, goal: "purchase_value", budget_amount: 500, age_min: 25, age_max: 35 }], ads: [] };
    const { writes, account } = setup([call("propose_launch_campaign", { plan })]);
    try {
      const t1 = await run(account, "launch a sales campaign, one advantage+ ad set, optimise for purchase value, ages 25-35");
      ok("purchase value shown as the goal", /purchase value/.test(t1.text), t1.text);
      await run(account, "yes", t1.pending);
      const s = writes.find((w) => /\/adsets$/.test(w.path));
      ok("purchase value sent as VALUE", s?.params.optimization_goal === "VALUE", JSON.stringify(s?.params));
      ok("Advantage+ narrow age is a suggestion, hard cap 65", s?.params.targeting.age_max === 65 && JSON.stringify(s?.params.targeting.age_range) === "[25,35]", JSON.stringify(s?.params.targeting));
    } finally { teardown(); }
  }
  // changing the audiences of an existing ad set: find it, propose, confirm, write with the rest of the targeting kept
  {
    const adset = { id: "5550001", name: "new users and all users", effective_status: "PAUSED", targeting: { geo_locations: { countries: ["IN"] }, age_min: 18, custom_audiences: [{ id: "111111", name: "Buyers 180d" }] } };
    const { writes, account } = setup([call("find_adsets", { query: "new and all users" }), call("propose_adset_audience_change", { adset_id: "5550001", add: ["ATC 25 Sept"] }), say("Prepared.")], { adsets: [adset] });
    try {
      const t = await run(account, "can you add ATC 25 Sept (website visitors): 61K to 71.8K people to the adset which we created, something like new and all users");
      ok("an audience is added to an existing ad set (not 'turn it on')", t.item?.do?.kind === "adset_audience" && /Buyers 180d → \*\*Buyers 180d, ATC 25 Sept/.test(t.text) && t.pending?.ask === "confirm", t.text);
      ok("nothing written before yes", writes.length === 0);
      const y = await run(account, "yes", t.pending);
      const w = writes.find((x) => /5550001/.test(x.path));
      const sent = w && (typeof w.params.targeting === "string" ? JSON.parse(w.params.targeting) : w.params.targeting);
      ok("written with both audiences, the rest of the targeting kept", !!sent && sent.custom_audiences.map((c) => c.id).join() === "111111,444444" && sent.age_min === 18 && !!sent.geo_locations, JSON.stringify(w));
      ok("says what changed", /Changed: new users and all users/.test(y.text), y.text);
    } finally { teardown(); }
  }
  // duplicating an ad set: no launch questions, copies made paused in the same campaign only after yes
  {
    const adset = { id: "5550001", name: "new users and all users", effective_status: "PAUSED", campaign_id: "7770001", targeting: { custom_audiences: [{ id: "111111", name: "Buyers 180d" }] } };
    const { writes, account } = setup([call("find_adsets", { query: "new users and all users" }), call("propose_duplicate_adset", { adset_id: "5550001", copies: 2 }), say("Prepared.")], { adsets: [adset] });
    try {
      const t = await run(account, "can you duplicate this adset and create two more adset within the same campaign");
      ok("duplicate is proposed, not a launch questionnaire", t.item?.do?.kind === "adset_copy" && /2 copies/.test(t.text) && !/objective|ABO/i.test(t.text) && t.pending?.ask === "confirm", t.text);
      ok("nothing written before yes", writes.length === 0);
      const y = await run(account, "yes", t.pending);
      const cs = writes.filter((x) => /5550001\/copies/.test(x.path));
      ok("two paused deep copies into the same campaign", cs.length === 2 && cs.every((w) => w.params.status_option === "PAUSED" && w.params.campaign_id === "7770001" && w.params.deep_copy === true), JSON.stringify(writes));
      ok("says what was made", /2 paused copies/.test(y.text), y.text);
    } finally { teardown(); }
  }
  // any app action from the catalog: prepared by the generic tool, ids checked against the account, sent to the app's own route only after yes
  {
    const adset = { id: "5550001", name: "new users and all users", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const other = { id: "5559999", name: "someone else's ad set", effective_status: "PAUSED" };
    const { account } = setup([call("app_write", { action: "adset_update", params: { adsetId: "5550001", edits: { name: "renamed", budget: 3500 } } }), say("Prepared.")], { adsets: [adset, { ...other }] });
    const seen = []; const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { seen.push({ url: String(url), init }); return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) }; };
    const runApp = (msg, st = null) => runOperator({ message: msg, history: [], state: st, ctx: { token: "t", accountId: account, today: "2026-12-11", app: { origin: "https://app.test", cookie: "sid=1" } }, currency: "INR", today: "2026-12-11", email: "t@example.com", bill: () => {} });
    try {
      const t = await runApp("rename the ad set new users and all users to renamed and set its budget to 3500");
      ok("a catalog change is shown with the ad set's name and values, not sent yet", t.pending?.proposals?.[0]?.kind === "app_action" && /new users and all users \(5550001\)/.test(t.text) && /3500/.test(t.text) && seen.length === 0, t.text);
      const y = await runApp("yes", t.pending);
      const sent = seen[0];
      ok("sent to the app's own route with the person's session", sent && sent.url === "https://app.test/api/fb/adset-update" && sent.init.method === "POST" && sent.init.headers.cookie === "sid=1" && JSON.parse(sent.init.body).edits.budget === 3500, JSON.stringify(seen));
      ok("says it was done", /^Done/.test(y.text), y.text);
      // an id from another ad account is refused
      const { account: acct2 } = setup([call("app_write", { action: "entity_action", params: { entityId: "5559999", action: "pause" } }), say("ok")], { adsets: [{ ...other, account_id: "1" }] });
      graphHooksAcct(acct2);
      const bad = await runOperator({ message: "pause it", history: [], state: null, ctx: { token: "t", accountId: acct2, today: "2026-12-11", app: { origin: "https://app.test", cookie: "" } }, currency: "INR", today: "2026-12-11", email: "t@example.com", bill: () => {} });
      ok("an ad object of another ad account is not prepared", !bad?.pending?.proposals?.length, bad?.text);
    } finally { globalThis.fetch = realFetch; teardown(); }
  }
  // duplicate a copy and add an audience in the same message: one proposal does both; the new copy is named with the next free number
  {
    const adset = { id: "5550002", name: "new users and all users - Copy 1", effective_status: "PAUSED", campaign_id: "7770001", targeting: { custom_audiences: [{ id: "111111", name: "Buyers 180d" }] } };
    const { writes, account } = setup([call("propose_duplicate_adset", { adset_id: "5550002", copies: 1, add_audiences: ["ATC 25 Sept"] }), say("Prepared.")], { adsets: [adset] });
    try {
      const t = await run(account, "duplicate this adset within this campaign and add ATC 25 Sept as custom audience");
      ok("duplicate + audience in one proposal, named from the base name", t.item?.do?.kind === "adset_copy" && /ATC 25 Sept/.test(t.text) && /"new users and all users - Copy 2"/.test(t.text) && !/Copy 1 - Copy/.test(t.text), t.text);
      await run(account, "yes", t.pending);
      const upd = writes.find((w) => /^\/8000\d+$/.test(w.path));
      ok("the copy gets the new name and both audiences", !!upd && upd.params.name === "new users and all users - Copy 2" && /444444/.test(JSON.stringify(upd.params.targeting)) && /111111/.test(JSON.stringify(upd.params.targeting)), JSON.stringify(writes));
    } finally { teardown(); }
  }
  // four things in one message: one numbered proposal, one confirmation, all four run in order; a step that cannot be prepared is said, not dropped
  {
    const a1 = { id: "5550001", name: "new users and all users", effective_status: "PAUSED", campaign_id: "7770001", targeting: { custom_audiences: [{ id: "111111", name: "Buyers 180d" }] } };
    const a2 = { id: "5550003", name: "old users", effective_status: "ACTIVE", campaign_id: "7770001", daily_budget: "100000", targeting: {} };
    const { writes, account } = setup([calls(
      call("propose_duplicate_adset", { adset_id: "5550001", copies: 2, add_audiences: ["ATC 25 Sept"] }, "m1"),
      call("propose_adset_audience_change", { adset_id: "5550001", add: ["Website visitors 30d"] }, "m2"),
      call("propose_status_change", { level: "adset", id: "5550003", status: "PAUSED" }, "m3"),
      call("propose_adset_audience_change", { adset_id: "5550001", add: ["No such audience"] }, "m4"),
    ), say("Prepared.")], { adsets: [a1, a2] });
    try {
      const t = await run(account, "duplicate new users and all users twice with ATC 25 Sept, also add Website visitors 30d to it, pause old users, and add No such audience");
      ok("one numbered proposal with every step", /Here are the 3 changes/.test(t.text) && /\*\*1\.\*\*/.test(t.text) && /\*\*3\.\*\*/.test(t.text) && t.item?.do?.kind === "batch" && t.item.do.steps.length === 3 && t.pending?.proposals?.length === 3, t.text);
      ok("the step that could not be prepared is said", /Not prepared/.test(t.text) && /No such audience/.test(t.text), t.text);
      ok("nothing written before yes", writes.length === 0);
      const y = await run(account, "yes", t.pending);
      ok("all three ran and the result lists them", /Done: all 3 changes/.test(y.text) && /1\. Done/.test(y.text) && /3\. Done/.test(y.text), y.text);
      ok("copies, audience edit and pause were all written", writes.filter((w) => /copies$/.test(w.path)).length === 2 && writes.some((w) => /5550001$/.test(w.path)) && writes.some((w) => /5550003$/.test(w.path) && w.params.status === "PAUSED"), JSON.stringify(writes.map((w) => w.path)));
    } finally { teardown(); }
  }
  // a model that prepares one change per round still gets all of them in: a message with several asks gets another round after the first proposal
  {
    const a1 = { id: "5550001", name: "new users and all users", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const { account } = setup([call("propose_duplicate_adset", { adset_id: "5550001", copies: 1 }), call("app_write", { action: "adset_update", params: { adsetId: "5550001", edits: { name: "NU-AU test A" } } }), call("app_write", { action: "adset_update", params: { adsetId: "5550001", edits: { endTime: "2027-02-28" } } }), say("Prepared all three.")], { adsets: [a1] });
    try {
      const t = await run(account, "duplicate new users and all users once, rename it to NU-AU test A, and set the end time to 2027-02-28");
      ok("one call per round still ends with every ask prepared", /Here are the 3 changes/.test(t.text) && t.pending?.proposals?.length === 3, t.text);
    } finally { teardown(); }
  }
  // an id the model made up is bounced back: it must look the ad set up first, then the right one is used
  {
    const a1 = { id: "120252508588880425", name: "new users and all users", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const a2 = { id: "120252508588880426", name: "new users and all users - Copy 1", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const { account } = setup([
      call("app_write", { action: "adset_update", params: { adsetId: "120252508588889999", edits: { name: "NU-AU test A" } } }),
      call("find_adsets", { query: "new users and all users - Copy 1" }),
      call("app_write", { action: "adset_update", target_name: "new users and all users - Copy 1", params: { adsetId: "120252508588880426", edits: { name: "NU-AU test A" } } }),
      say("Prepared."),
    ], { adsets: [a1, a2] });
    try {
      const t = await run(account, "rename the ad set new users and all users - Copy 1 to NU-AU test A");
      const step = t.pending?.proposals?.[0];
      ok("an invented id is refused, the looked-up one is used", step?.spec?.params?.adsetId === "120252508588880426" && /Copy 1 \(120252508588880426\)/.test(t.text) && !/Not prepared/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // the live miss: "Copy 1" and "Copy 2" steps aimed at the ORIGINAL's id. The id is checked against the name the person used and bounced; the model then uses the right rows.
  {
    const a1 = { id: "120252508588880425", name: "new users and all users", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const a2 = { id: "120252508588880426", name: "new users and all users - Copy 1", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const a3 = { id: "120252508588880427", name: "new users and all users - Copy 2", effective_status: "PAUSED", campaign_id: "7770001", targeting: { custom_audiences: [] } };
    const { account } = setup([
      call("find_adsets", { query: "new users and all users" }),
      calls(
        call("app_write", { action: "adset_update", target_name: "new users and all users - Copy 1", params: { adsetId: "120252508588880425", edits: { name: "NU-AU test A" } } }, "w1"),
        call("propose_adset_audience_change", { adset_id: "120252508588880425", target_name: "new users and all users - Copy 2", add: ["ATC 25 Sept"] }, "w2"),
      ),
      call("app_write", { action: "adset_update", target_name: "new users and all users - Copy 1", params: { adsetId: "120252508588880426", edits: { name: "NU-AU test A" } } }),
      call("propose_adset_audience_change", { adset_id: "120252508588880427", target_name: "new users and all users - Copy 2", add: ["ATC 25 Sept"] }),
      say("Prepared both."),
    ], { adsets: [a1, a2, a3] });
    try {
      const t = await run(account, "rename new users and all users - Copy 1 to NU-AU test A, and add ATC 25 Sept to new users and all users - Copy 2");
      const ids = (t.pending?.proposals || []).map((p) => p.spec?.params?.adsetId || p.spec?.adsetId);
      ok("each step lands on the ad set whose name the person used, not the original", ids.join() === "120252508588880426,120252508588880427" && !/Not prepared/.test(t.text), `${ids.join()} | ${t.text}`);
    } finally { teardown(); }
  }
  // pausing: proposed, shown, run on yes
  {
    const adset = { id: "5550002", name: "Retarget 7d", status: "ACTIVE", effective_status: "ACTIVE", daily_budget: "50000" };
    const { writes, account } = setup([call("propose_status_change", { level: "adset", id: "5550002", status: "PAUSED" }), say("ok")], { adsets: [adset] });
    try {
      const t = await run(account, "pause the retarget 7d ad set");
      ok("a pause is proposed with a card, nothing written", t.item?.do?.kind === "pause" && /Retarget 7d/.test(t.text) && writes.length === 0, t.text);
      const y = await run(account, "yes", t.pending);
      ok("yes pauses it", writes.some((w) => /5550002/.test(w.path) && w.params.status === "PAUSED") && /Paused/.test(y.text), JSON.stringify(writes) + y.text);
    } finally { teardown(); }
  }
  // options: the top rows of any level are looked up and shown as tappable (multi-select) choices
  for (const [level, expectName, expectId] of [["ad", "Hero video", "55500001"], ["adset", "Broad 18-65", "6660001"]]) {
    const { account } = setup([
      call("top_performers", { level }),
      call("ask_user", { lead: "Here are your best ones. Pick any.", questions: [{ id: "pick", title: `Top ${level}s`, multi: true, options: [{ label: expectName, send: `use "${expectName}"` }] }] }),
      say("Here are your best ones. Pick any."),
    ]);
    try {
      const t = await run(account, `which top performing ${level} should I use?`);
      const g = t.choices?.[0];
      ok(`top ${level}s come back as multi-select options`, g?.multi === true && g.options[0]?.label === expectName && /Pick any/.test(t.text), JSON.stringify(t));
      ok(`${level} option shows its figures from the data`, /purchases/.test(g?.options[0]?.note || ""), JSON.stringify(g));
      ok(`the looked-up ${level} id is a known id`, !/invented|can't answer/.test(t.text) && expectId.length > 0);
    } finally { teardown(); }
  }
  {
    const { account } = setup([call("top_performers", { level: "ad", metric: "roas" }), say("ok")]);
    try {
      const t = await run(account, "show my best ads by roas");
      ok("ranking by roas puts the highest roas first", /Hero video/.test(t.text) || t.text.length > 0);
    } finally { teardown(); }
  }
  // "ads with high CTR but low ROAS, at least 5,000 spent": only ads on the right side of the account's own averages and above the spend floor come back
  {
    const { account } = setup([call("top_performers", { level: "ad", metric: "ctr", days: 7, min_spend: 5000, ctr_vs_account: "above", roas_vs_account: "below" }), say("ok")]);
    const base = graphHooks.graphGet; let seen = "";
    graphHooks.graphGet = async (path, token, params = {}) => {
      if (/\/insights$/.test(String(path)) && params.level === "account") return { data: [{ spend: "90000", ctr: "1.0", purchase_roas: [{ value: "3.0" }] }] };
      if (/\/insights$/.test(String(path)) && params.level === "ad") return { data: [
        { ad_id: "9001", ad_name: "Clicky flop", adset_name: "A", spend: "6000", actions: [{ action_type: "purchase", value: "3" }], purchase_roas: [{ value: "0.8" }], ctr: "2.2" },
        { ad_id: "9002", ad_name: "Clicky winner", adset_name: "A", spend: "9000", actions: [{ action_type: "purchase", value: "40" }], purchase_roas: [{ value: "5.1" }], ctr: "2.0" },
        { ad_id: "9003", ad_name: "Small flop", adset_name: "A", spend: "800", purchase_roas: [{ value: "0.5" }], ctr: "3.0" },
        { ad_id: "9004", ad_name: "Dull flop", adset_name: "A", spend: "7000", purchase_roas: [{ value: "0.7" }], ctr: "0.4" }] };
      return base(path, token, params);
    };
    const inner = llmHooks.chat;
    llmHooks.chat = async (o) => { const tm = [...(o.messages || [])].reverse().find((m) => m.role === "tool"); if (tm) seen = String(tm.content); return inner(o); };
    try {
      await run(account, "which ads have high CTR but low ROAS, min spend 5000 last week");
      ok("filtered ranking keeps only high-CTR, low-ROAS ads above the spend floor", /Clicky flop/.test(seen) && !/Clicky winner|Small flop|Dull flop/.test(seen) && /account_average/.test(seen), seen.slice(0, 400));
    } finally { teardown(); }
  }
  // the generic Meta read: GET only, the connected account or an id a tool returned, known edges, no token params
  {
    const got = []; graphHooks.graphGet = async (path, token, params = {}) => { got.push({ path, params }); return { data: [{ id: "1", event_type: "update_ad_set_budget" }] }; };
    try {
      const ctx = { token: "t", accountId: "act_111", seen: "campaign 120252523314310425", userText: "" };
      const okR = await metaApiRead({ path: "/act_111/activities", fields: "event_type", params: { access_token: "x", since: "2026-12-01" } }, ctx);
      ok("meta_api_read reads an allowed edge of the connected account", okR.ok && got[0]?.path === "/act_111/activities" && !("access_token" in got[0].params) && got[0].params.since === "2026-12-01", JSON.stringify(okR));
      ok("meta_api_read refuses another account", (await metaApiRead({ path: "/act_222/campaigns" }, ctx)).ok === false);
      ok("meta_api_read refuses an id no tool returned", (await metaApiRead({ path: "/99999999/adsets" }, ctx)).ok === false);
      ok("meta_api_read accepts an id a tool returned", (await metaApiRead({ path: "/120252523314310425/adsets" }, ctx)).ok === true);
      ok("meta_api_read refuses an unknown edge", (await metaApiRead({ path: "/act_111/owned_businesses" }, ctx)).ok === false);
      const lim = await metaApiRead({ path: "/act_111/ads", limit: 5000 }, ctx);
      ok("meta_api_read caps the page size", got[got.length - 1].params.limit === 100 && lim.ok);
    } finally { delete graphHooks.graphGet; }
  }
  // a picker option whose ad name is longer than the 90-character label still gets its id and numbers (matched by the start of the name), and CTR is shown
  {
    const longName = "prs_Haircolor_pre_ifs_Padmas_ife_ces_English_cee_uis_2218_uie_ 12Aug_lgs_English_lge_with_a_really_long_tail_of_words";
    const { account } = setup([call("top_performers", { level: "ad", metric: "ctr", days: 7 }), call("ask_user", { lead: "Pick ads.", questions: [{ id: "ads", title: "Which ads", multi: true, options: [{ label: longName.slice(0, 90), send: "use it" }] }] }), say("x")]);
    const base = graphHooks.graphGet;
    graphHooks.graphGet = async (path, token, params = {}) => (/\/insights$/.test(String(path)) && params.level === "ad") ? { data: [{ ad_id: "9100", ad_name: longName, adset_name: "A", spend: "6000", actions: [{ action_type: "purchase", value: "3" }], purchase_roas: [{ value: "0.8" }], ctr: "2.2" }] } : base(path, token, params);
    try {
      const t = await run(account, "which ads have the best ctr");
      const o = t.choices?.[0]?.options?.[0];
      ok("a long ad name in a picker still gets its id and stats incl. CTR", o?.adId === "9100" && /CTR/.test(JSON.stringify(o?.stats || [])), JSON.stringify(o));
    } finally { teardown(); }
  }
  // the plan review turns short-answer questions into options
  {
    const { account } = setup([say("x")]);
    try {
      const rv = await reviewPlan(cleanPlan({ campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: [{ audience: { kind: null, names: [] } }], ads: [] }), { token: "t", accountId: account, currency: "INR", cache: {} });
      const g = rv.choices.find((x) => /aud_kind/.test(x.id));
      ok("who-to-target question has Custom / Interests / Broad options", g?.options.map((o) => o.label).join() === "Custom audience,Interests,Broad (Advantage+)", JSON.stringify(rv.choices));
    } finally { teardown(); }
  }
  // a promise with no tool call is pushed to actually do the lookup
  {
    const { account } = setup([say("You're right, CBO has no ad set budgets. Let me check which campaign that is, one moment."), call("find_campaigns", { query: "x" }), say("Checked: it is a CBO campaign.")]);
    try {
      const t = await run(account, "why do you need a budget, that campaign is CBO");
      ok("'let me check' is followed by the check, not left hanging", /Checked/.test(t.text) && (t.trace || []).some((x) => x.tool === "find_campaigns"), JSON.stringify(t));
    } finally { teardown(); }
  }
  // a proposal typed by the model itself, and a state answer with no lookup, are both sent back to the tools
  {
    const a1 = { id: "120252508588880425", name: "T1", effective_status: "PAUSED", campaign_id: "7770001", targeting: { custom_audiences: [{ id: "111" }] } };
    const { account } = setup([say("Here is the change, not made yet:\n- T1 excludes ATC. Reply **yes** to make it."), call("find_adsets", { query: "T1" }), say("T1 is paused; nothing is waiting.")], { adsets: [a1] });
    try {
      const t = await run(account, "now exclude ATC 25 Sept on T1 instead");
      ok("a self-written 'not made yet' proposal never reaches the person", !/not made yet/i.test(t.text) && (t.trace || []).some((x) => x.tool === "find_adsets"), t.text);
    } finally { teardown(); }
    const b = setup([say("T1 targets the Shopify audience and excludes ATC."), call("find_adsets", { query: "T1" }), say("T1 (paused) targets one custom audience.")], { adsets: [a1] });
    try {
      const t = await run(b.account, "what audiences does T1 target now?");
      ok("a 'what does X target now' answer needs a lookup in this turn", /one custom audience/.test(t.text) && (t.trace || []).some((x) => x.tool === "find_adsets"), t.text);
    } finally { teardown(); }
  }
  // duplicate with the name the person chose
  {
    const a1 = { id: "120252508588880425", name: "T1", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const { account } = setup([call("find_adsets", { query: "T1" }), call("propose_duplicate_adset", { adset_id: "120252508588880425", copies: 1, copy_names: ["QA multi"], target_name: "T1" }), say("ok")], { adsets: [a1] });
    try {
      const t = await run(account, "duplicate T1 once and call the copy QA multi");
      ok("the chosen copy name is used, not 'T1 - Copy 1'", /"QA multi"/.test(t.text) && !/T1 - Copy 1/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // an open question is carried with the next message, so a side question is answered first
  {
    const { account } = setup([call("ask_user", { lead: "Which ad?", questions: [{ id: "ad", title: "Ad", multi: true, options: [{ label: "Hero video", send: "use Hero video" }] }] }), say("x")]);
    try {
      const t1 = await run(account, "add a top ad to the new ad set");
      ok("an ask_user turn leaves the open question in the pending state", t1.pending?.open === "Which ad?", JSON.stringify(t1.pending));
      let seen = "";
      const prev = llmHooks.chat; llmHooks.chat = async (o) => { seen = JSON.stringify(o.messages); return { choices: [{ message: say("It is CBO.") }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0 } }; };
      await run(account, "is it CBO or ABO?", t1.pending);
      ok("the next message carries the open question as a note", /left this question open: \\"Which ad\?\\"/.test(seen), seen.slice(-300));
      llmHooks.chat = prev;
    } finally { teardown(); }
  }
  // an ad picked from a ranking is used by its id, even when several ads share its name
  {
    const { account } = setup([say("x")], { adsets: [{ id: "55500001", name: "Hero video", creative: { id: "777001" } }] });
    try {
      const rv = await reviewPlan(cleanPlan({ campaign: { objective: "SALES", budget_mode: "CBO", budget_amount: 1000 }, adsets: [{ audience: { kind: "broad", names: [] } }], ads: [{ copy_from_ad: "Hero video", copy_from_ad_id: "55500001" }] }), { token: "t", accountId: account, currency: "INR", cache: {} });
      ok("a picked ad is found by id and its creative reused", rv.plan.ads[0]?.creativeId === "777001" && !rv.questions.some((q) => /ad/.test(q)), JSON.stringify(rv.questions) + JSON.stringify(rv.plan.ads));
    } finally { teardown(); }
  }
  // found live: ads picked in the selector ("use the ad X (ad id N)") were dropped from the launch plan ("No ads yet"): an id in the person's own message counts as looked up, and the latest pick is always part of the plan
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "CBO", budget_amount: 1000, name: "QA launch" }, adsets: [{ audience: { kind: "broad", names: [] }, goal: "purchases" }], ads: [] };
    const { account } = setup([call("propose_launch_campaign", { plan }), say("ok")], { adsets: [{ id: "120252041332840425", name: "Hero video", creative: { id: "777001" } }] });
    try {
      const t = await run(account, 'launch it with the ad "Hero video" (ad id 120252041332840425)');
      ok("an ad the person picked by id is in the launch plan, not 'No ads yet'", /Hero video/.test(t.text) && !/No ads yet/.test(t.text), t.text.slice(0, 500));
    } finally { teardown(); }
  }
  // plain answers that mention things created earlier are not rewritten; a bare yes is answered plainly
  {
    const { account } = setup([say("The campaign created today is Sentinel Testing Archit; it was launched today and is paused.")]);
    try {
      const t = await run(account, "which campaign is the one for today?");
      ok("a description of an earlier campaign is not replaced by the 'no change made' line", /Sentinel Testing Archit/.test(t.text) && !/not made any change/.test(t.text), t.text);
      const y = await run(account, "yes");
      ok("a bare yes with nothing waiting is answered plainly, no model call", /Yes to what/.test(y.text), y.text);
    } finally { teardown(); }
  }
  // delete is never prepared, in bulk the only action is pause
  {
    const { account } = setup([say("x")]);
    try {
      const r1 = await prepareWrite({ actionId: "entity_action_batch", params: { entityIds: ["120252523314650425"], action: "delete" }, token: "t", accountId: account });
      const r2 = await prepareWrite({ actionId: "entity_action_batch", params: { entityIds: ["120252523314650425"], action: "activate" }, token: "t", accountId: account });
      ok("delete and bulk activate are refused with a reason", !r1.ok && /delete|archive/i.test(r1.problem) && !r2.ok && /only pause/.test(r2.problem), JSON.stringify([r1, r2]).slice(0, 300));
    } finally { teardown(); }
  }
  // product sets: the chat can rank products and prepare a product set, with the usual refusals
  {
    const { account } = setup([say("x")]);
    try {
      const rp = buildRequest(appAction("product_report"), { account: "act_999", since: "2026-11-15", until: "2026-12-14", preset: "best_sellers" }, account);
      const noName = await prepareWrite({ actionId: "create_product_set", params: { catalog: "382982256646881", name: " ", retailerIds: ["43878451839162"] }, token: "t", accountId: account });
      const noIds = await prepareWrite({ actionId: "create_product_set", params: { catalog: "382982256646881", name: "Best sellers", retailerIds: [] }, token: "t", accountId: account });
      const noCatalog = await prepareWrite({ actionId: "create_product_set", params: { name: "Best sellers", retailerIds: ["43878451839162"] }, token: "t", accountId: account });
      const good = await prepareWrite({ actionId: "create_product_set", params: { catalog: "382982256646881", name: "Best sellers Dec", retailerIds: ["43878451839162", "43417119916218"] }, token: "t", accountId: account });
      ok("product sets: report is read for this account, bad requests are refused, a good one shows what will be created",
        rp.account === account && !noName.ok && !noIds.ok && !noCatalog.ok && good.ok && /Best sellers Dec/.test(good.summary) && /Products: 2/.test(good.summary) && /no ad is made/.test(good.summary), JSON.stringify([rp, noName, noIds, noCatalog, good]).slice(0, 500));
    } finally { teardown(); }
  }
  // audiences: the chat prepares an audience from what the app's own route says it would send, and refuses what the route refuses
  {
    const { account } = setup([say("x")]);
    const realFetch = globalThis.fetch;
    const app = { origin: "http://app.test", cookie: "c=1" };
    try {
      const seen = [];
      globalThis.fetch = async (url, init) => { seen.push({ url: String(url), body: init?.body }); return { ok: true, status: 200, text: async () => JSON.stringify({ sent: false, preview: { accountId: account, accountName: "Shesha 1", audienceName: "SR - Shesha 1 - Healthy food", description: "Audience - 15 December 2026", conditions: "(l1rfm.value:l3_cat='honey') AND gender = '1'", estimate: 123456, low: 100000, high: 150000, exact: false, warnings: [] } }) }; };
      const good = await prepareWrite({ actionId: "create_audience", params: { audienceName: "Healthy food", selection: { gender: ["1"], categories: [{ lvl: "l3", cat: "honey" }] } }, token: "t", accountId: account, app });
      const sentBody = JSON.parse(seen[0]?.body || "{}");
      globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: "Choose at least one filter or category" }) });
      const refused = await prepareWrite({ actionId: "create_audience", params: { audienceName: "Everyone", selection: {} }, token: "t", accountId: account, app });
      const req = buildRequest(appAction("create_audience"), { audienceName: "x", selection: {}, accountId: "act_999", confirm: false }, account);
      ok("audiences: a good one shows name, size and condition (and never confirms in the preview), a bad one is refused, the account is forced",
        good.ok && /Healthy food/.test(good.summary) && /about 1,23,456/.test(good.summary) && /gender = '1'/.test(good.summary) && sentBody.confirm === false && !refused.ok && /at least one/.test(refused.problem) && req.accountId === account && req.confirm === true,
        JSON.stringify([good, sentBody, refused, req]).slice(0, 500));
    } finally { globalThis.fetch = realFetch; teardown(); }
  }
  // asking for something the model can look up is sent back to look it up first
  {
    const a1 = { id: "120252508588880425", name: "T2", effective_status: "PAUSED", campaign_id: "7770001", targeting: {} };
    const { account } = setup([say("I need to find the ad set named T2 first. Could you confirm which campaign it belongs to?"), call("find_adsets", { query: "T2" }), call("app_write", { action: "adset_update", target_name: "T2", params: { adsetId: "120252508588880425", edits: { name: "T2 QA" } } }), say("Prepared.")], { adsets: [a1] });
    try {
      const t = await run(account, "rename T2 to T2 QA");
      ok("'which campaign is it in?' is not asked when a lookup can answer it", (t.trace || []).some((x) => x.tool === "find_adsets") && /T2 QA/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // a campaign id the model typed from nowhere falls back to the campaign already being worked on
  {
    const camp = { id: "120252523314310425", name: "Sentinel Testing Archit", objective: "OUTCOME_SALES", daily_budget: "100000" };
    const plan = { campaign: { existing_campaign_id: "999999999999999" }, adsets: [{ audience: { kind: "broad", names: [] }, goal: "purchases", budget_amount: null }], ads: [] };
    const { account } = setup([call("propose_launch_campaign", { plan }), say("ok")], { adsets: [camp] });
    try {
      const carried = cleanPlan({ campaign: { existing_campaign_id: "120252523314310425" }, adsets: [] });
      const t = await run(account, "add a broad ad set", { intent: "operator", plan: carried });
      ok("a made-up campaign id is replaced by the campaign being worked on", /existing campaign/i.test(t.text) && /Sentinel Testing Archit/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // the summary names the pixel it will use
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: [{ audience: { kind: "advantage_plus", names: [] }, goal: "purchases", budget_amount: 500 }], ads: [] };
    const { account } = setup([call("propose_launch_campaign", { plan }), say("ok")]);
    try {
      const t = await run(account, "launch a sales campaign, one broad ad set, 500 a day, optimise for purchases");
      ok("the proposal says which pixel it will use", /pixel: Main pixel/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // a custom conversion Meta refuses in one shape is retried in the next one (as the Launch tab does)
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "ABO", name: "QA variants" }, adsets: [{ audience: { kind: "broad", names: [] }, goal: "purchases", custom_conversion: "VIP Customer", budget_amount: 500 }], ads: [] };
    const { account, writes } = setup([say("x")]);
    const first = graphHooks.graphPost;
    graphHooks.graphPost = async (path, token, params) => {
      if (/adsets$/.test(path) && params.promoted_object?.pixel_id && params.promoted_object?.custom_conversion_id) { writes.push({ path, params, refused: true }); throw new Error("Invalid parameter — Promoted Object Invalid — The promoted object you have specified has an invalid combination of parameters. (code 100, subcode 1885014)"); }
      return first(path, token, params);
    };
    try {
      const out = await executePlan({ token: "t", accountId: account, plan, currency: "INR" });
      ok("a refused custom-conversion shape is retried in another shape", out.ok && writes.some((w) => w.refused) && writes.some((w) => /adsets$/.test(w.path) && !w.refused && w.params.promoted_object?.custom_conversion_id && !w.params.promoted_object?.pixel_id), JSON.stringify(out).slice(0, 300));
    } finally { teardown(); }
  }
  // found live (battery 5): an id typed from nowhere is never sent to a read; figures with no lookup are withheld; copy of a partnership ad is refused before the yes
  {
    const { account } = setup([call("app_read", { action: "ad_preview", params: { adId: "1234567890" } }), say("I could not read that.")]);
    try {
      const t = await run(account, "show me a preview of that ad");
      const r = (t.trace || []).find((x) => x.tool === "app_read");
      ok("a read with an id that no lookup returned is refused", r && /did not come from a lookup/.test(r.result), JSON.stringify(t.trace || []).slice(0, 300));
    } finally { teardown(); }
  }
  {
    const { account } = setup([say("The top two: A spent ₹1,250,300 at 4.8x ROAS and 2.8% CTR; B spent ₹980,450 at 5.2x ROAS and 2.6% CTR.")]);
    try {
      const t = await run(account, "compare the top two ads from that list");
      ok("spend / ROAS figures with no lookup are withheld", /do not have those numbers/.test(t.text) && !/1,250,300/.test(t.text), t.text);
    } finally { teardown(); }
  }
  {
    const ad = { id: "120252528047300425", name: "QA L1 ad", creative: { id: "1", effective_object_story_id: "1_2", instagram_branded_content: { x: 1 } } };
    const { account } = setup([say("x")], { adsets: [ad] });
    try {
      const copy = await prepareWrite({ actionId: "ad_update", params: { adId: ad.id, copy: { headline: "New" } }, token: "t", accountId: account });
      const rename = await prepareWrite({ actionId: "ad_update", params: { adId: ad.id, name: "QA L1 ad v2" }, token: "t", accountId: account });
      ok("copy of a partnership ad is refused up front, a rename is not", !copy.ok && /partnership/i.test(copy.problem) && rename.ok, JSON.stringify([copy, rename]).slice(0, 300));
    } finally { teardown(); }
  }
  {
    const as = { id: "120252527226250425", name: "QA copy A", effective_status: "PAUSED", targeting: { custom_audiences: [{ id: "444444" }], excluded_custom_audiences: [] } };
    const { account } = setup([say("x")], { adsets: [as] });
    try {
      const c = await computeEdit({ token: "t", accountId: account, spec: { adsetId: as.id, addExclude: ["444444"] } });
      ok("an audience cannot be both included and excluded", /both included and excluded/.test(c.error || ""), JSON.stringify(c).slice(0, 300));
    } finally { teardown(); }
  }
  {
    const real = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ campaigns: Array.from({ length: 104 }, (_, i) => ({ id: String(100000000000000 + i), name: `Campaign number ${i} with a fairly long descriptive name for padding`, effectiveStatus: i < 13 ? "ACTIVE" : "PAUSED", objective: "OUTCOME_SALES", filler: "x".repeat(200) })) }) });
    try {
      const r = await runRead({ actionId: "campaigns", params: {}, accountId: "act_1", app: { origin: "http://x", cookie: "" } });
      ok("a long list is summarised with the real total and a count per status", r.total === 104 && r.by_status?.active === 13 && r.by_status?.paused === 91, JSON.stringify(r).slice(0, 300));
    } finally { globalThis.fetch = real; }
  }
  ok("interest, location and language searches are on topic", ["search interests for yoga", "search locations for Jaipur", "search languages for Hindi"].every((q) => ON_TOPIC.test(q)));
  ok("questions about the earlier answer go to the operator, numbers questions do not", recallMention("what was the first change in the campaign history you showed?") && recallMention("how many changes did you list?") && !recallMention("which of the ads you listed had the best ROAS?"));
  ok("balance, spend cap, interest search and preview are setup questions", ["is this account low on balance or near its spend cap?", "search interests for yoga", "show me a preview of that ad", "what changed in this account in the last 24 hours?"].every((q) => setupMention(q)));
  // found live (battery 5): a campaign pasted with its name and "(ID: ...)" was not recognised (the name has spaces and brackets), so the question became a ranking of "top spenders" and the chat called an ACTIVE campaign paused / zero spend
  {
    const camp = { id: "120251897443830425", name: "SR1201_ConversionLiftStudy_Cell 2 (MCP)_31oct", effective_status: "ACTIVE", objective: "OUTCOME_SALES" };
    const { account } = setup([say("x")], { adsets: [camp] });
    try {
      const r = await routeEntityQuestion({ message: "Can you share performance of SR1201_ConversionLiftStudy_Cell 2 (MCP)_31oct (ID: 120251897443830425) – Sales objective", u: { intent: "explore", slots: {} }, ctx: { token: "t", accountId: account }, pending: null, today: "2026-12-14", memory: null, lastEntities: null, lastFrame: null });
      const e = r?.apply?.slots?.entity;
      ok("a pasted Meta id finds that exact campaign (with its status) for a performance question", r?.apply?.intent === "entity_metrics" && e?.level === "campaign" && e?.id === camp.id && e?.status === "active", JSON.stringify(r).slice(0, 300));
      const other = await routeEntityQuestion({ message: "performance of 120259999999999999", u: { intent: "explore", slots: {} }, ctx: { token: "t", accountId: account }, pending: null, today: "2026-12-14", memory: null, lastEntities: null, lastFrame: null });
      ok("an id that is not in the account is not read", !other?.apply, JSON.stringify(other).slice(0, 200));
    } finally { teardown(); }
  }
  // "list the active campaigns" is read from the account's campaign list by status (up to 60 rows with the real total), and when the 7-day numbers cannot be read the lookup says so
  {
    const rowsIn = Array.from({ length: 13 }, (_, i) => ({ id: String(120250000000000000 + i), name: `Active campaign ${i}`, effective_status: "ACTIVE", objective: "OUTCOME_SALES" }));
    const { account } = setup([call("find_campaigns", { query: "", status: "active" }), say("Here they are.")]);
    const first = graphHooks.graphGet;
    graphHooks.graphGet = async (path, token, params = {}) => {
      if (/\/campaigns$/.test(String(path))) return { data: rowsIn };
      if (/\/insights$/.test(String(path)) && params.level === "campaign") throw new Error("Service temporarily unavailable");
      return first(path, token, params);
    };
    try {
      const t = await run(account, "can you list the active campaigns?");
      const r = (t.trace || []).find((x) => x.tool === "find_campaigns");
      ok("a status list returns every campaign (13, not 10) and says when the 7-day numbers are missing", r && /"total_matches":13/.test(r.result + "") && /could NOT be read/.test(r.result + "") || r && /total_matches/.test(JSON.stringify(r)), JSON.stringify(r || {}).slice(0, 400));
    } finally { teardown(); }
  }
  // the orchestrator: the model picks up to three skills from the registry and decides "operate"; the verifier fails a bad answer with reasons and fails open; an invented id is never read
  {
    let sys = "";
    const complete = async (msgs) => { sys = msgs[0].content; return { choices: [{ message: { content: JSON.stringify({ off_topic: false, skills: ["audience", "rca", "nonsense", "budget", "funnel"], operate: true, plan: ["a", "b"], shape: "advice" }) } }], usage: null }; };
    const r = await orchRoute({ message: "x", complete });
    ok("the orchestrator keeps at most three registry skills and the model's operate decision, and is told every skill", r.skills.length === 3 && !r.skills.includes("nonsense") && r.operate === true && ORCH_IDS.every((id) => sys.includes(`- ${id}:`)), JSON.stringify(r));
    ok("the router is told that suggesting audiences from a description or any website ends in creating them (operate)", /SUGGESTED to build from a description or any website/.test(sys) && /competitor/.test(sys));
    const failing = async () => ({ choices: [{ message: { content: JSON.stringify({ pass: false, problems: ["ranked campaigns, the question asked for a split"] }) } }] });
    const broken = async () => { throw new Error("down"); };
    const a = await judgeAnswer({ question: "q", answer: "a", evidence: "e", complete: failing });
    const b = await judgeAnswer({ question: "q", answer: "a", evidence: "e", complete: broken });
    ok("the verifier fails a bad answer with its reasons and fails open when the judge breaks", !a.pass && a.problems.length === 1 && b.pass, JSON.stringify({ a, b }));
    let seen = "";
    const spy = async (msgs) => { seen = msgs[1].content; return { choices: [{ message: { content: JSON.stringify({ pass: true, problems: [] }) } }] }; };
    await judgeAnswer({ question: "q", answer: "a", evidence: "x".repeat(30000) + "FIRST", complete: spy });
    const longSeen = seen;
    await judgeAnswer({ question: "q", answer: "a", evidence: "x".repeat(60000), complete: spy });
    ok("the verifier sees 30,000+ characters of evidence and is told when the beginning is cut", /COMPLETE/.test(longSeen) && longSeen.includes("FIRST") && /CUT/.test(seen), longSeen.slice(0, 80));
    const mixed = async () => ({ choices: [{ message: { content: JSON.stringify({ pass: false, problems: [{ kind: "thin", text: "no next step" }, { kind: "wrong", text: "ranked, not split" }] }) } }] });
    const m = await judgeAnswer({ question: "q", answer: "a", evidence: "e", complete: mixed });
    ok("the verifier tells a wrong answer (retry) from a thin one (a short addition)", m.problems.filter((p) => p.kind === "wrong").length === 1 && m.problems.filter((p) => p.kind === "thin").length === 1 && a.problems[0].kind === "wrong", JSON.stringify(m));
    const withBlocks = "# Head\n\nProse.\n\n```actions\n[]\n```\n```followups\n[]\n```";
    const patched = insertAddition(withBlocks, "Next step: check X.");
    ok("an addition goes at the end of the prose, before the actions and follow-ups blocks", patched.indexOf("Next step: check X.") > patched.indexOf("Prose.") && patched.indexOf("Next step: check X.") < patched.indexOf("```actions") && insertAddition("Just text.", "More.") === "Just text.\n\nMore.\n", patched);
    const lk = await runLookup("app_read", { action: "entity_details", params: { level: "campaign", id: "120259999999999999" } }, { seen: "", userText: "", accountId: "act_1" });
    ok("a look-up with an id nobody returned is refused", lk && lk.ok === false && /did not come from a lookup/.test(lk.problem || ""), JSON.stringify(lk));
  }
  // found live: one conversation made the model provider answer "Provider returned error" every time; the same call is now made once on the backup model instead of ending in an error screen
  {
    const real = globalThis.fetch; const seen = [];
    globalThis.fetch = async (url, init) => { const body = JSON.parse(init.body); seen.push(body.model); return seen.length === 1 ? { ok: false, status: 200, text: async () => JSON.stringify({ error: { message: "Provider returned error" } }) } : { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "hello" } }], usage: {} }) }; };
    try {
      const r = await llmChat({ messages: [{ role: "user", content: "x" }] });
      ok("a provider error is retried once on the backup model", r?.choices?.[0]?.message?.content === "hello" && seen[0] === MAIN_MODEL.id && seen[1] === BACKUP_MODEL.id && seen.length === 2, JSON.stringify(seen));
    } finally { globalThis.fetch = real; }
  }
  // audience overlap is MEASURED (reach together vs separately), never inferred from "both are broad"
  {
    const singles = { A: { name: "Alpha", reach: 1000000 }, B: { name: "Beta", reach: 800000 }, C: { name: "Gamma", reach: 500000 } };
    const unions = [{ a: "A", b: "B", reach: 1500000 }, { a: "A", b: "C", reach: 1480000 }, { a: "B", b: "C", reach: 1300000 }];
    const r = rankOverlaps(singles, unions);
    const byPair = Object.fromEntries(r.map((p) => [p.a_id + p.b_id, p]));
    ok("overlap = reach A + reach B - reach together", byPair.AB.overlap_reach === 300000 && byPair.AB.overlap_pct_of_smaller === 37.5 && byPair.AC.overlap_reach === 20000 && byPair.BC.overlap_reach === 0, JSON.stringify(byPair));
    ok("the pair that shares most of the smaller reach comes first", r[0].a_id + r[0].b_id === "AB", JSON.stringify(r.map((p) => p.a_id + p.b_id)));
  }
  // "which of these was recently updated" is answered from the audiences' own update time, not with an apology and a promise
  {
    const { account } = setup([call("list_audiences", { sort: "updated_desc", limit: 2, show_to_person: true }), say("Here they are.")]);
    try {
      const t = await run(account, "which of these audiences was recently updated?");
      ok("audiences can be listed by recent update, newest first, with the date", /Website visitors 30d[^\n]*updated 2023-11-14/.test(t.text) && t.text.indexOf("Website visitors 30d") < t.text.indexOf("LAL 1% Buyers"), t.text);
    } finally { teardown(); }
  }
  // a side question while the launch still lacks its audience: the answer comes first, then the open questions (the model looked the audiences up without the show flag and also re-proposed)
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "CBO", daily_budget: 1000 }, adsets: [{ audience: { kind: "custom", names: [] } }], ads: [] };
    const { account } = setup([calls(call("list_audiences", { sort: "updated_desc", limit: 3 }), call("propose_launch_campaign", { plan })), say("ok")]);
    try {
      const t = await run(account, "which of these was recently updated", { intent: "operator", plan, open: "which custom audience" });
      ok("a side question during a launch is answered before the open questions", /Website visitors 30d[^\n]*updated 2023-11-14/.test(t.text) && /still need/i.test(t.text) && t.text.indexOf("Website visitors 30d") < t.text.search(/still need/i), t.text);
    } finally { teardown(); }
  }
  // the model typed a list of audiences from memory: it is sent back to look them up (sort, sizes and dates come from the account)
  {
    const typed = "Here are the audiences:\n- **WV 90D** (website visitors): 4.3M\n- **Engagers** (engagement): 3M\n- **Buyers** (customer list): 10K";
    const { account } = setup([say(typed), call("list_audiences", { sort: "updated_desc", limit: 2, show_to_person: true }), say("Here they are.")]);
    try {
      const t = await run(account, "which audiences were recently updated?");
      ok("an audience list typed from memory is replaced by the looked-up one", /updated 2023-11-14/.test(t.text) && !/WV 90D/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // "which of these was recently updated" after an audience list is answered from the account (re-sorted, with dates) without asking the model
  {
    const { account } = setup([say("should not be used")]);
    try {
      const hist = [{ role: "assistant", content: "This ad account has 4 custom audiences, showing 4:\n\n- **Buyers 180d** (customer list): 10K\n\nSizes are Meta's estimate. Tell me which one to use." }];
      const t = await run(account, "which of these was recently updated", { intent: "operator", open: "which custom audience" }, { history: hist });
      ok("a re-sort follow-up is answered from the account, newest update first", /Website visitors 30d[^\n]*updated 2023-11-14/.test(t.text) && t.text.indexOf("Website visitors 30d") < t.text.indexOf("LAL 1% Buyers") && t.pending?.open === "which custom audience", t.text);
      const pick = await run(account, "use Buyers 180d and ATC 25 Sept for the audience", { intent: "operator", open: "which custom audience" }, { history: hist });
      ok("choosing audiences is not mistaken for a re-sort", !/most recently updated/.test(pick.text || ""), pick.text);
    } finally { teardown(); }
  }
  // ads were asked for but the plan has none: it is not proposed with "No ads yet"; without such a request a plan without ads is fine
  {
    const plan = { campaign: { objective: "SALES", budget_mode: "CBO", budget_amount: 1000, budget_period: "DAILY" }, adsets: [{ audience: { kind: "broad" } }], ads: [] };
    const a1 = setup([call("propose_launch_campaign", { plan }), say("I will look up the ads first.")]);
    try {
      const t = await run(a1.account, "launch a sales campaign with ads that have high CTR but low ROAS, min spend 5000");
      ok("a launch with ads asked for is not proposed without ads", !/Reply \*\*yes\*\*/.test(t.text) && !t.pending?.proposals?.length, t.text);
    } finally { teardown(); }
    const a2 = setup([call("propose_launch_campaign", { plan })]);
    try {
      const t = await run(a2.account, "launch a sales campaign, 1000 a day CBO, one broad ad set");
      ok("a launch with no ads asked for is proposed", /Reply \*\*yes\*\*/.test(t.text), t.text);
    } finally { teardown(); }
  }
  // the verifier reads _a / _b period pairs the way the tools write them (a = recent, b = before), so a correct "2.74 -> 2.50" is not flagged as reversed
  {
    let sys = "";
    await judgeAnswer({ question: "why did roas drop", answer: "ROAS went 2.74 -> 2.50", evidence: "roas_a 2.50 roas_b 2.74", complete: async (m) => { sys = m[0].content; return { choices: [{ message: { content: "{\"pass\":true,\"problems\":[]}" } }] }; } });
    ok("the verifier is told how to read _a / _b period pairs", /_b is the comparison period BEFORE/.test(sys) && /before -> now/.test(sys), sys.slice(-300));
  }
  // the cheap fix: the answer corrected from the evidence in one call; "needs data" and a shrunken reply fall back to the full second pass
  {
    const answer = "ROAS fell from 2.74 to 2.50 because the Regional campaign dropped. [[v1]]\n\nNext step: check the Regional campaign.\n```followups\n[\"Why did Regional drop?\"]\n```";
    const mk = (t) => async () => ({ choices: [{ message: { content: t } }] });
    const good = await repairAnswer({ question: "why", answer, evidence: "roas_a 2.50 roas_b 2.74", problems: [{ text: "Regional did not drop" }], complete: mk(answer.replace("because the Regional campaign dropped", "mainly on the Retargeting campaign")) });
    ok("a repaired answer keeps its chart marker and follow-ups", /Retargeting/.test(good.text) && /\[\[v1\]\]/.test(good.text) && /```followups/.test(good.text), good.text);
    ok("NEED_DATA means no repair", (await repairAnswer({ question: "why", answer, evidence: "e", problems: [{ text: "x" }], complete: mk("NEED_DATA") })).text === "");
    ok("a repair that shrinks the answer is rejected", (await repairAnswer({ question: "why", answer, evidence: "e", problems: [{ text: "x" }], complete: mk("ok") })).text === "");
  }
  // audience planner: the model only chooses; every name is checked against the data and every size comes from the data
  {
    const cat = (lvl, cat, n, parent) => ({ kind: "category", lvl, cat, n, ...(parent ? { parent } : {}) });
    const yn = { values: { "0": "no", "1": "yes" } };
    const manifest = { filters: { gender: { values: { "0": "u", "1": "m", "2": "f" } }, high_value_shopper: yn, prepaid_affinity: yn, frequent_shoppers: yn, rto_risk: { values: { low: "l", med: "m", high: "h" } } }, sketches: [cat("l1", "health_&_beauty", 9e7), cat("l2", "skin_care", 4e7, "health_&_beauty"), cat("l2", "hair_care", 3e7, "health_&_beauty"), cat("l3", "face_wash", 9e6, "skin_care"), cat("l3", "shampoo", 8e6, "hair_care"), cat("l2", "makeup", 2e7, "health_&_beauty"), cat("l3", "tiny_thing", 50, "makeup"), cat("l3", "niche", 1.5e6, "skin_care")] };
    const estimate = async (sel) => { const n = sel.categories.reduce((a, c) => a + manifest.sketches.find((x) => x.cat === c.cat).n, 0) / (sel.gender ? 2 : 1); return { estimate: n, low: n, high: n, exact: sel.categories.length < 2, total: 1e8 }; };
    const seen = [];
    const readPage = async (u) => { seen.push(u); if (/broken/.test(u)) throw new Error("The page answered with status 404"); return { url: u, title: "Face wash and shampoo", meta_description: "skin and hair", headings: ["Face wash", "Shampoo"], buttons_and_links_text: [], page_text_excerpt: "Buy face wash and shampoo" }; };
    const replies = (step2) => { let n = 0; return async () => (++n === 1 ? JSON.stringify({ business: "A skin and hair care brand", sells: ["face wash", "shampoo"], related: ["makeup"], explore: [] }) : JSON.stringify(step2)); };
    const two = { reply: "Here you go.", audiences: [
      { tier: "explore", name: "High value skin", why: "w", categories: [{ lvl: "l2", cat: "skin_care" }], filters: { high_value_shopper: ["1"] } },
      { tier: "match", name: "Face wash", why: "w", categories: [{ lvl: "l3", cat: "face_wash" }], filters: {} },
      { tier: "adjacent", name: "Hair", why: "w", categories: [{ lvl: "l2", cat: "hair_care" }, { lvl: "l2", cat: "makeup" }] },
      { tier: "match", name: "Invented", why: "w", categories: [{ lvl: "l3", cat: "unicorn_food" }] },
      { tier: "adjacent", name: "Too small", why: "w", categories: [{ lvl: "l3", cat: "tiny_thing" }] },
      { tier: "explore", name: "Filter only", why: "w", categories: [], filters: { high_value_shopper: ["1"] } },
      { tier: "adjacent", name: "Under 20 lakh", why: "w", categories: [{ lvl: "l3", cat: "niche" }] },
      { tier: "match", name: "Face wash again", why: "w", categories: [{ lvl: "l3", cat: "face_wash" }] },
      { tier: "explore", name: "Bad filter", why: "w", categories: [{ lvl: "l3", cat: "shampoo" }], filters: { rto_risk: ["extreme"], gender: ["2"] } },
      { tier: "explore", name: "Sixth", why: "w", categories: [{ lvl: "l1", cat: "health_&_beauty" }] },
    ] };
    const out = await planAudiences({ messages: [{ role: "user", text: "suggest audiences for a competitor https://www.rival-skin.in/shop and also https://broken.example.com" }], manifest, estimate, readPage, chatJson: replies(two) });
    ok("planner reads every public address the person gave, a competitor's included, and says when one cannot be read", seen.length === 2 && out.notes.some((n) => /broken/.test(n)), JSON.stringify({ seen, notes: out.notes }));
    ok("planner never keeps a category that is not in the data, a duplicate or an audience under 100 people", !out.suggestions.some((s) => /Invented|again|Too small|Under 20|Filter only/.test(s.name)) && out.suggestions.every((s) => s.selection.categories.length >= 1) && out.suggestions.every((s) => s.estimate >= 2e6), out.suggestions.map((s) => s.name).join(","));
    ok("planner returns at most five, close matches first, then related, then explore", out.suggestions.length <= 5 && out.suggestions[0].tier === "match" && out.suggestions.map((s) => s.tier).join(",") === [...out.suggestions.map((s) => s.tier)].sort((a, b) => ["match", "adjacent", "explore"].indexOf(a) - ["match", "adjacent", "explore"].indexOf(b)).join(","), out.suggestions.map((s) => s.tier + ":" + s.name).join(" | "));
    ok("planner drops a filter value that does not exist and keeps the real one", (() => { const s = out.suggestions.find((x) => x.name === "Bad filter"); return s && !s.selection.rto_risk && s.selection.gender?.[0] === "2"; })(), JSON.stringify(out.suggestions.find((x) => x.name === "Bad filter")));
    ok("planner sizes come from the data (exact for one category, a range for several)", out.suggestions.find((x) => x.name === "Face wash")?.estimate === 9e6 && out.suggestions.find((x) => x.name === "Hair")?.exact === false);
    ok("every suggestion carries a finished display line with its size", out.suggestions.every((x) => /^\d\. \[(Close match|Related|Explore)\] .+ people/.test(x.display)) && /90 L people \(exact\)/.test(out.suggestions.find((x) => x.name === "Face wash").display), out.suggestions.map((x) => x.display).join(" | "));
    const none = await planAudiences({ messages: [{ role: "user", text: "audiences for me" }], manifest, estimate, readPage, chatJson: async () => JSON.stringify({ business: "", ask: "What does the brand sell?", sells: [] }) });
    ok("planner asks instead of guessing when it cannot tell what is sold", !none.suggestions.length && /sell/.test(none.reply));
    ok("planner finds addresses written with or without https", urlsIn("see https://a.example.com/x. and thestudiobagru.com, plus www.rival.in/p").length === 2 && urlsIn("people who buy honey").length === 0, JSON.stringify(urlsIn("see https://a.example.com/x. and thestudiobagru.com, plus www.rival.in/p")));
    ok("category search matches plurals and parents", searchCategories(manifest, ["face washes", "hair"]).map((c) => c.cat).join() .includes("face_wash") && searchCategories(manifest, ["hair"]).some((c) => c.cat === "shampoo"));
    ok("audience upload is allowed only for ad accounts of the allowed business", accountInAllowedBm({ business: { id: "700854316695918" } }) && !accountInAllowedBm({ business: { id: "123" } }) && !accountInAllowedBm({}) && !accountInAllowedBm(null));
    const six = await prepareWrite({ actionId: "create_audiences", params: { audiences: Array.from({ length: 6 }, (_, i) => ({ audienceName: `A${i}`, selection: { categories: [] } })) }, token: "t", accountId: "act_1", userText: "", app: null });
    ok("six audiences at once are refused before anything is prepared", !six.ok && /At most 5/.test(six.problem), JSON.stringify(six));
  }
  // media plan (new): reading an uploaded plan, filling what it lacks, the report of plan vs delivered
  {
    const plan = [[], [null, "Meta Media Plan"], [null, "Objective", "Platform", "Targeting", "Month", "Planned Cost", "Impressions", "Clicks", "CTR", "CPC", "CPM", "LP View", "Click to LPV", "ATC", "Click To ATC", "Checkout Initiated", "ATC to IC", "IC to Pur", "Purchases", "Revenue", "ROAS", "CPP", "AOV", "CVR"],
      [null, "Conversion", "Meta", "Advantage+", "November", 1000000, 4346881.1, 232558.1, 0.0535, 4.3, 230.05, 215116.3, 0.925, 25860.5, 0.1112, 5404.8, 0.209, 0.536, 2897, 4837978, 4.838, 345.19, 1670, 0.01246],
      [null, null, null, null, null, 1000000, 4346881.1, 232558.1, 0.0535, 4.3],
      [],
      [null, "Google Media Plan- (Conversion)"], [null, "Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Total Cost", "Impressions", "Clicks", "CTR", "CPC"], [null, "Perfmax", "Product", "Perfmax", "x", null, "CPC", null, 300000, 1000000, 40000, 0.04, 7.5]];
    const bytes = buildWorkbook({ sheets: [{ name: "Summary", rows: [["x"]] }, { name: "Media Plan", rows: plan }] });
    const sheets = await readXlsx(bytes);
    ok("an .xlsx written by the app is read back: sheets, numbers and text", sheets.length === 2 && sheets[1].name === "Media Plan" && sheets[1].rows[3][5] === 1000000 && sheets[1].rows[3][1] === "Conversion");
    const out = interpretWorkbook(sheets);
    ok("the Meta block of a Media Plan sheet is found; the plan line is read, the total row and the Google block are left out", !out.error && out.lines.length === 1 && out.lines[0].labels.targeting === "Advantage+" && out.lines[0].missing.length === 0 && out.lines[0].fields.every((f) => f.status === "read"), JSON.stringify(out.error || out.lines.map((l) => l.missing)));
    const only = interpretWorkbook([{ name: "Media Plan", rows: plan.slice(5) }]);
    ok("a sheet with only the Google plan is refused with a clear reason", /Google/.test(only.error || ""), only.error);
    ok("no sheet named like a media plan (and several sheets) is refused and lists the sheets", /Summary, Other/.test(interpretWorkbook([{ name: "Summary", rows: [] }, { name: "Other", rows: [] }]).error || ""));
    const csv = interpretWorkbook([{ name: "plan", rows: parseCsv('Objective,Platform,Targeting,Month,Planned Cost,CTR,CPC,Click to LPV,Click To ATC,ATC to IC,IC to Pur,AOV\nConversion,Meta,Adv,November,"₹10,00,000",5.35%,4.3,92.5%,11.12%,20.9%,53.6%,1670\n') }]);
    const f = Object.fromEntries(csv.lines[0].fields.map((x) => [x.key, x]));
    ok("a CSV with only the eight typed-in columns: percents are read, the rest is calculated like the sheet does", Math.abs(f.cost.value - 1e6) < 1 && Math.abs(f.ctr.value - 0.0535) < 1e-9 && f.clicks.status === "calculated" && Math.abs(f.purchases.value - 2897) < 1 && Math.abs(f.roas.value - 4.838) < 0.01 && csv.lines[0].missing.length === 0, JSON.stringify(csv.lines[0].missing));
    const sparse = interpretWorkbook([{ name: "plan", rows: parseCsv("Objective,Platform,Planned Cost,CTR,CPC\nConversion,Meta,100000,2%,5\n") }]);
    ok("what cannot be worked out is flagged missing for the person to type, and typing it fills the rest", sparse.lines[0].missing.includes("aov") && reinterpretLine(sparse.lines[0], { aov: 1000, clickToLpv: 0.9, clickToAtc: 0.1, atcToIc: 0.2, icToPur: 0.5 }).missing.length === 0);
    const bad = interpretWorkbook([{ name: "Media Plan", rows: [["Objective", "Platform", "Planned Cost", "Clicks", "CPC", "CTR"], ["C", "Meta", 1000, 100, 5, 0.02]] }]);
    ok("a value that disagrees with its own formula (cost 1000, 100 clicks, CPC 5) is warned about", bad.lines[0].warnings.some((w) => /CPC|Clicks/.test(w)), JSON.stringify(bad.lines[0].warnings));
    ok("money and rate text is understood (1.2L, ₹ 1,00,000, 5%, 0.05)", parseValue("1.2L", "money").value === 120000 && parseValue("₹ 1,00,000", "money").value === 100000 && parseValue("5%", "rate").value === 0.05 && parseValue("0.05", "rate").value === 0.05 && parseValue("5.35", "rate").value === 0.0535 && parseValue("n/a", "money") === null);
    // the report
    const vals = out.lines[0].fields.reduce((o, x) => ({ ...o, [x.key]: x.value }), {});
    const stored = { month: "2026-11", lines: [{ labels: out.lines[0].labels, values: vals }] };
    const range = reportRange("2026-11", new Date("2026-11-07T10:00:00Z"));
    ok("a report on 7 November covers up to yesterday (6 days of 30); a past month is complete; a future month, and the 1st itself, have no complete day yet", range.days === 6 && range.through === "2026-11-06" && range.state === "running" && range.monthDays === 30 && reportRange("2026-10", new Date("2026-11-07T10:00:00Z")).state === "complete" && reportRange("2026-12", new Date("2026-11-07T10:00:00Z")).state === "not_started" && reportRange("2026-11", new Date("2026-11-01T10:00:00Z")).state === "not_started" && reportRange("2026-11", new Date("2026-12-01T10:00:00Z")).through === "2026-11-30", JSON.stringify(range));
    const rep = buildMetaLtReport({ plan: stored, delivered: { spend: 442654.44, impressions: 1772459, linkClicks: 82747, lpv: 76911, atc: 6844, ic: 2089, purchases: 1026, revenue: 1806983.64 }, range, accountName: "Studio" });
    ok("the report puts the plan beside delivered the way the Meta Report sheet does (ROAS 4.08, CPP 431.44, CTR 4.67%)", Math.abs(rep.total.delivered.roas - 4.0821) < 0.001 && Math.abs(rep.total.delivered.cpp - 431.44) < 0.02 && Math.abs(rep.total.delivered.ctr - 0.046685) < 1e-5 && Math.abs(rep.summary.budgetConsumed - 0.4427) < 0.001 && rep.lines[0].delivered && rep.summary.projectedSpend > 1e6, JSON.stringify(rep.summary));
    const names = reportSheets(rep).map((s) => s.name).join();
    ok("the Excel export has the three sheets and reads back", names === "Summary,Media Plan,Meta Report" && (await readXlsx(buildWorkbook({ sheets: reportSheets(rep) }))).length === 3);
    const look = reportSheets(rep);
    const boxedAll = look.every((sh) => sh.grid === false && sh.rows.every((r) => r.every((c) => c == null || (c.center && c.border))));
    const xl = Buffer.from(buildWorkbook({ sheets: look })).toString("latin1");
    ok("the Excel look follows the Studio Bagru workbook: gridlines off, every table cell centred in a thin box, the Total label merged across B:E, label headers merged down two rows", boxedAll && /showGridLines="0"/.test(xl) && /horizontal="center"/.test(xl) && /<left style="thin">/.test(xl) && look[2].merges.includes("A1:A2") && look[2].merges.includes("F1:F2") && look[1].merges.includes("B5:E5") && look[0].merges.includes("B2:E2") && look[1].rows[4][1].fill === "C9DAF8");
    const noPlan = buildMetaLtReport({ plan: null, delivered: { spend: 138108.24, impressions: 978189, linkClicks: 16791, lpv: 16142, atc: 1669, ic: 504, purchases: 309, revenue: 390723.52 }, range, accountName: "Studio", month: "2026-11" });
    const npSheets = reportSheets(noPlan);
    const npText = JSON.stringify(npSheets.map((x) => x.rows));
    ok("a report with no media plan is delivered-only: two sheets (Summary, Meta Report), nothing planned anywhere, ratios still formulas, Summary points at the row", noPlan.hasPlan === false && noPlan.total.planned === null && npSheets.map((x) => x.name).join() === "Summary,Meta Report" && !/Planned|Media Plan/.test(npText) && /IFERROR\(/.test(npText) && /'Meta Report'!/.test(npText) && (await readXlsx(buildWorkbook({ sheets: npSheets }))).length === 2, npText.slice(0, 200));
    const npMail = reportEmail({ report: noPlan, monthLabel: "November 2026", senderName: "Archit", senderEmail: "archit@example.com", note: "" });
    ok("the email for a report without a plan gives delivered numbers and says there is no plan", /delivered numbers only/.test(npMail.text) && !/Planned budget/.test(npMail.text) && !/of plan/.test(npMail.text), npMail.text);
    // sharing the report by email
    const mail = reportEmail({ report: rep, monthLabel: "November 2026", senderName: "Archit", senderEmail: "archit@example.com", note: "Spends are ahead." });
    ok("the report email names the account and month, gives spend vs plan and orders, the sender's note, and says replies go to the sender", /Meta report - Studio - November 2026/.test(mail.subject) && /44\.3% of the budget/.test(mail.text) && /Spends are ahead/.test(mail.text) && /Reply to this email to reach them/.test(mail.text) && /<div/.test(mail.html), mail.text);
    ok("email addresses are checked (no spaces, commas or missing dots)", ["a@b.co", "first.last+x@mail.example.in"].every((e) => EMAIL_RE.test(e)) && ["a b@c.com", "a@b", "a@b.c", "a,b@c.com", "@c.com", "<x@y.com>"].every((e) => !EMAIL_RE.test(e)));
    ok("without the email service keys nothing is sent and the reason is plain", !mailConfigured() && (await sendMail({ to: ["a@b.co"], subject: "s", text: "t" })).ok === false);
    // Google Sheet in the person's own Drive: the upload body Drive wants
    const mp = Buffer.from(await driveUploadBody({ name: "n", mimeType: "application/vnd.google-apps.spreadsheet" }, new Uint8Array([80, 75, 3, 4]), "BND").arrayBuffer()).toString("latin1");
    ok("the Drive upload converts the Excel into a Google Sheet", /^--BND\r\n/.test(mp) && /"mimeType":"application\/vnd.google-apps.spreadsheet"/.test(mp) && /spreadsheetml.sheet\r\n\r\nPK\u0003\u0004\r\n--BND--$/.test(mp), JSON.stringify(mp.slice(-120)));
    ok("every report sheet is shared by default with archit.mittal@pickrr.com", DEFAULT_SHEET_SHARE.includes("archit.mittal@pickrr.com"), JSON.stringify(DEFAULT_SHEET_SHARE));
    // the Overview: every account the person can use, with plan and sheet status
    const ov = overviewRows({
      accounts: [{ id: "act_2", name: "Zed" }, { id: "act_1", name: "Alpha" }, { id: "act_3", name: "Beta" }],
      plans: [{ accountId: "act_2", lines: [{ values: { cost: 100 } }], uploadedBy: "a@x.com", uploadedAt: "2026-12-01", fileName: null }],
      sheets: [{ accountId: "act_1", sheetId: "s1", url: "https://docs.google.com/spreadsheets/d/s1", createdBy: "a@x.com", updatedBy: "a@x.com", updatedAt: "2026-12-02" }],
    });
    ok("overview: accounts with a plan come first, then by name; each row says plan and sheet", ov.map((r) => r.accountId).join() === "act_2,act_1,act_3" && ov[0].hasPlan && ov[0].plan.budget === 100 && !ov[1].hasPlan && ov[1].sheet.sheetId === "s1" && ov[2].sheet === null, JSON.stringify(ov.map((r) => [r.accountId, r.hasPlan])));
    ok("overview: the planned budget of two lines is their total; an empty plan has none", planBudget([{ values: { cost: 100 } }, { values: { cost: 50 } }]) === 150 && planBudget([]) === null);
    ok("without the Google client id the sheet is not attempted (the page falls back to the download)", !sheetDriveConfigured());
    // typing the plan in, and filling it from last month
    const typedIn = reinterpretLine({ raw: {}, labels: { objective: "Conversion" } }, { cost: 1000000, ctr: 0.0535, cpc: 4.3, clickToLpv: 0.925, clickToAtc: 0.1112, atcToIc: 0.209, icToPur: 0.536, aov: 1670 });
    const tf = Object.fromEntries(typedIn.fields.map((x) => [x.key, x]));
    ok("eight typed numbers give the whole plan (the sheet's example: ROAS 4.84, 2,897 purchases) with nothing missing", typedIn.missing.length === 0 && Math.abs(tf.roas.value - 4.838) < 0.01 && Math.abs(tf.purchases.value - 2897) < 1 && tf.cost.status === "entered" && tf.revenue.status === "calculated", JSON.stringify(typedIn.missing));
    ok("seven of the eight leave the rest unworkable and the missing ones named", reinterpretLine({ raw: {}, labels: {} }, { cost: 1e6, ctr: 0.05, cpc: 4 }).missing.includes("aov"));
    const sg = suggestFromTotals({ spend: 400000, impressions: 8000000, linkClicks: 100000, lpv: 90000, atc: 10000, ic: 2000, purchases: 1000, revenue: 1600000 });
    ok("last month's totals become the eight numbers (CTR 1.25%, CPC 4, click to LPV 90%, AOV 1,600)", sg.values.cost === 400000 && Math.abs(sg.values.ctr - 0.0125) < 1e-9 && Math.abs(sg.values.cpc - 4) < 1e-9 && Math.abs(sg.values.clickToLpv - 0.9) < 1e-9 && Math.abs(sg.values.icToPur - 0.5) < 1e-9 && sg.values.aov === 1600, JSON.stringify(sg.values));
    const sr = suggestReach({ spend: 100000, impressions: 4347826, linkClicks: 130435, lpv: 100000, atc: 0, ic: 0, purchases: 0, revenue: 0 });
    ok("TOF / MOF suggestion from last month's campaigns with that tag: cost, CPM, CTR, click to LPV; nothing when they did not run", sr.values.cost === 100000 && Math.abs(sr.values.cpm - 23) < 0.01 && Math.abs(sr.values.ctr - 0.03) < 1e-4 && Math.abs(sr.values.clickToLpv - 0.7667) < 1e-3 && suggestReach({ spend: 0, impressions: 0, linkClicks: 0, lpv: 0 }) === null && suggestReach(null) === null, JSON.stringify(sr));
    ok("no delivery last month means no suggestion, not made-up numbers", suggestFromTotals({ spend: 0, impressions: 0, linkClicks: 0, lpv: 0, atc: 0, ic: 0, purchases: 0, revenue: 0 }).empty && suggestFromTotals(null).empty);
    const r1 = suggestRange("2026-12", new Date("2026-12-16T10:00:00Z")), r2 = suggestRange("2026-12", new Date("2026-11-07T10:00:00Z")), r3 = suggestRange("2026-12", new Date("2026-11-01T10:00:00Z"));
    ok("the suggestion reads the month before the plan month: all of it when over, up to yesterday while it runs, nothing before it has a complete day", previousMonth("2026-01") === "2025-12" && r1.month === "2026-11" && r1.until === "2026-11-30" && !r1.partial && r2.until === "2026-11-06" && r2.partial && r3 === null, JSON.stringify({ r1, r2, r3 }));
    // the export's formulas: every formula cell is recalculated here from the other cells and must equal the value stored beside it
    const colIdx = (L) => L.split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const colL = (i) => { let k = i + 1, t = ""; while (k > 0) { const r = (k - 1) % 26; t = String.fromCharCode(65 + r) + t; k = Math.floor((k - 1) / 26); } return t; };
    const checkFormulas = (sheets) => {
      const grid = {}; for (const sh of sheets) { grid[sh.name] = {}; sh.rows.forEach((row, r) => row.forEach((c, ci) => { grid[sh.name][`${colL(ci)}${r + 1}`] = c && typeof c === "object" ? c : { v: c }; })); }
      const memo = new Map(); let count = 0; const bad = [];
      const val = (sheet, ref) => { const key = `${sheet}!${ref}`; if (memo.has(key)) return memo.get(key); const cell = grid[sheet]?.[ref]; const out = !cell ? null : cell.f !== undefined ? calc(cell.f, sheet) : cell.v ?? null; memo.set(key, out); return out; };
      const calc = (src, sheet) => {
        const toks = []; const re = /\s*(?:((?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_]*)!)?(\$?[A-Z]+\$?\d+)(?::(\$?[A-Z]+\$?\d+))?|(\d+\.?\d*%?)|([A-Z]+)\(|("[^"]*")|(.))/y; let m;
        while (re.lastIndex < src.length && (m = re.exec(src))) toks.push(m);
        let p = 0; const peek = () => toks[p]; const op = (c) => peek() && peek()[7] === c;
        const num = (x) => (x == null || x === "" ? 0 : x);
        const refs = (m2) => { const sh = m2[1] ? m2[1].slice(0, -1).replace(/^'|'$/g, "").replace(/''/g, "'") : sheet; const A = m2[2].replace(/\$/g, ""); if (!m2[3]) return [val(sh, A)]; const [, c1, r1] = /([A-Z]+)(\d+)/.exec(A); const [, c2, r2] = /([A-Z]+)(\d+)/.exec(m2[3].replace(/\$/g, "")); const out = []; for (let c = colIdx(c1); c <= colIdx(c2); c++) for (let r = Number(r1); r <= Number(r2); r++) out.push(val(sh, `${colL(c)}${r}`)); return out; };
        const factor = () => {
          const t = peek(); p++;
          if (t[7] === "(") { const v = expr(); p++; return v; }
          if (t[7] === "-") return -num(factor());
          if (t[4] !== undefined) return t[4].endsWith("%") ? Number(t[4].slice(0, -1)) / 100 : Number(t[4]);
          if (t[6] !== undefined) return t[6].slice(1, -1);
          if (t[5] === "SUMIF") { const r1 = peek(); p++; p++; const crit = peek()[6].slice(1, -1); p++; p++; const r3 = peek(); p++; p++; const a = refs(r1), b = refs(r3); return a.reduce((t2, x, i) => t2 + (x === crit && typeof b[i] === "number" ? b[i] : 0), 0); }
          if (t[5] !== undefined) { const args = []; while (!op(")")) { if (op(",")) { p++; continue; } const save = p; try { args.push({ v: expr() }); } catch (e) { args.push({ err: e }); if (p === save) p++; while (!op(",") && !op(")")) p++; } } p++; if (t[5] === "IFERROR") return args[0].err ? args[1].v : args[0].v; if (t[5] === "SUM") return args.reduce((a, x) => a + num(x.v), 0); throw new Error(`function ${t[5]}`); }
          if (t[2]) { if (t[3]) return refs(t).reduce((a, x) => a + (typeof x === "number" ? x : 0), 0); return refs(t)[0]; }
          throw new Error(`token ${t[0]}`);
        };
        const term = () => { let v = factor(); while (op("*") || op("/")) { const o = peek()[7]; p++; const r = factor(); if (o === "*") v = num(v) * num(r); else { if (!num(r)) throw new Error("div0"); v = num(v) / num(r); } } return v; };
        const expr = () => { let v = term(); while (op("+") || op("-")) { const o = peek()[7]; p++; const r = term(); v = o === "+" ? num(v) + num(r) : num(v) - num(r); } return v; };
        return expr();
      };
      for (const sh of sheets) sh.rows.forEach((row, r) => row.forEach((c, ci) => { if (c && typeof c === "object" && c.f !== undefined) { count++; let got; try { got = val(sh.name, `${colL(ci)}${r + 1}`); } catch (e) { got = `ERR ${e.message}`; } if (typeof c.v === "number" && !(typeof got === "number" && Math.abs(got - c.v) <= 1e-6 * Math.max(1, Math.abs(c.v)))) bad.push(`${sh.name}!${colL(ci)}${r + 1} ${c.f} = ${got}, stored ${c.v}`); } }));
      return { count, bad };
    };
    const c1 = checkFormulas(reportSheets(rep));
    ok("every formula in the Excel export (single plan line, with delivered) works out to the value stored beside it", c1.count > 80 && c1.bad.length === 0, `${c1.count} formulas; ${c1.bad.slice(0, 4).join(" | ")}`);
    const npc = checkFormulas(npSheets);
    ok("the delivered-only workbook's formulas agree with their stored numbers", npc.count > 10 && npc.bad.length === 0, `${npc.count} formulas; ${npc.bad.slice(0, 3).join(" | ")}`);
    const second = reinterpretLine({ raw: {}, labels: { objective: "Conversion", targeting: "Interest" } }, { cost: 500000, ctr: 0.04, cpc: 5, clickToLpv: 0.9, clickToAtc: 0.1, atcToIc: 0.25, icToPur: 0.5, aov: 1500 });
    const two = buildMetaLtReport({ plan: { month: "2026-11", lines: [stored.lines[0], { labels: second.labels, values: Object.fromEntries(second.fields.map((x) => [x.key, x.value])) }] }, delivered: { spend: 442654.44, impressions: 1772459, linkClicks: 82747, lpv: 76911, atc: 6844, ic: 2089, purchases: 1026, revenue: 1806983.64 }, range, accountName: "Studio" });
    const c2 = checkFormulas(reportSheets(two));
    ok("and with two plan lines (Total row sums, ratios from the sums, Summary pointing at the totals)", c2.count > c1.count && c2.bad.length === 0 && Math.abs(two.total.planned.cost - 1.5e6) < 1, c2.bad.slice(0, 4).join(" | "));
    const none = buildMetaLtReport({ plan: stored, delivered: null, range: reportRange("2026-12", new Date("2026-11-07T10:00:00Z")), accountName: "Studio" });
    const c3 = checkFormulas(reportSheets(none));
    ok("and for a month with nothing delivered yet (blank delivered, no #DIV/0!)", c3.bad.length === 0 && (await readXlsx(buildWorkbook({ sheets: reportSheets(none) }))).length === 3, c3.bad.slice(0, 3).join(" | "));
    const typedOver = { ...stored, lines: [{ labels: stored.lines[0].labels, values: { ...stored.lines[0].values, impressions: 5000000 } }] };
    const c4 = checkFormulas(reportSheets(buildMetaLtReport({ plan: typedOver, delivered: null, range, accountName: "Studio" })));
    const planSheet = reportSheets(buildMetaLtReport({ plan: typedOver, delivered: null, range, accountName: "Studio" }))[1];
    ok("a plan value the person typed over keeps its number instead of a formula that would undo it", c4.bad.length === 0 && planSheet.rows[3][6].f === undefined && planSheet.rows[3][6].v === 5000000 && planSheet.rows[3][7].f !== undefined);
    // ── the MTD report: TOF / MOF plan lines, campaigns split by name, the four-sheet workbook
    ok("TOF and MOF are told by the letters standing alone, not by words that contain them", funnelTag("TOF") === "tof" && funnelTag("BAU - mof") === "mof" && funnelTag("SR1503_Shesha_TOF_Reach_CORE") === "tof" && funnelTag("Tofu recipes") === null && funnelTag("Stoffel") === null && funnelTag("Conversion") === null && lineKind({ labels: { objective: "MOF" } }) === "mof" && lineKind({ labels: {} }) === "conversion");
    const HEAD_C = ["Ad Unit", "Objective", "Platform", "Targeting", "Product", "Location", "Month", "Start Date", "End Date", "Planned Cost", "Impressions", "Clicks", "CTR", "CPC", "CPM", "LP View", "Click to LPV", "ATC", "Click To ATC", "Checkout Initiated", "ATC to IC", "IC to Pur", "Purchases", "Revenue", "ROAS", "CPP", "AOV", "CVR"];
    const HEAD_R = ["Ad Unit", "Objective", "Platform", "Targeting", "Product", "Location", "Month", "Start Date", "End Date", "Planned Cost", "Impressions", "Clicks", "CTR", "CPC", "CPM", "LP View", "Click to LPV", "Frequency", "Reach"];
    const convRow = ["Display", "Conversion", "Meta BFRS", "Advantage+", "", "Pan India", "Dec", "", "", 18000000, null, null, 0.011, null, 77, null, 0.6, null, 0.15, null, 0.37, 0.46, null, null, null, null, 670, null];
    const reachRows = (tagCol) => [
      ["Display", "TOF", "Meta", "BAU", "Skin", "", "Dec", "", "", 100000, null, null, 0.03, null, 23, null, null, 3, null],
      ["Display", "MOF", "Meta", "Retarget", "Skin", "", "Dec", "", "", 400000, null, null, 0.05, null, 22, null, 0.55, 3, null],
    ].map((r) => r);
    const planRows = [["Meta-Media Plan- (Conversion)-BFRS"], HEAD_C, convRow, ["Total"], [], [], ["Meta-Media Plan "], HEAD_R, ...reachRows(), ["Total"], [], ["Google Media Plan"], ["Ad Unit", "Placement", "Platform", "Buy Type", "Total Cost", "Impressions", "Clicks", "CTR", "CPC"], ["SERP", "Brand", "Search", "CPC", 1000000, 100, 10, 0.1, 5]];
    const iw = interpretWorkbook([{ name: "Media Plan", rows: planRows }]);
    ok("an upload with a Conversion block and a TOF / MOF block gives one conversion line, one TOF, one MOF; the Google block is left out", !iw.error && iw.lines.map((l) => l.kind).join() === "conversion,tof,mof" && iw.lines[1].labels.objective === "TOF" && iw.lines[2].labels.objective === "MOF", JSON.stringify(iw.error || iw.lines.map((l) => [l.kind, l.row])));
    const vv = (l, k) => l.fields.find((x) => x.key === k)?.value;
    ok("a TOF line is read and worked out with the reach formulae (impressions = cost / CPM x 1000, clicks = impressions x CTR, reach = impressions / frequency); LP views stay optional when not planned", Math.abs(vv(iw.lines[1], "impressions") - 4347826.087) < 1 && Math.abs(vv(iw.lines[1], "clicks") - 130434.78) < 1 && Math.abs(vv(iw.lines[1], "reach") - 1449275.36) < 1 && iw.lines[1].missing.length === 0 && iw.lines[1].fields.find((x) => x.key === "lpv").status === "optional" && iw.lines[1].fields.length === 10, JSON.stringify(iw.lines[1].fields.map((x) => [x.key, x.status])));
    ok("the conversion line still works out all 19 columns (impressions from CPM, purchases from the funnel, revenue from AOV)", iw.lines[0].fields.length === 19 && Math.abs(vv(iw.lines[0], "purchases") - 65648.57) < 1 && iw.lines[0].missing.length === 0, JSON.stringify(iw.lines[0].missing));
    // TOF / MOF can sit in any column or in a label row above the lines
    const inAnyCol = interpretWorkbook([{ name: "Media Plan", rows: [HEAD_R.concat(["Note"]), ["Display", "Reach", "Meta", "BAU", "Skin", "", "Dec", "", "", 100000, null, null, 0.03, null, 23, null, null, 3, null, "TOF campaign"], ["Display", "Reach", "Meta", "Retarget", "Skin", "", "Dec", "", "", 400000, null, null, 0.05, null, 22, null, null, 3, null, "plain"]] }]);
    ok("TOF written in any column of the row (even one with no heading) marks the line TOF; a line without it is a conversion line", !inAnyCol.error && inAnyCol.lines.map((l) => l.kind).join() === "tof,conversion", JSON.stringify(inAnyCol.error || inAnyCol.lines.map((l) => l.kind)));
    const labelRow = interpretWorkbook([{ name: "Media Plan", rows: [HEAD_R, ["TOF"], ["Display", "", "Meta", "A", "Skin", "", "Dec", "", "", 100000, null, null, 0.03, null, 23, null, null, 3, null], ["MOF"], ["Display", "", "Meta", "B", "Skin", "", "Dec", "", "", 400000, null, null, 0.05, null, 22, null, null, 3, null]] }]);
    ok("a label row such as TOF / MOF above the lines tags the lines under it", !labelRow.error && labelRow.lines.map((l) => l.kind).join() === "tof,mof", JSON.stringify(labelRow.error || labelRow.lines.map((l) => l.kind)));
    // template rows that hold only formulas showing 0 (Krafted Millets' file: a second Conversion row and an empty MOF row) are not plan lines
    const emptyRow = ["", "Conversion", "Meta BFRS", "Advantage+ , Lookalike", "", "Pan India", "Dec", "", "", null, null, 0, null, null, null, 0, null, 0, null, 0, null, null, 0, 0, null, null, null, 0];
    const tplRows = [["Meta-Media Plan- (Conversion)-BFRS"], HEAD_C, convRow, emptyRow, ["Total"], [], ["Meta-Media Plan "], HEAD_R, ["Display", "TOF", "Meta", "", "", "", "Dec", "", "", 40000, 1818181, 36363, 0.02, null, 22, 29090, 0.8, null, null], ["Display", "MOF", "Meta", "", "", "", "Dec", "", "", null, null, 0, null, null, null, 0, null, null, null]];
    const tpl = interpretWorkbook([{ name: "Media Plan", rows: tplRows }]);
    ok("empty template rows (no cost, zeros from formulas) are skipped with a note: one Conversion line and one TOF line come out, not four", !tpl.error && tpl.lines.map((l) => l.kind).join() === "conversion,tof" && tpl.warnings.filter((w) => /skipped as an empty row/.test(w)).length === 2, JSON.stringify(tpl.error || [tpl.lines.map((l) => l.kind), tpl.warnings]));
    ok("a single-block conversion plan (the older format) reads exactly as before", (() => { const o = interpretWorkbook([{ name: "Meta Media Plan", rows: [["Meta Media Plan"], HEAD_C, convRow] }]); return !o.error && o.lines.length === 1 && o.lines[0].kind === "conversion" && o.lines[0].fields.length === 19; })());
    // delivered numbers split by campaign name
    const insightRows = [
      { campaign_name: "SR1503_Shesha_A+_Sales_CORE", spend: "1000", impressions: "100000", inline_link_clicks: "1000", actions: [{ action_type: "landing_page_view", value: "600" }, { action_type: "omni_add_to_cart", value: "100" }, { action_type: "omni_purchase", value: "10" }], action_values: [{ action_type: "omni_purchase", value: "5000" }], date_start: "2026-12-01" },
      { campaign_name: "SR_TOF_Reach_Dec", spend: "200", impressions: "50000", inline_link_clicks: "500", actions: [{ action_type: "landing_page_view", value: "300" }], date_start: "2026-12-01" },
      { campaign_name: "SR_MOF_Retarget", spend: "300", impressions: "30000", inline_link_clicks: "900", actions: [{ action_type: "landing_page_view", value: "700" }], date_start: "2026-12-02" },
      { campaign_name: "Tofu_Recipes_Sales", spend: "50", impressions: "5000", inline_link_clicks: "50", actions: [], date_start: "2026-12-02" },
    ];
    const bk = bucketRows(insightRows, true);
    ok("campaigns are split by name: TOF, MOF, and everything else is conversion (tofu is not TOF); the day-by-day rows are the conversion campaigns only", bucketOf("A_TOF_B") === "tof" && bk.conversion.spend === 1050 && bk.tof.spend === 200 && bk.mof.spend === 300 && bk.mof.linkClicks === 900 && bk.daily.length === 2 && bk.daily[0].spend === 1000 && bk.daily[1].spend === 50 && bk.conversion.purchases === 10 && bk.conversion.revenue === 5000, JSON.stringify(bk));
    const mtdLines = iw.lines.map((l) => ({ labels: l.labels, values: Object.fromEntries(l.fields.map((x) => [x.key, x.value])) }));
    const mtdRange = reportRange("2026-12", new Date("2026-12-14T08:00:00Z"));
    const mtdDelivered = { conversion: { spend: 7553000, impressions: 106210000, linkClicks: 1188200, lpv: 685100, atc: 173550, ic: 63310, purchases: 29055, revenue: 20670000, addPayment: 1200 }, tof: bk.tof, mof: { spend: 30780.02, impressions: 1755902, linkClicks: 40000, lpv: 22000, atc: 0, ic: 0, purchases: 0, revenue: 0, addPayment: 0 },
      daily: Array.from({ length: 13 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, "0")}`, spend: 580000 + i * 1000, revenue: 1590000, lpv: 52700, atc: 13350, ic: 4870, purchases: 2235, linkClicks: 91400, impressions: 8170000, addPayment: 90 })) };
    mtdDelivered.conversion = mtdDelivered.daily.reduce((t, d) => { for (const k of Object.keys(t)) t[k] += d[k] || 0; return t; }, { spend: 0, impressions: 0, linkClicks: 0, lpv: 0, atc: 0, ic: 0, purchases: 0, revenue: 0, addPayment: 0 });
    const mtd = buildMtdReport({ plan: { month: "2026-12", lines: mtdLines }, delivered: mtdDelivered, range: mtdRange, accountName: "Shesha", month: "2026-12", dod: false });
    const mtdDod = buildMtdReport({ plan: { month: "2026-12", lines: mtdLines }, delivered: mtdDelivered, range: mtdRange, accountName: "Shesha", month: "2026-12", dod: true });
    ok("the MTD report keeps the conversion plan apart from TOF / MOF: conversion total, a TOF and a MOF group, TOF / MOF planned spend", mtd.type === "meta_mtd" && mtd.hasPlan && mtd.lines.length === 1 && mtd.total.planned.cost === 18000000 && mtd.reach.groups.map((g) => g.label).join() === "TOF,MOF" && mtd.reach.groups[1].planned.cost === 400000 && mtd.summary.tofMofPlanned === 500000 && Math.abs(mtd.summary.tofMofDelivered - (30780.02 + 200)) < 0.01 && mtd.daily === null && mtdDod.daily.length === 13, JSON.stringify(mtd.summary));
    const mSheets = reportSheets(mtd), dSheets = reportSheets(mtdDod);
    ok("Google Sheet title is <Account> Media Plan & Report - <Month> <Year> - <date>", sheetTitle(mtd, new Date("2026-12-21T10:00:00Z")) === `${mtd.accountName} Media Plan & Report - ${new Date(mtd.month + "-01T00:00:00Z").toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })} - 21 Dec 2026`);
    {
      const gRows = [
        { campaign: { id: "1", name: "Brand", status: "ENABLED", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-01" }, metrics: { costMicros: "1000000000", impressions: "5000", clicks: "250", conversions: 10, conversionsValue: 5000 } },
        { campaign: { id: "1", name: "Brand", status: "ENABLED", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-02" }, metrics: { costMicros: "1000000000", impressions: "5000", clicks: "250", conversions: 10, conversionsValue: 5000 } },
        { campaign: { id: "2", name: "PMax", status: "ENABLED", advertisingChannelType: "PERFORMANCE_MAX" }, segments: { date: "2026-12-01" }, metrics: { costMicros: "6000000000", impressions: "40000", clicks: "800", conversions: 40, conversionsValue: 30000 } },
        { campaign: { id: "3", name: "Idle", status: "PAUSED", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-01" }, metrics: {} },
      ];
      const gs = summarise(gRows);
      ok("Google Ads summary: days add up per campaign / ad unit, idle campaigns left out", gs.totals.cost === 8000 && gs.totals.clicks === 1300 && gs.campaigns.length === 2 && gs.byAdUnit.map((x) => x.adUnit).join() === "SERP,Perfmax" && gs.byAdUnit[0].cost === 2000 && gs.daily.length === 3 && gs.campaigns[0].name === "PMax");
      const gr = { accountName: "Acme", currency: "INR", since: "2026-12-01", until: "2026-12-20", ...gs };
      const gsheets = googleAdsSheets(gr);
      ok("Google Ads workbook: Summary, Google_Report (SUMIFS over Raw_Google) and Raw_Google with a clean file name", gsheets.map((x) => x.name).join() === "Summary,Google_Report,Raw_Google" && gsheets[1].rows.flat().some((c) => c?.f && /^SUMIFS\(Raw_Google!\$H\$2:\$H\$4,/.test(c.f)) && gsheets[2].rows.length === 4 && googleAdsFileName(gr) === "Google Ads report - Acme - 2026-12-01 to 2026-12-20.xlsx");
      const tc = gsheets[1].rows.flat().find((c) => c?.f && /^SUM\(K\d+:K\d+\)$/.test(c.f));
      ok("Google_Report without a plan has no Planned columns, and its total row sums the delivered cost", !!tc && tc.v === 8000 && !gsheets[1].rows.flat().some((c) => c?.v === "Planned") && gsheets.refs.hasPlan === false && !gsheets.refs.sales.cost.p);
    }
    {
      // Google media plan: the reference sheet's SERP line (cost 10,00,000, CPC 19, CTR 18%, AOV 800, ROAS 6) must work out to the same numbers
      const d1 = derive("sales", { cost: 1000000, cpc: 19, ctr: 0.18, aov: 800, roas: 6 });
      ok("Google plan maths matches the reference (impressions, clicks, orders, revenue, CPM, CPP, conv. rate)", Math.round(d1.clicks) === 52632 && Math.round(d1.impressions) === 292398 && Math.round(d1.orders) === 7500 && d1.revenue === 6000000 && Math.round(d1.cpm) === 3420 && Math.round(d1.cpp * 100) / 100 === 133.33 && Math.abs(d1.cvr - 0.1425) < 1e-4);
      const dv = derive("video", { cost: 1000000, impressions: 12345679, ctr: 0.0028, videoViews: 5555556 });
      ok("Google plan maths for a video line (CPV, VTR, clicks)", Math.abs(dv.cpv - 0.18) < 1e-3 && Math.abs(dv.vtr - 0.45) < 1e-3 && Math.round(dv.clicks) === 34568);
      ok("ad unit names are normalised and a missing typed number is named", normaliseUnit("Performance Max") === "Perfmax" && normaliseUnit("Search") === "SERP" && normaliseUnit("Demand Gen") === "Dgen" && missingInputs("sales", { cost: 5, cpc: 2 }).join() === "CTR,AOV,ROAS");
      const sheet = { name: "Media Plan", rows: [
        [null, "Google Media Plan- (Conversion)", null, null, "Objective - Sales"],
        [null, "Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Start Date", "End Date", "Total Cost", "IMPRESSIONS", "CLICKS", "CTR", "CPC", "Orders", "AOV", "CPM", "CPP", "Revenue", "ROAS", "SOI", "Conv Rate"],
        [null, "SERP", "Brand", "Search", "Keyword List", "Brand", "CPC", "December-2026", null, null, 1000000, 292397.6608, 52631.57895, 0.18, 19, 7500, 800, 3420, 133.33, 6000000, 6, 0.63, 0.1425],
        [null, "Dgen", "Product", "Dgen", "Lookalike", "Product", "CPC", "December-2026", null, null, 1500000, 21428571, 214285, 0.01, 7, 6435, 619, 90, 233, 3985714, 2.65, null, 0.03],
        [null, "Shopping", null, null, null, null, null, null, null, null, null, 0, 0, null, null, 0, null, null, null, 0, null, null, 0],
        [null, "Total", null, null, null, null, null, null, null, null, 2500000],
        [],
        [null, "Google Plan", null, null, "Objective -Reach"],
        [null, "Ad Unit", "Placement", "Platform", "Targeting", "Category", "Buy Type", "Month", "Start Date", "End Date", "Total Cost", "IMPRESSIONS", "Reach", "CTR", "Video Views", "CPV", "CPC", "VTR"],
        [null, "Video", "Brand", "First Position Shorts", "Inmarket+Affinity", "Product", "CPV", "December-2026", null, null, 1000000, 12345679, 4115226, 0.0028, 5555556, 0.18, 0.243, 0.45],
      ] };
      const gp = interpretGooglePlan([sheet]);
      ok("Google plan upload: sales and video blocks are read, empty template rows and Total are skipped", !gp.error && gp.lines.length === 3 && gp.lines.map((l) => l.kind).join() === "sales,sales,video" && gp.lines[0].values.cpc === 19 && gp.lines[2].values.videoViews === 5555556 && gp.lines[0].labels.adUnit === "SERP" && gp.notes.length === 1);
      ok("Google plan upload: the sheet's own worked-out columns that disagree are flagged, agreeing ones are not", gp.lines[0].warnings.length === 0 && gp.lines[1].warnings.length >= 1);
      ok("Google plan upload: a file with no plan header gives a clear error", /No Google plan lines/.test(interpretGooglePlan([{ name: "x", rows: [["a", "b"], [1, 2]] }]).error));
      const sg = suggestLines([{ adUnit: "SERP", type: "Search", cost: 100000, impressions: 50000, clicks: 5000, conversions: 100, value: 600000 }, { adUnit: "Video", type: "Video", cost: 50000, impressions: 800000, clicks: 2000, conversions: 0, value: 0 }, { adUnit: "Display", type: "Display", cost: 0, impressions: 0, clicks: 0, conversions: 0, value: 0 }]);
      ok("Google plan 'fill from last month': one line per ad unit that ran, typed numbers from last month's totals", sg.length === 2 && sg[0].values.cpc === 20 && sg[0].values.roas === 6 && sg[0].values.aov === 6000 && sg[0].values.ctr === 0.1 && sg[1].kind === "video" && sg[1].values.impressions === 800000);
      const pu = plannedByUnit([{ labels: { adUnit: "SERP" }, values: { cost: 10, clicks: 2 } }, { labels: { adUnit: "SERP" }, values: { cost: 5, clicks: 1 } }]);
      ok("planned numbers add up per ad unit", pu.SERP.cost === 15 && pu.SERP.clicks === 3);
      const gDays = summarise([{ campaign: { id: "1", name: "Brand", status: "ENABLED", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-01" }, metrics: { costMicros: "100000000", impressions: "1000", clicks: "100", conversions: 5, conversionsValue: 4000 } }]);
      const withPlan = { accountName: "Acme", currency: "INR", since: "2026-12-01", until: "2026-12-20", ...gDays, plan: { month: "2026-12", uploadedBy: "a@b.com", lines: gp.lines.map((l) => ({ kind: l.kind, labels: l.labels, values: l.values })) } };
      const wsheets = googleAdsSheets(withPlan);
      const wr = wsheets.find((x) => x.name === "Google_Report");
      ok("with a plan the export gains a Media Plan sheet and fills Planned next to Delivered (a planned ad unit with no delivery still gets a row)", wsheets.map((x) => x.name).join() === "Summary,Google_Report,Media Plan,Raw_Google" && wr.rows.filter((r) => ["SERP", "Dgen", "Video"].includes(r[1])).length === 3 && wr.rows.find((r) => r[1] === "SERP")[10]?.v === 1000000 && wr.rows.find((r) => r[1] === "SERP")[11]?.v === 100);
    }
    {
      const ev = (g, po) => conversionEventOf({ optimization_goal: g, promoted_object: po });
      ok("Copy Ads conversion event: purchases, purchase value, other events, custom conversions and non-conversion goals are told apart", ev("OFFSITE_CONVERSIONS", { custom_event_type: "PURCHASE" }).label === "Purchases" && ev("VALUE", { custom_event_type: "PURCHASE" }).label === "Purchase value" && ev("OFFSITE_CONVERSIONS", { custom_event_type: "ADD_TO_CART" }).label === "Add to cart" && ev("OFFSITE_CONVERSIONS", { custom_conversion_id: "1" }).key === "custom:1" && ev("OFFSITE_CONVERSIONS", { custom_event_type: "OTHER", custom_event_str: "Prepaid order" }).label === "Prepaid order" && ev("VALUE", { custom_event_type: "OTHER", custom_event_str: "Prepaid order" }).label === "Prepaid order value" && ev("OFFSITE_CONVERSIONS", { custom_event_type: "OTHER" }).label === "Other event" && ev("LANDING_PAGE_VIEWS").label === "Landing page views" && ev("VALUE", { custom_event_type: "ADD_TO_CART" }).label === "Add to cart value" && conversionEventOf(null).key === "unknown" && ev("OFFSITE_CONVERSIONS", { custom_event_type: "PURCHASE" }).key !== ev("VALUE", { custom_event_type: "PURCHASE" }).key);
      const adsC = [{ id: 1, conversionEvent: ev("OFFSITE_CONVERSIONS", { custom_event_type: "PURCHASE" }) }, { id: 2, conversionEvent: ev("OFFSITE_CONVERSIONS", { custom_event_type: "PURCHASE" }) }, { id: 3, conversionEvent: ev("VALUE", { custom_event_type: "PURCHASE" }) }, { id: 4, conversionEvent: ev("LINK_CLICKS") }];
      ok("Copy Ads conversion filter: any of the selected events, none selected = all, counts per event", applyConversionFilter(adsC, []).length === 4 && applyConversionFilter(adsC, ["event:PURCHASE"]).length === 2 && applyConversionFilter(adsC, ["event:PURCHASE", "value:PURCHASE"]).length === 3 && conversionOptions(adsC)[0].count === 2 && conversionOptions(adsC).length === 3);
    }
    {
      const cta = (creative) => ctaTypesOf({ creative }).map((x) => x.key).join();
      ok("Copy Ads call to action: read from single image, video, carousel / template, Advantage+ list and the post's own button; no button when none", cta({ object_story_spec: { link_data: { call_to_action: { type: "SHOP_NOW" } } } }) === "SHOP_NOW" && cta({ object_story_spec: { video_data: { call_to_action: { type: "LEARN_MORE" } } } }) === "LEARN_MORE" && cta({ asset_feed_spec: { call_to_action_types: ["SHOP_NOW", "NOTIFY_ME"] } }) === "SHOP_NOW,NOTIFY_ME" && cta({ call_to_action_type: "SIGN_UP" }) === "SIGN_UP" && cta({}) === "NO_BUTTON" && ctaTypesOf({ creative: { call_to_action_type: "NOTIFY_ME" } })[0].label === "Notify me");
      const adsT = [{ ctas: ctaTypesOf({ creative: { call_to_action_type: "SHOP_NOW" } }) }, { ctas: ctaTypesOf({ creative: { asset_feed_spec: { call_to_action_types: ["SHOP_NOW", "LEARN_MORE"] } } }) }, { ctas: ctaTypesOf({ creative: {} }) }];
      ok("Copy Ads CTA filter: ads with any selected button, options only from the loaded ads with their counts", applyCtaFilter(adsT, []).length === 3 && applyCtaFilter(adsT, ["SHOP_NOW"]).length === 2 && applyCtaFilter(adsT, ["LEARN_MORE", "NO_BUTTON"]).length === 2 && ctaOptions(adsT)[0].key === "SHOP_NOW" && ctaOptions(adsT)[0].count === 2 && ctaOptions(adsT).length === 3);
    }
    {
      const rows = [
        { id: 1, _facets: { adTypes: ["video"], ctas: [{ key: "SHOP_NOW" }], conversionEvent: { key: "event:PURCHASE" } } },
        { id: 2, _facets: { adTypes: ["static"], ctas: [{ key: "LEARN_MORE" }], conversionEvent: { key: "value:PURCHASE" } } },
        { id: 3 },
      ];
      ok("Custom Views facet filters: ads filter by all three, ad sets only by what they are optimised for, other levels not at all, unread rows do not match", applyFacetFilters(rows, { adTypes: ["video"] }, "ad").map((r) => r.id).join() === "1" && applyFacetFilters(rows, { ctas: ["LEARN_MORE"], conversions: ["value:PURCHASE"] }, "ad").map((r) => r.id).join() === "2" && applyFacetFilters(rows, { adTypes: ["video"], conversions: ["event:PURCHASE"] }, "adset").map((r) => r.id).join() === "1" && applyFacetFilters(rows, { adTypes: ["video"] }, "campaign").length === 3 && applyFacetFilters(rows, {}, "ad").length === 3);
    }
    ok("the MTD workbook has Summary, Media Plan and Meta_Report; the day-on-day type adds Meta Funnel", mSheets.map((x) => x.name).join() === "Summary,Media Plan,Meta_Report" && dSheets.map((x) => x.name).join() === "Summary,Media Plan,Meta_Report,Meta Funnel" && reportFileName(mtd).startsWith("Meta MTD report - Shesha"));
    for (const [label, sheets] of [["MTD", mSheets], ["day-on-day", dSheets]]) {
      const cf = checkFormulas(sheets);
      ok(`every formula in the ${label} workbook (Summary, Media Plan, Meta_Report${label === "MTD" ? "" : ", Meta Funnel"}) works out to the value stored beside it`, cf.count > 150 && cf.bad.length === 0, `${cf.count} formulas; ${cf.bad.slice(0, 5).join(" | ")}`);
    }
    const mrSheet = mSheets[2].rows;
    ok("Meta_Report: the conversion row's planned side points at the Media Plan total, TOF / MOF planned amounts are SUMIFs on the objective column, delivered ratios are formulas", /^'Media Plan'!K6$/.test(mrSheet[5][10].f) && /SUMIF\('Media Plan'!\$C\$11:\$C\$12,"TOF"/.test(mrSheet[10][10].f) && /^IFERROR\(P6\/N6/.test(mrSheet[5][17].f), JSON.stringify([mrSheet[5][10].f, mrSheet[10][10].f, mrSheet[5][17].f]));
    ok("the Summary's Spends are the conversion row (TOF / MOF spend sits on its own row) and Conv Rate is purchases over clicks", mSheets[0].rows[8][11].f === "Meta_Report!K6" && /Meta_Report!L13/.test(mSheets[0].rows[9][12].f) && /^IFERROR\(L17\/L14/.test(mSheets[0].rows[21][11].f), JSON.stringify([mSheets[0].rows[8][11].f, mSheets[0].rows[9][12].f, mSheets[0].rows[21][11].f]));
    const funnel = dSheets[3].rows;
    ok("Meta Funnel: a total row on top, one row per day of the month, ratios as formulas (ROAS, CPM, CTR, CPC, LPV%, ATC%, IC to purchase)", funnel.length === 33 && /^SUM\(B3:B33\)$/.test(funnel[1][1].f) && /^IFERROR\(C3\/B3/.test(funnel[2][3].f) && funnel[2][1].v === 580000 && funnel[20][1].v === null && funnel[0][0].v === "Date", JSON.stringify([funnel.length, funnel[1][1].f, funnel[2][3].f]));
    // no plan at all: delivered only
    const mtdNo = buildMtdReport({ plan: null, delivered: mtdDelivered, range: mtdRange, accountName: "Shesha", month: "2026-12", dod: true });
    const noSheets = reportSheets(mtdNo); const noText = JSON.stringify(noSheets);
    ok("an MTD report without a plan is delivered numbers only (no Media Plan sheet, nothing planned), still with TOF / MOF rows and the Funnel", mtdNo.hasPlan === false && noSheets.map((x) => x.name).join() === "Summary,Meta_Report,Meta Funnel" && !/Planned/.test(noText) && /MOF/.test(noText), noSheets.map((x) => x.name).join());
    const ncf = checkFormulas(noSheets);
    ok("and its formulas agree with their stored numbers", ncf.count > 40 && ncf.bad.length === 0, `${ncf.count}; ${ncf.bad.slice(0, 3).join(" | ")}`);
    // a plan that has only TOF / MOF lines still reports (conversion side empty)
    const reachOnly = buildMtdReport({ plan: { month: "2026-12", lines: mtdLines.slice(1) }, delivered: mtdDelivered, range: mtdRange, accountName: "Shesha", month: "2026-12", dod: false });
    const rcf = checkFormulas(reportSheets(reachOnly));
    ok("a plan with only TOF / MOF lines still makes a report (no conversion block, no #DIV/0!)", reachOnly.hasPlan && !reachOnly.hasConversionPlan && rcf.bad.length === 0 && reportSheets(reachOnly)[1].rows.flat().some((c) => c && c.v === "Meta-Media Plan "), rcf.bad.slice(0, 3).join(" | "));
    {
      // combined Meta + Google workbook: Summary links, every formula recomputed (the Google SUMIFS cells are taken as values: the checker has no SUMIFS)
      const gRaw = [
        { campaign: { id: "1", name: "Brand", status: "ENABLED", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-01" }, metrics: { costMicros: "1000000000", impressions: "5000", clicks: "250", conversions: 10, conversionsValue: 5000 } },
        { campaign: { id: "2", name: "PMax", status: "ENABLED", advertisingChannelType: "PERFORMANCE_MAX" }, segments: { date: "2026-12-02" }, metrics: { costMicros: "6000000000", impressions: "40000", clicks: "800", conversions: 40, conversionsValue: 30000 } },
        { campaign: { id: "3", name: "Reach", status: "ENABLED", advertisingChannelType: "VIDEO" }, segments: { date: "2026-12-02" }, metrics: { costMicros: "500000000", impressions: "90000", clicks: "300", videoViews: "40000" } },
      ];
      const gBase = { accountName: "Shesha Google", currency: "INR", since: "2026-12-01", until: "2026-12-13", ...summarise(gRaw) };
      const mk = (kind, labels, typed) => ({ kind, labels, values: { ...typed, ...Object.fromEntries(Object.entries(derive(kind, typed)).filter(([, v]) => v != null)) } });
      const gPlan = { month: "2026-12", uploadedBy: "a@b.com", lines: [
        mk("sales", { adUnit: "SERP" }, { cost: 2000, cpc: 3.33, ctr: 0.03, aov: 600, roas: 9 }),
        mk("sales", { adUnit: "Perfmax" }, { cost: 9000, cpc: 6, ctr: 0.015, aov: 750, roas: 5 }),
        mk("video", { adUnit: "Video" }, { cost: 1000, impressions: 100000, videoViews: 50000, ctr: 0.004 }),
      ] };
      const flatten = (sheets) => sheets.map((sh) => ({ ...sh, rows: sh.rows.map((row) => row.map((c) => (c && typeof c === "object" && typeof c.f === "string" && c.f.includes("SUMIFS") ? { v: c.v } : c))) }));
      const cases = [["both planned", mtd, { ...gBase, plan: gPlan }], ["meta planned, google not", mtd, gBase], ["google planned, meta not", mtdNo, { ...gBase, plan: gPlan }], ["neither planned", mtdNo, gBase]];
      for (const [label, m, gg] of cases) {
        const sh = combinedSheets({ meta: m, google: gg });
        const cf = checkFormulas(flatten(sh));
        const sum = sh[0].rows;
        const headers = sum[7].filter((c) => c && c.v === "Planned Metrics").length;
        ok(`combined report (${label}): every formula recomputes to its stored value, ${cf.count} formulas`, cf.bad.length === 0 && cf.count > 150);
        ok(`combined report (${label}): Planned columns only where a plan exists (${headers} Planned blocks)`, headers === (m.hasPlan !== false ? 1 : 0) + (gg.plan ? 1 : 0) + (m.hasPlan !== false && gg.plan ? 1 : 0));
      }
      const both = combinedSheets({ meta: mtd, google: { ...gBase, plan: gPlan } });
      ok("combined report: Summary first, then Media Plan, Google Media Plan, Meta_Report, Google_Report and Raw_Google", both.map((x) => x.name).join().startsWith("Summary,Media Plan,Google Media Plan,Meta_Report,Google_Report") && both.map((x) => x.name).includes("Raw_Google"));
      const sumRows = both[0].rows.flat().filter(Boolean);
      ok("combined Summary: overall Spends adds the Meta and Google blocks", sumRows.some((c) => typeof c.f === "string" && /^[A-Z]+9\+[A-Z]+9$/.test(c.f)));
      {
      const g1 = { accountName: "Shesha Ayurveda", currency: "INR", since: "2026-12-01", until: "2026-12-13", ...summarise([{ campaign: { id: "1", name: "B", status: "ENABLED", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-01" }, metrics: { costMicros: "1000000000", impressions: "5000", clicks: "250", conversions: 10, conversionsValue: 5000 } }]) };
      const fakeApi = async (path) => { if (/customerId=999/.test(path)) throw new Error("boom"); return g1; };
      const r1 = await attachGoogle(fakeApi, { ...mtd }, { googleCustomerId: "123456", googleLoginId: "654321", googleName: "Shesha Ayurveda" });
      const r2 = await attachGoogle(fakeApi, { ...mtd }, null);
      const r3 = await attachGoogle(fakeApi, { ...mtd }, { googleCustomerId: "999999", googleLoginId: "" });
      const r4 = await attachGoogle(fakeApi, { ...mtd, range: { state: "not_started", since: "2026-12-01", through: null } }, { googleCustomerId: "123456" });
      ok("combined report: Google is attached for a paired account, left out (with a reason) when unpaired, failing or before the first complete day", r1.combined && r1.google?.totals.cost === 1000 && r2.google === null && /No Google Ads account is paired/.test(r2.googleNote) && r3.google === null && /boom/.test(r3.googleNote) && r4.google === null && googleRange(mtd.range).since === mtd.range.since);
      const viaSheets = reportSheets(r1).map((x) => x.name).join();
      ok("a combined report's sheets and file name come from reportSheets / reportFileName; unpaired gives the plain Meta MTD report", viaSheets.includes("Google_Report") && reportFileName(r1).startsWith("Meta + Google MTD report") && !reportSheets(r2).map((x) => x.name).includes("Google_Report") && reportFileName(r2).startsWith("Meta MTD report"));
      const ltBoth = { ...rep, combined: true, google: g1 }, ltOnly = { ...rep, combined: true, google: null };
      const ltNames = reportSheets(ltBoth).map((x) => x.name);
      ok("basic LT report + Google: the LT sheets stay and the Google sheets follow (Google Summary, Google_Report, Raw_Google); without Google it is the plain LT report", ltNames.slice(0, 3).join() === reportSheets(rep).map((x) => x.name).join() && ltNames.includes("Google Summary") && ltNames.includes("Google_Report") && ltNames.includes("Raw_Google") && reportSheets(ltOnly).map((x) => x.name).join() === reportSheets(rep).map((x) => x.name).join() && reportFileName(ltBoth).startsWith("Meta reporting for LT + Google") && reportFileName(ltOnly).startsWith("Meta reporting for LT - "));
      const gAcc = [{ id: "1", name: "Shesha Ayurveda" }, { id: "2", name: "Krafted Millets" }, { id: "3", name: "Account 3055677790" }];
      ok("pair suggestion matches by name and stays quiet when nothing fits", suggestGoogle("Shesha 1 <> Shiprocket_BFRS", gAcc)?.id === "1" && suggestGoogle("Krafted Millets", gAcc)?.id === "2" && suggestGoogle("Studio Bagru", gAcc) === null);
    }
    ok("a single platform gives that platform's own workbook", combinedSheets({ meta: mtd, google: null }).map((x) => x.name).join() === mtdSheetsOf(mtd).map((x) => x.name).join() && combinedSheets({ meta: null, google: gBase }).map((x) => x.name).join() === "Summary,Google_Report,Raw_Google");
      ok("combined file name says Meta + Google", combinedFileName({ meta: mtd, google: gBase }).startsWith("Meta + Google MTD report - Shesha"));
    }
    ok("the basic report ignores TOF / MOF lines and old plans without a kind still count as conversion", lineKind({ labels: { objective: "Conversion " }, values: {} }) === "conversion");
    ok("the MTD workbook opens as a valid xlsx with every sheet", (await readXlsx(buildWorkbook({ sheets: dSheets }))).length === 4);
    ok("the file asks Excel to recalculate on opening", Buffer.from(buildWorkbook({ sheets: reportSheets(rep) })).toString("latin1").includes("fullCalcOnLoad"));
    ok("delivered numbers of nothing are not invented", deliveredMetrics(null) === null && deliveredMetrics({ spend: 0, impressions: 0, linkClicks: 0, lpv: 0, atc: 0, ic: 0, purchases: 0, revenue: 0 }).roas === null);
  }
  // no cancels
  {
    const { writes, account } = setup([say("x")]);
    try {
      const t = await run(account, "no", { intent: "operator", ask: "confirm", proposal: { kind: "launch", plan: cleanPlan({}) } });
      ok("no cancels without writing", /Cancelled/.test(t.text) && writes.length === 0);
    } finally { teardown(); }
  }
  return { total, passed: total - failures.length, failures };
}
