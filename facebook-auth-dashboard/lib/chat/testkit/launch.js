import { testHooks as graphHooks } from "../../facebookGraph";
import { testHooks as llmHooks } from "../llm";
import { audienceMention, launchFromText, runLaunchTurn } from "../launchChat";
import { runConversation } from "./conversation";
import { buildPayloads, cleanPlan, findByName, reviewPlan } from "../launchPlan";

// Launching a campaign from the chat, offline: the model is replaced by a script of plans (what a model would say each turn), the ad account by a small fake with
// custom audiences and one pixel. What is checked is the code around the model: what is asked, what is resolved, what is sent to Meta, and that nothing is written before "yes".
const AUDIENCES = [{ id: "111111", name: "Buyers 180d", subtype: "CUSTOM", approximate_count_lower_bound: 10500, approximate_count_upper_bound: 12300 }, { id: "222222", name: "Website visitors 30d", subtype: "WEBSITE", approximate_count_lower_bound: 4400000, approximate_count_upper_bound: 4800000 }, { id: "333333", name: "LAL 1% Buyers", subtype: "LOOKALIKE", approximate_count_lower_bound: 1000, approximate_count_upper_bound: 1000 }];
const PIXELS = [{ id: "999999", name: "Main pixel" }];

function setup(plans) {
  const writes = [];
  let n = 0;
  graphHooks.graphGet = async (path) => {
    if (/customaudiences/.test(path)) return { data: AUDIENCES };
    if (/adspixels/.test(path)) return { data: PIXELS };
    if (/\/ads$/.test(path)) return { data: [{ id: "555555", name: "Hero video", creative: { id: "777777" } }] };
    return { data: [] };
  };
  graphHooks.graphPost = async (path, token, params) => { writes.push({ path, params }); return { id: String(8000000 + ++n) }; };
  let i = 0;
  llmHooks.chat = async () => ({ choices: [{ message: { content: JSON.stringify(plans[Math.min(i++, plans.length - 1)]) } }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0 } });
  return writes;
}
const teardown = () => { delete graphHooks.graphGet; delete graphHooks.graphPost; delete llmHooks.chat; };
const base = { token: "t", accountId: "act_1", currency: "INR", today: "2026-12-10", history: [], bill: () => {} };
const sets = (n, extra = {}) => Array.from({ length: n }, () => ({ audience: { kind: "custom", names: ["buyers 180d"] }, ...extra }));

export async function runLaunchTests() {
  const failures = []; let total = 0;
  const ok = (name, cond, detail = "") => { total += 1; if (!cond) failures.push({ check: `launch: ${name}`, problem: detail || "failed" }); };

  // what counts as asking for a launch
  for (const q of ["launch a campaign with 3 ad sets", "Create a new campaign for diwali", "can you set up a campaign with custom audiences", "build 2 ad sets", "I want to launch with the name of Ambience should be test canteen, name of AdSense should be new users and all users, daily budget of 3000 in paused state. CBO"]) ok(`"${q}" is a launch request`, launchFromText(q));
  for (const q of ["which campaigns were launched last week?", "how is my campaign doing", "when was this ad set created?", "pause the campaign"]) ok(`"${q}" is not`, !launchFromText(q));

  for (const q of ["can you share custom audience that is available to use in the account?", "can you also share the estimated size of this audience?"]) ok(`"${q}" goes to the audience assistant`, audienceMention(q));
  for (const q of ["which audiences have the best ROAS", "cost per purchase by audience last 30 days", "how is my campaign doing"]) ok(`"${q}" does not`, !audienceMention(q));
  // names
  ok("exact audience name, any case", findByName(AUDIENCES, "buyers 180D").hit?.id === "111111");
  ok("one containing match", findByName(AUDIENCES, "visitors").hit?.id === "222222");
  ok("several matches are not guessed", !!findByName(AUDIENCES, "buyers").options?.length && !findByName(AUDIENCES, "buyers").hit);
  ok("the plan is cleaned", cleanPlan({ campaign: { objective: "sales", budget_mode: "abo", budget_amount: -5 }, adsets: [{ countries: ["in", "xx1"], age_min: 40, age_max: 20 }] }).adsets[0].age_max === null);

  // the whole conversation: ask -> answer -> summary -> yes
  {
    const writes = setup([
      { talk: "plan", plan: { campaign: { objective: "SALES" }, adsets: sets(3), ads: [] } },
      { talk: "plan", plan: { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: sets(3, { budget_amount: 500 }), ads: [] } },
    ]);
    try {
      const t1 = await runLaunchTurn({ ...base, message: "launch a sales campaign with 3 ad sets, each on my buyers 180d custom audience", draft: null });
      ok("asks for the budget place first", /ABO|each ad set/i.test(t1.text) && t1.pending?.ask === "details" && !t1.item, t1.text);
      ok("writes nothing while asking", writes.length === 0);
      const t2 = await runLaunchTurn({ ...base, message: "ABO, 500 a day each", draft: t1.pending });
      ok("summary with a confirm card once complete", !!t2.item && t2.pending?.ask === "confirm" && /Buyers 180d/.test(t2.text) && /paused/i.test(t2.text), t2.text);
      ok("defaults are not stored as if the person had chosen them", t2.pending.plan.adsets.every((a) => a.name === null) && t2.pending.plan.campaign.name === null, JSON.stringify(t2.pending.plan.campaign));
      ok("still nothing written before yes", writes.length === 0);
      const t3 = await runLaunchTurn({ ...base, message: "yes", draft: t2.pending });
      const camp = writes.filter((w) => /\/campaigns$/.test(w.path)); const adsets = writes.filter((w) => /\/adsets$/.test(w.path));
      ok("one campaign, three ad sets", camp.length === 1 && adsets.length === 3, JSON.stringify(writes.map((w) => w.path)));
      ok("everything paused", [...camp, ...adsets].every((w) => w.params.status === "PAUSED"));
      ok("ABO: budget on each ad set, none on the campaign", adsets.every((w) => w.params.daily_budget === 50000) && !camp[0].params.daily_budget && camp[0].params.is_adset_budget_sharing_enabled === false, JSON.stringify(camp[0].params));
      ok("custom audience id and the pixel goal are sent", adsets.every((w) => w.params.targeting.custom_audiences?.[0]?.id === "111111" && w.params.optimization_goal === "OFFSITE_CONVERSIONS" && w.params.promoted_object?.pixel_id === "999999"), JSON.stringify(adsets[0]?.params));
      ok("a done message and the draft is cleared", /Created, paused/.test(t3.text) && t3.pending === null, t3.text);
    } finally { teardown(); }
  }
  // CBO with an exclusion and an ad copied from an existing ad
  {
    const writes = setup([{ talk: "plan", plan: { campaign: { name: "Diwali", objective: "TRAFFIC", budget_mode: "CBO", budget_amount: 3000 }, adsets: [{ audience: { kind: "custom", names: ["LAL 1% Buyers"], exclude: ["Buyers 180d"] }, goal: "link_clicks" }], ads: [{ copy_from_ad: "Hero video" }] } }]);
    try {
      const t1 = await runLaunchTurn({ ...base, message: "create a traffic campaign Diwali, CBO 3000 a day, one ad set on LAL 1% Buyers excluding Buyers 180d, use the Hero video ad", draft: null });
      ok("complete in one message", !!t1.item && t1.pending?.ask === "confirm", t1.text);
      await runLaunchTurn({ ...base, message: "yes", draft: t1.pending });
      const camp = writes.find((w) => /\/campaigns$/.test(w.path)); const set = writes.find((w) => /\/adsets$/.test(w.path)); const ad = writes.find((w) => /\/ads$/.test(w.path));
      ok("CBO: budget on the campaign only", camp.params.daily_budget === 300000 && !set.params.daily_budget, JSON.stringify([camp.params, set.params]));
      ok("exclusion sent", set.params.targeting.excluded_custom_audiences?.[0]?.id === "111111");
      ok("the existing creative is reused, paused", ad?.params.creative?.creative_id === "777777" && ad.params.status === "PAUSED", JSON.stringify(ad));
    } finally { teardown(); }
  }
  // an unknown audience is asked about, never invented; "no" cancels; an unrelated message drops the draft
  {
    const writes = setup([{ talk: "plan", plan: { campaign: { objective: "SALES", budget_mode: "ABO" }, adsets: [{ audience: { kind: "custom", names: ["Cart abandoners"] }, budget_amount: 300 }] } }, { talk: "unrelated", plan: {} }]);
    try {
      const t1 = await runLaunchTurn({ ...base, message: "launch a sales campaign on my cart abandoners audience, 300 a day", draft: null });
      ok("an audience that does not exist is asked about", /could not find a custom audience called "Cart abandoners"/.test(t1.text) && !t1.item, t1.text);
      const t2 = await runLaunchTurn({ ...base, message: "how is my ROAS this week?", draft: t1.pending });
      ok("an unrelated message hands the turn back", t2 === null);
      ok("nothing written", writes.length === 0);
      const t3 = await runLaunchTurn({ ...base, message: "no", draft: { intent: "launch_campaign", ask: "confirm", plan: cleanPlan({}) } });
      ok("no cancels", /Cancelled/.test(t3.text) && t3.pending === null);
    } finally { teardown(); }
  }
  // questions about the audiences are answered by the model's choice of names, with the figures taken from the account
  {
    const writes = setup([
      { talk: "show", show: { names: ["Website visitors 30d", "Buyers 180d", "Not a real audience"], note: "Visitors are warm; buyers are your best seed." } },
      { talk: "show", show: { names: ["LAL 1% Buyers"] } },
      { talk: "unrelated", plan: {} },
    ]);
    try {
      const t = await runLaunchTurn({ ...base, message: "can you share custom audience that is available to use?", draft: null, lookup: true });
      ok("shows the chosen audiences in the chosen order, with sizes from the account", t && t.text.indexOf("Website visitors 30d") < t.text.indexOf("Buyers 180d") && /people|no size/.test(t.text) && !/Not a real audience/.test(t.text), t?.text);
      const draft = { intent: "launch_campaign", ask: "details", plan: cleanPlan({ campaign: { objective: "SALES" } }) };
      const t2 = await runLaunchTurn({ ...base, message: "show only lookalikes", draft });
      ok("mid-draft: answers and keeps the draft", /LAL 1% Buyers/.test(t2.text) && t2.pending === draft && writes.length === 0, t2.text);
      const t3 = await runLaunchTurn({ ...base, message: "which audiences perform best", draft: null, lookup: true });
      ok("the model says it is not about audiences: handed back", t3 === null);
    } finally { teardown(); }
  }
  // changing the audiences of an existing ad set: found by a fuzzy name, shown, written only after yes, through the ad set editor's merge
  {
    const writes = setup([{ talk: "edit_adset", edit: { adset: "new and all users", add: ["Website visitors 30d"] } }]);
    const adset = { id: "444444", name: "new users and all users", account_id: "1", effective_status: "PAUSED", targeting: { geo_locations: { countries: ["IN"] }, age_min: 18, custom_audiences: [{ id: "111111", name: "Buyers 180d" }] } };
    const getHook = graphHooks.graphGet;
    graphHooks.graphGet = async (path, token, params) => {
      if (/\/adsets$/.test(path)) return { data: [adset] };
      if (/^\/444444$/.test(path)) return adset.targeting && params?.fields?.startsWith("daily_budget") ? { targeting: adset.targeting } : adset;
      return getHook(path, token, params);
    };
    try {
      const t = await runLaunchTurn({ ...base, accountId: "act_1", message: "can you add Website visitors 30d: 4.6M people to the adset which we created, something like new and all users", draft: { intent: "audience_chat" }, lookup: true });
      ok("an audience is added to an existing ad set, not read as 'turn it on'", t.item?.do?.kind === "adset_audience" && /Buyers 180d → \*\*Buyers 180d, Website visitors 30d/.test(t.text) && t.pending?.intent === "adset_audience", t.text);
      ok("nothing written before yes", writes.length === 0);
      const y = await runLaunchTurn({ ...base, accountId: "act_1", message: "yes", draft: t.pending });
      const w = writes.find((x) => /^\/?444444$/.test(x.path.replace(/^\//, "")) || /444444/.test(x.path));
      const sent = w && (typeof w.params.targeting === "string" ? JSON.parse(w.params.targeting) : w.params.targeting);
      ok("written with both audiences and the rest of the targeting kept", !!sent && sent.custom_audiences.map((c) => c.id).join() === "111111,222222" && sent.age_min === 18 && !!sent.geo_locations, JSON.stringify(w));
      ok("says what changed", /Changed: new users and all users/.test(y.text), y.text);
    } finally { teardown(); }
  }
  // the payloads, without the model
  {
    const r = await (async () => { setup([{}]); try { return await reviewPlan({ campaign: { objective: "AWARENESS", budget_mode: "ABO" }, adsets: [{ audience: { kind: "advantage_plus" }, budget_amount: 100 }] }, { token: "t", accountId: "act_1", currency: "INR", cache: {} }); } finally { teardown(); } })();
    const { adsets } = buildPayloads(r.plan, "INR");
    ok("awareness: reach, no destination, Advantage+ audience", r.ready && adsets[0].optimization_goal === "REACH" && !("destination_type" in adsets[0]) && adsets[0].targeting.targeting_automation?.advantage_audience === 1, JSON.stringify(adsets[0]));
  }
  // through the real engine: the request is routed to the launch flow (not answered as a question), asks what is missing, and writes nothing
  {
    const r = await runConversation({ turns: ["launch a campaign with 3 ad sets using custom audiences"] });
    const t = r.results[0];
    ok("the engine routes a launch request to the launch flow", t.intent === "launch_campaign" && /need|Sure|could not read/.test(t.text) && r.fake.state.writes.length === 0, `${t.intent}: ${t.text.slice(0, 200)}`);
  }
  return { total, passed: total - failures.length, failures };
}
