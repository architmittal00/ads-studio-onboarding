import { graphGet } from "../facebookGraph";
import { logChatAction } from "./chatDb";
import { chat, textOf } from "./llm";
import { CHAT_MODEL } from "./models";
import { cleanDo, executeAction, previewAction } from "./actions";
import { resolveEntity } from "./catalog";
import { proposeEdit, runEdit } from "./adsetAudience";
import { APP_ACTIONS, catalogText, prepareWrite, runRead, runWrite } from "./appActions";
import { computeCopy, describeCopy, resolveAudienceNames, runCopy } from "./adsetCopy";
import { TYPE_WORDS, cleanPlan, describePlan, executePlan, fetchAudiences, reviewPlan, sizeText } from "./launchPlan";

// The operator: one model-driven loop for everything that LOOKS at or CHANGES how the account is set up (audiences, ad sets, campaigns, launching, pausing, budgets).
// No keyword routes: the model reads the conversation and calls tools. Two rules are kept in code, not in the prompt:
//  1. Facts come from tool results. Audience sizes are written by code (sizeText), and a figure in the answer that no tool returned replaces the answer with the tool's own list.
//  2. The model can only PROPOSE a change. A proposal is recomputed from Meta, shown in words, and run only after a typed yes or the card's Confirm; the ids are checked against the ad account.
// A message that is not about the account's setup is handed back (hand_off) to the reporting chat.

const YES = /^\W*(yes|y|yep|yeah|yup|confirm(ed)?|go ahead|do it|launch( it)?|proceed|create( it)?|ok(ay)?|sure|looks good|perfect|correct|haan|ha)\b/i;
const NO = /^\W*(no|nope|cancel|stop|never ?mind|forget it|abort|don'?t)\b/i;
const MAX_ROUNDS = 6;

const PLAN_SCHEMA = {
  type: "object",
  description: "The WHOLE campaign plan so far (keep what the person already settled, from CURRENT PLAN). Leave null what was not said.",
  properties: {
    campaign: { type: "object", properties: { name: { type: ["string", "null"] }, objective: { type: ["string", "null"], enum: ["SALES", "TRAFFIC", "AWARENESS", null] }, budget_mode: { type: ["string", "null"], enum: ["ABO", "CBO", null], description: "ABO = budget on each ad set; CBO = one campaign budget. 'CPO' / 'Advantage+ campaign budget' mean CBO." }, budget_period: { type: ["string", "null"], enum: ["DAILY", "LIFETIME", null] }, budget_amount: { type: ["number", "null"], description: "CBO only: the campaign budget in the account currency" } } },
    adsets: { type: "array", items: { type: "object", properties: {
      name: { type: ["string", "null"] },
      audience: { type: "object", properties: { kind: { type: ["string", "null"], enum: ["custom", "interests", "broad", "advantage_plus", null] }, names: { type: "array", items: { type: "string" }, description: "custom audience names exactly as in list_audiences, or interest words" }, exclude: { type: "array", items: { type: "string" } } } },
      countries: { type: "array", items: { type: "string" } }, age_min: { type: ["number", "null"] }, age_max: { type: ["number", "null"] }, gender: { type: ["string", "null"], enum: ["all", "male", "female", null] },
      goal: { type: ["string", "null"], enum: ["purchases", "add_to_cart", "initiate_checkout", "landing_page_views", "link_clicks", "reach", "impressions", null] },
      budget_amount: { type: ["number", "null"], description: "ABO only: this ad set's daily budget" }, pixel: { type: ["string", "null"] } } } },
    ads: { type: "array", items: { type: "object", properties: { name: { type: ["string", "null"] }, copy_from_ad: { type: "string", description: "name of an existing ad whose creative is reused" } } } },
    unsupported: { type: "array", items: { type: "string" }, description: "things asked for that this plan cannot hold: lead forms, app installs, engagement goals, manual placements, schedules, special ad categories" },
  },
};
const fn = (name, description, properties = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const TOOLS = [
  fn("list_audiences", "The ad account's custom audiences (customer lists, website visitors, engagement, lookalikes) with Meta's size range. Use for any question about what audiences exist, their size or type, or which to use. Returns `display` lines: paste them exactly when you list audiences.", {
    query: { type: "string", description: "words that must be in the name" }, types: { type: "array", items: { type: "string", enum: ["website", "engagement", "lookalike", "customer_list", "instagram", "catalog"] } },
    sort: { type: "string", enum: ["size_desc", "size_asc", "name"] }, limit: { type: "integer", description: "default 30" },
    show_to_person: { type: "boolean", description: "true ONLY when the person asked to see the list (the code then shows it right away). false when you are only looking audiences up to use in a plan or an ad set change." },
  }),
  fn("find_adsets", "Find ad sets by words of their name; each row has its id, status, campaign, budget and the custom audiences it targets now. Use to get an ad set's id and current audiences.", { query: { type: "string" } }, ["query"]),
  fn("find_campaigns", "Find campaigns by words of their name (id, status, objective, whether the budget is on the campaign).", { query: { type: "string" } }, ["query"]),
  fn("find_ads", "Find ads by words of their name (id, status, ad set).", { query: { type: "string" } }, ["query"]),
  fn("list_pixels", "The ad account's pixels (datasets)."),
  fn("propose_launch_campaign", "Check a campaign plan and, when it is complete, prepare it for the person to confirm. Returns either `questions` (what is still missing: ask them in your reply) or a `summary`. Nothing is created until the person confirms. Everything is created paused. Call it every time the plan changes.", { plan: PLAN_SCHEMA }, ["plan"]),
  fn("propose_adset_audience_change", "Prepare a change to the custom audiences of an EXISTING ad set (add, remove, exclude). Use the ad set id from find_adsets. Audience names exactly as in list_audiences. Nothing changes until the person confirms.", {
    adset_id: { type: "string" }, add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } }, exclude_add: { type: "array", items: { type: "string" } }, exclude_remove: { type: "array", items: { type: "string" } },
  }, ["adset_id"]),
  fn("propose_duplicate_adset", "Prepare duplicating an EXISTING ad set one or more times inside its own campaign (copies keep targeting, budget, goal and ads, and are created paused). Use for 'duplicate / copy / clone this ad set'. Never use propose_launch_campaign for this: nothing about the campaign needs to be asked. If the same message also asks to add an audience to the copy, pass it in add_audiences (one proposal does both); never drop part of what the person asked for. Use the ad set id from find_adsets.", { adset_id: { type: "string" }, copies: { type: "number", description: "how many copies, 1 to 5" }, add_audiences: { type: "array", items: { type: "string" }, description: "custom audience names (as in list_audiences) to add on every copy, when the person asked for that in the same message" } }, ["adset_id", "copies"]),
  fn("propose_status_change", "Prepare pausing or turning back on one campaign, ad set or ad (ids from find_*). Nothing changes until the person confirms.", { level: { type: "string", enum: ["campaign", "adset", "ad"] }, id: { type: "string" }, status: { type: "string", enum: ["PAUSED", "ACTIVE"] } }, ["level", "id", "status"]),
  fn("propose_budget_change", "Prepare raising or cutting the budget of one campaign or ad set by a percent (at most 50). Nothing changes until the person confirms.", { level: { type: "string", enum: ["campaign", "adset"] }, id: { type: "string" }, pct: { type: "number", description: "positive to raise, negative to cut" } }, ["level", "id", "pct"]),
  fn("app_read", "Look something up with one of the app's own actions listed in the APP ACTIONS catalog (campaign / ad set / ad details, history, pixels, events, creatives, partnership ads, rules...). Pass the action id and its params as an object. Use this for anything about the account's setup that find_* and list_audiences do not cover.", { action: { type: "string", enum: APP_ACTIONS.filter((a) => a.kind === "read").map((a) => a.id) }, params: { type: "object" } }, ["action"]),
  fn("app_write", "Prepare a change using one of the app's own CHANGE actions from the APP ACTIONS catalog (edit an ad / ad set / campaign, switch CBO/ABO, duplicate an ad or campaign, copy ads across accounts, bulk pause...). Nothing is changed until the person confirms. Pass the action id and its params as an object (ids come from find_* or app_read).", { action: { type: "string", enum: APP_ACTIONS.filter((a) => a.kind === "write").map((a) => a.id) }, params: { type: "object" } }, ["action", "params"]),
  fn("hand_off", "The message is not about listing, launching or changing the account's setup (it is a question about performance, results, why something changed, advice, or anything else). Call this and nothing else."),
];

const SYSTEM = ({ today, currency, plan, proposal }) => `You are Sentinel's operator inside a Meta (Facebook / Instagram) ad account. You look things up and prepare changes with tools.
Rules:
- Facts about the account (audiences, ad sets, campaigns, ads, pixels, sizes, ids) come ONLY from tool results. Never invent a name, id or number. Use tools instead of saying you cannot see something: you can see audiences, ad sets, campaigns, ads and pixels.
- You never change anything yourself. To change something call a propose_* tool, then tell the person briefly what you prepared. The code shows the exact change and runs it only after they confirm (they reply yes, or press Confirm). If they want it different, call the propose tool again with the new details.
- Launching a campaign: gather what the plan needs (objective Sales/Traffic/Awareness, ABO or CBO, budget, the ad sets and who each targets, the goal) by asking the person in your reply for everything that is missing at once, then call propose_launch_campaign with the whole plan. Call it as soon as you have anything, so the code can tell you what is missing. Look audiences up with list_audiences before you put them in a plan. Everything is created paused.
- Duplicating / copying / cloning an existing ad set is NOT a launch: find the ad set (find_adsets; "this ad set" / "the one we just changed" is the one from the recent messages) and call propose_duplicate_adset. Do not ask for objective, ABO/CBO or budget, those are already set on the ad set.
- The message may be voice-typed: "ambience" / "ambiance" mean campaign, "adsense" / "ad sense" mean ad set. "In paused state" says how the campaign is created (always paused), it is not a request to pause something. "CPO" means CBO.
- An ad set is chosen only when its name matches what the person said (or they pointed at it: "the one we just created" is the newest in find_adsets). If the names are not clearly the same, or several fit, ask which one instead of picking the closest. Never change a different ad set than the one they meant.
- Anything the person can do by hand in the app is in the APP ACTIONS catalog below: look it up with app_read, change it with app_write. Prefer the dedicated tools (propose_launch_campaign, propose_adset_audience_change, propose_duplicate_adset, propose_status_change, propose_budget_change) when one fits. Say plainly when something is not in the catalog; never claim you did something you did not prepare with a tool.
- Follow-ups ("add the first one to it", "how big is that?") refer to the recent messages; resolve them from there.
- When you list audiences paste the \`display\` lines of list_audiences exactly. Do not write sizes yourself.
- If the message is not about the account's setup (performance, results, advice, any other topic) call hand_off.
- Be brief and plain. No markdown tables.
Today: ${today}. Account currency: ${currency}.
CURRENT PLAN (a campaign being set up, may be empty): ${JSON.stringify(plan || {})}
APP ACTIONS:
${catalogText()}
PROPOSAL WAITING FOR THE PERSON'S CONFIRMATION: ${proposal ? JSON.stringify(proposal).slice(0, 700) : "none"}`;

const STATUS_WORDS = (s) => String(s || "").toLowerCase().replace(/_/g, " ");
const SUBTYPE_OF = { website: "WEBSITE", engagement: "ENGAGEMENT", lookalike: "LOOKALIKE", customer_list: "CUSTOM", instagram: "IG_BUSINESS", catalog: "CLAIM" };
const bound = (a) => Number(a.approximate_count_upper_bound) || 0;

async function listAudiencesTool(env, a) {
  const all = await fetchAudiences(env);
  const seen = new Set();
  let rows = all.filter((x) => { const k = x.name.trim().toLowerCase(); return seen.has(k) ? false : (seen.add(k), true); });
  const words = String(a.query || "").toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (words.length) rows = rows.filter((x) => words.every((w) => x.name.toLowerCase().includes(w)));
  const types = (Array.isArray(a.types) ? a.types : []).map((t) => SUBTYPE_OF[t]).filter(Boolean);
  if (types.length) rows = rows.filter((x) => types.includes(x.subtype));
  if (a.sort === "size_desc") rows = [...rows].sort((x, y) => bound(y) - bound(x));
  else if (a.sort === "size_asc") rows = [...rows].sort((x, y) => bound(x) - bound(y));
  else if (a.sort === "name") rows = [...rows].sort((x, y) => x.name.localeCompare(y.name));
  const limit = Math.min(Math.max(Number(a.limit) || 30, 1), 60);
  const shown = rows.slice(0, limit);
  const display = shown.map((x) => `- **${x.name}** (${TYPE_WORDS[x.subtype] || String(x.subtype || "audience").toLowerCase()}): ${sizeText(x)}`).join("\n");
  return { total_in_account: new Set(all.map((x) => x.name.trim().toLowerCase())).size, matching: rows.length, shown: shown.length, display, note: "Meta reports 1,000 for anything at or below 1,000 and no estimate while a lookalike is still being built." };
}

const targetingNames = (t) => ({ audiences: (t?.custom_audiences || []).map((x) => x.name || x.id), excluded: (t?.excluded_custom_audiences || []).map((x) => x.name || x.id) });
async function findAdsetsTool(ctx, a) {
  const r = await resolveEntity(ctx, String(a.query || ""), "adset").catch(() => null);
  const cands = (r?.candidates || []).slice(0, 8);
  const rows = await Promise.all(cands.map(async (c) => {
    try {
      const d = await graphGet(`/${c.id}`, ctx.token, { fields: "id,name,effective_status,created_time,daily_budget,lifetime_budget,optimization_goal,campaign{name},targeting{custom_audiences,excluded_custom_audiences}" });
      return { id: d.id, name: d.name, status: STATUS_WORDS(d.effective_status), created: String(d.created_time || "").slice(0, 16), campaign: d.campaign?.name, daily_budget: d.daily_budget ? Number(d.daily_budget) / 100 : undefined, goal: d.optimization_goal, ...targetingNames(d.targeting) };
    } catch { return { id: c.id, name: c.name, status: STATUS_WORDS(c.status) }; }
  }));
  rows.sort((x, y) => String(y.created || "").localeCompare(String(x.created || "")));
  return rows.length ? { match: r?.status, ad_sets: rows } : { ad_sets: [], note: "No ad set matched those words. Try fewer or different words." };
}
async function findLevelTool(ctx, level, a) {
  const r = await resolveEntity(ctx, String(a.query || ""), level).catch(() => null);
  const rows = (r?.candidates || []).slice(0, 10).map((c) => ({ id: c.id, name: c.name, status: STATUS_WORDS(c.status) }));
  return rows.length ? { match: r?.status, [level === "ad" ? "ads" : "campaigns"]: rows } : { note: "Nothing matched those words." };
}

/** Runs a confirmed proposal. Used for a typed yes here and by the card's Confirm (pages/api/chat/act.js) for the kinds it shares. */
export async function runProposal(p, { token, accountId, email, currency, app }) {
  if (p.kind === "launch") { const out = await executePlan({ token, accountId, plan: p.plan, currency }); return { ok: out.ok, text: out.ok ? out.done : out.error, memo: out.ok ? `created a paused campaign the person confirmed: ${out.campaignId}` : undefined }; }
  if (p.kind === "app_action") return runWrite({ spec: p.spec, token, accountId, app });
  if (p.kind === "adset_copy") { const out = await runCopy({ token, accountId, spec: p.spec }); return { ok: out.ok, text: out.ok ? out.done : out.error, memo: out.ok ? "duplicated an ad set (paused) at the person's confirmation" : undefined }; }
  if (p.kind === "adset_audience") { const out = await runEdit({ token, accountId, spec: p.spec }); return { ok: out.ok, text: out.ok ? out.done : out.error, memo: out.ok ? "changed the audiences of an ad set the person confirmed" : undefined }; }
  const spec = cleanDo(p.spec);
  if (!spec) return { ok: false, text: "That request is no longer valid." };
  const out = await executeAction({ token, accountId, email, spec, currency, log: (entry) => logChatAction(email, accountId, entry).catch(() => null) });
  return { ok: out.ok, text: out.ok ? `${out.done}\n\n${out.change.text}` : out.error, memo: out.ok ? "changed in the account at the person's confirmation" : undefined };
}

/** Some providers answer a tool call as plain text ("find_adsets(query=\"new users\")", "list_audiences"). Read it as the call it is, when the name is one of ours. */
function textCall(text) {
  const t = String(text || "").trim();
  const m = t.match(/^`?([a-z_]+)`?\s*(?:\(([\s\S]*)\))?\s*$/);
  const names = TOOLS.map((x) => x.function.name);
  if (!m || !names.includes(m[1])) return null;
  let args = {};
  const raw = (m[2] || "").trim();
  if (raw) { try { args = JSON.parse(raw); } catch { for (const kv of raw.matchAll(/(\w+)\s*[=:]\s*("([^"]*)"|'([^']*)'|[^,)]+)/g)) { const v = kv[3] ?? kv[4] ?? kv[2].trim(); args[kv[1]] = kv[3] === undefined && kv[4] === undefined ? (v === "true" ? true : v === "false" ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v) : v; } } }
  return { id: `text-${m[1]}`, type: "function", function: { name: m[1], arguments: JSON.stringify(args) } };
}

const numbersIn = (t) => (String(t).match(/\b\d[\d,.]*\s?[KkMm]\b/g) || []).map((x) => x.replace(/\s/g, "").toLowerCase());

/**
 * One operator turn. `state` is the thread's pending object when its intent is "operator".
 * -> null (hand the message to the reporting chat) | { text, pending, item?, memo? }
 */
export async function runOperator({ message, history = [], state = null, ctx, currency, today, signal, bill, email }) {
  const { token, accountId } = ctx;
  const env = { token, accountId, currency, cache: {} };
  // The change that was shown: a plain yes runs it, a plain no drops it.
  if (state?.proposal && state.ask === "confirm") {
    if (NO.test(message)) return { text: "Cancelled. Nothing was changed.", pending: { intent: "operator" } };
    if (YES.test(message) && message.trim().split(/\s+/).length <= 6) {
      const out = await runProposal(state.proposal, { token, accountId, email, currency, app: ctx.app });
      return { text: out.text, pending: { intent: "operator" }, memo: out.memo };
    }
  }
  const st = { plan: state?.plan || null, proposal: null, questions: null, list: null, handoff: false, item: null, summary: null };
  const results = [];

  const exec = async (name, a) => {
    try {
      if (name === "hand_off") { st.handoff = true; return { ok: true }; }
      if (name === "list_audiences") { const r = await listAudiencesTool(env, a); if (a.show_to_person === true) st.list = r.display; st.listHead = a.show_to_person === true ? `This ad account has ${r.total_in_account} custom audiences${r.matching !== r.total_in_account ? `; ${r.matching} match what you asked` : ""}${r.shown < r.matching ? `, showing ${r.shown}` : ""}:` : ""; return r; }
      if (name === "find_adsets") return await findAdsetsTool(ctx, a);
      if (name === "find_campaigns") return await findLevelTool(ctx, "campaign", a);
      if (name === "find_ads") return await findLevelTool(ctx, "ad", a);
      if (name === "list_pixels") { const r = await graphGet(`/${accountId}/adspixels`, token, { fields: "id,name,last_fired_time", limit: 50 }); return { pixels: (r.data || []).map((x) => ({ id: x.id, name: x.name, last_fired: x.last_fired_time || null })) }; }
      if (name === "propose_launch_campaign") {
        const rv = await reviewPlan(a.plan, env);
        st.plan = cleanPlan(a.plan);
        if (!rv.ready) { st.questions = { questions: rv.questions, notes: rv.notes, started: !!(rv.plan.campaign.objective || rv.plan.adsets.length) }; return { ready: false, questions: rv.questions, notes: rv.notes }; }
        st.proposal = { kind: "launch", plan: st.plan };
        st.summary = `${describePlan(rv.plan, currency)}${rv.notes.length ? `\n\n${rv.notes.map((n) => `- ${n}`).join("\n")}` : ""}`;
        st.item = { title: `Create the campaign "${rv.plan.campaign.name}"`, do: { kind: "launch", plan: st.plan } };
        return { ready: true, summary: "The code will show the person this summary and ask them to confirm.", campaign: rv.plan.campaign.name };
      }
      if (name === "propose_adset_audience_change") {
        const p = await proposeEdit({ token, accountId, edit: { adset_id: a.adset_id, add: a.add, remove: a.remove, exclude_add: a.exclude_add, exclude_remove: a.exclude_remove } });
        if (!p.spec) return { ok: false, problem: p.text };
        st.proposal = { kind: "adset_audience", spec: p.spec };
        st.summary = p.text.replace(/^Here is the change, not made yet:\n\n/, "");
        st.item = { title: `Change the audiences of ${p.summary.adset.name}`, do: { kind: "adset_audience", spec: p.spec } };
        return { ok: true, summary: "The code will show the person the exact change and ask them to confirm." };
      }
      if (name === "propose_duplicate_adset") {
        const aud = await resolveAudienceNames({ token, accountId }, a.add_audiences);
        if (aud.error) return { ok: false, problem: aud.error };
        const spec = { adsetId: String(a.adset_id || ""), copies: Math.round(Number(a.copies) || 1), ...(aud.ids.length ? { add: aud.ids } : {}) };
        const c = await computeCopy({ token, accountId, spec });
        if (c.error) return { ok: false, problem: c.error };
        st.proposal = { kind: "adset_copy", spec };
        st.summary = describeCopy(c);
        st.item = { title: `Duplicate ${c.adset.name} ${c.copies}x${c.addNames.length ? ` and add ${c.addNames.join(", ")}` : ""}`, do: { kind: "adset_copy", spec } };
        return { ok: true, summary: "The code will show the person the exact change and ask them to confirm." };
      }
      if (name === "app_read") return await runRead({ actionId: a.action, params: a.params, accountId, app: ctx.app });
      if (name === "app_write") {
        const w = await prepareWrite({ actionId: a.action, params: a.params, token, accountId });
        if (!w.ok) return { ok: false, problem: w.problem };
        st.proposal = { kind: "app_action", spec: w.spec };
        st.summary = w.summary;
        st.item = { title: w.title, do: { kind: "app_action", spec: w.spec } };
        return { ok: true, summary: "The code will show the person the exact change and ask them to confirm." };
      }
      if (name === "propose_status_change" || name === "propose_budget_change") {
        const spec = cleanDo(name === "propose_status_change" ? { kind: a.status === "ACTIVE" ? "resume" : "pause", level: a.level, id: a.id } : { kind: "budget", level: a.level, id: a.id, pct: a.pct });
        if (!spec) return { ok: false, problem: "That change is not allowed (a budget moves by at most 50% in one step, and the id must be a real one from find_*)." };
        const pv = await previewAction({ token, accountId, spec, currency });
        if (!pv.ok) return { ok: false, problem: pv.error };
        const full = { ...spec, name: pv.entity.name };
        st.proposal = { kind: spec.kind, spec: full };
        st.summary = `**${pv.entity.name}** (${spec.level === "adset" ? "ad set" : spec.level})\n- ${pv.change.text}`;
        st.item = { title: `${spec.kind === "pause" ? "Pause" : spec.kind === "resume" ? "Turn back on" : "Change the budget of"} ${pv.entity.name}`, do: full };
        return { ok: true, summary: "The code will show the person the exact change and ask them to confirm." };
      }
      return { ok: false, problem: `Unknown tool ${name}` };
    } catch (e) {
      if (e?.name === "Cancelled") throw e;
      return { ok: false, problem: String(e?.message || e).slice(0, 300) };
    }
  };

  const recent = history.slice(-6).map((h) => ({ role: h.role === "assistant" ? "assistant" : "user", content: String(h.content || "").slice(0, h.role === "assistant" ? 1800 : 600) }));
  const msgs = [{ role: "system", content: SYSTEM({ today, currency, plan: st.plan, proposal: state?.proposal || null }) }, ...recent, { role: "user", content: message }];
  let final = "";
  const startedAt = Date.now();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const json = await chat({ messages: msgs, tools: TOOLS, model: CHAT_MODEL.id, maxTokens: 2500, temperature: 0, signal, timeoutMs: 55000 });
    bill?.(json);
    const m = json.choices?.[0]?.message || {};
    let calls = m.tool_calls || [];
    if (!calls.length) { const tc = textCall(textOf(m)); if (tc) calls = [tc]; }
    if (!calls.length) { final = textOf(m); break; }
    msgs.push({ role: "assistant", content: m.content || "", tool_calls: calls });
    for (const c of calls) {
      let args = {}; try { args = JSON.parse(c.function?.arguments || "{}"); } catch { args = {}; }
      const out = await exec(c.function?.name, args);
      results.push(JSON.stringify(out));
      msgs.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out).slice(0, 14000) });
    }
    if (st.handoff) return null;
    // Nothing the model could add to these: the proposal, the missing-information questions and a plain list are all written by code, so the second model round is skipped.
    if (st.proposal || st.questions) break;
    if (st.list && calls.every((c) => c.function?.name === "list_audiences")) break;
    if (Date.now() - startedAt > 42000) break;
  }

  const pending = st.proposal ? { intent: "operator", ask: "confirm", proposal: st.proposal, ...(st.plan ? { plan: st.plan } : {}) } : { intent: "operator", ...(st.plan ? { plan: st.plan } : {}) };
  // A proposal: the exact change is written by code from Meta's current state; the model's words only add context.
  if (st.proposal && st.summary) {
    const text = st.proposal.kind === "launch" ? `Here is what I will create. Nothing is made until you confirm:\n\n${st.summary}\n\nReply **yes** to create it, or tell me what to change.` : `Here is the change, not made yet:\n\n${st.summary}\n\nReply **yes** to make it, or tell me what to change.`;
    return { text, pending, item: { priority: "high", title: st.item.title, why: "You asked for this.", how: "Runs only after you confirm.", expected: "", where: "", do: st.item.do, ask: false }, memo: `proposed: ${st.item.title}; waiting for the person to confirm` };
  }
  // A plan that is not complete: the questions come from code, so none is forgotten.
  if (st.questions) {
    const have = st.questions.started ? "To set this up I still need:" : "Sure. To set this up I need:";
    const notes = st.questions.notes.length ? `\n\n${st.questions.notes.map((n) => `- ${n}`).join("\n")}` : "";
    return { text: `${have}\n\n${st.questions.questions.map((q) => `- ${q}`).join("\n")}${notes}`, pending };
  }
  if (!final) return st.list ? { text: `${st.listHead}\n\n${st.list}\n\nSizes are Meta's estimate. Tell me which one to use, or ask for another cut (only lookalikes, the biggest, a word in the name).`, pending } : null;
  // A figure like "5.8M" in the answer that no tool returned is not allowed to stand: the tool's own list replaces the answer.
  const seen = results.join(" ").toLowerCase().replace(/\s/g, "");
  const invented = numbersIn(final).filter((n) => !seen.includes(n));
  if (invented.length) return { text: st.list ? `${st.listHead}\n\n${st.list}` : final.replace(/\b\d[\d,.]*\s?[KkMm]\b/g, "").trim() || "I could not read that from the account.", pending };
  return { text: final, pending };
}
