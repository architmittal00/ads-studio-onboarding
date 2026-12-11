import { chatJson } from "./llm";
import { CHAT_MODEL } from "./models";
import { proposeEdit, runEdit } from "./adsetAudience";
import { TYPE_WORDS, cleanPlan, describePlan, executePlan, fetchAudiences, reviewPlan, sizeText } from "./launchPlan";

// The chat side of launching a campaign: one conversation turn at a time, the plan kept in the thread's `pending` (so it survives between messages).
// The model only turns the person's words into a plan (cleanPlan then checks it); what is missing is asked by code; the summary is written by code from the
// resolved plan; and nothing is created before the person says yes (typed, or the card's Confirm). The plan and its review/describe/execute functions
// (launchPlan.js) know nothing about the chat, so a screen in the app can use the same ones (pages/api/fb/launch-plan.js).

const YES = /^\W*(yes|y|yep|yeah|yup|confirm(ed)?|go ahead|do it|launch( it)?|proceed|create( it)?|ok(ay)?|sure|looks good|perfect|correct)\b/i;
const NO = /^\W*(no|nope|cancel|stop|never ?mind|forget it|abort|don'?t)\b/i;
const START = /\b(launch|create|set ?up|build|make|start|run)\b[^?.!]{0,60}\b(campaigns?|ad ?sets?)\b/i;
const QUESTION = /^\W*(when|what|which|who|why|how|where|show|list|compare|did|do|does|is|are|was|were)\b/i;

/**
 * A message that asks to launch / build a campaign (not a question about one that was launched). The words "campaign" or "ad set" are not always there (voice typing turns
 * them into "ambience" and "adsense"), so a launch verb together with the vocabulary of a launch (CBO, daily budget, paused, audience...) counts too.
 */
const LAUNCH_WORDS = /\b(cbo|abo|daily budget|lifetime budget|ad ?sets?|ad ?sense|campaigns?|ambience|ambiance|custom audience|lookalike|paused state)\b/i;
export const launchFromText = (m) => {
  const q = String(m || "").trim();
  if (q.length < 9 || QUESTION.test(q) || /\b(launched|created|built)\b/i.test(q)) return false;
  return START.test(q) || (/\b(launch|create|set ?up|build|make)\b/i.test(q) && LAUNCH_WORDS.test(q));
};

const SYSTEM = `You turn a conversation into a plan for a Meta (Facebook / Instagram) ad campaign. Reply with ONLY JSON: {"talk": "plan" | "show" | "edit_adset" | "confirm" | "cancel" | "unrelated", "plan": {...}, "show": {...}, "edit": {...}}.
- "plan": the person describes or changes the campaign. Return the COMPLETE plan: keep everything from CURRENT PLAN unless the person changed it. Fill only what they said or clearly implied; leave the rest null (never invent names, audiences, budgets or goals).
- "show": the person asks about the ad account's custom audiences (what exists, sizes, only lookalikes, the biggest ones, which to use for some purpose, "this one" / "these" after a list). Put in show.names the EXACT names, copied from ACCOUNT AUDIENCES, of the audiences that answer it, in the order that answers it best (for example largest first); show.note is one or two plain sentences of advice or context with NO numbers (the sizes are added by code from the account). Use at most 30 names. Leave plan as it was.
- "edit_adset": the person wants to ADD, REMOVE or EXCLUDE custom audiences on an ad set that ALREADY EXISTS in the account (for example "add ATC_25 Sept to the ad set we created"). edit = {"adset": the ad set's name as the person said it, or the name that came up earlier in RECENT MESSAGES when they say "the ad set we created" / "that ad set"; "add": [audience names]; "remove": [audience names]; "exclude_add": [audience names]; "exclude_remove": [audience names]}. Audience names are copied EXACTLY from ACCOUNT AUDIENCES, without the label or size the person may have pasted after them ("ATC_25 Sept (website visitors): 61K to 71.8K people" means the audience "ATC_25 Sept"). This is a change to an existing ad set, never "turn it on" or "pause".
- "confirm": they agree to the summary that was just shown. "cancel": they drop it. "unrelated": the message is not about launching this campaign or about the account's audiences (a question about performance or results, any other topic). How audiences PERFORM is a reporting question: unrelated.
Plan shape: {"campaign": {"name": string|null, "objective": "SALES"|"TRAFFIC"|"AWARENESS"|null, "budget_mode": "ABO"|"CBO"|null, "budget_period": "DAILY"|"LIFETIME"|null, "budget_amount": number|null},
"adsets": [{"name": string|null, "audience": {"kind": "custom"|"interests"|"broad"|"advantage_plus"|null, "names": [custom audience names or interest words, exactly as the person said them], "exclude": [custom audience names to exclude]}, "countries": [ISO codes] , "age_min": number|null, "age_max": number|null, "gender": "all"|"male"|"female"|null, "goal": "purchases"|"add_to_cart"|"initiate_checkout"|"landing_page_views"|"link_clicks"|"reach"|"impressions"|null, "budget_amount": number|null, "pixel": string|null}],
"ads": [{"name": string|null, "copy_from_ad": "name of an existing ad whose creative is reused"}], "unsupported": [things they asked for that this plan shape cannot hold: lead forms, app installs, engagement goals, manual placements, schedules, special ad categories]}
Rules: ABO = the budget is on each ad set (budget_amount on every ad set); CBO = one campaign budget (campaign.budget_amount). "CPO" or "Advantage+ campaign budget" means CBO. Budgets are in the account currency, as plain numbers; a budget without "lifetime" is DAILY. "N ad sets" means N entries in adsets (copy the shared settings into each); "same budget for all" means the same amount on each. A named custom audience (or lookalike) goes in audience.names with kind "custom". Countries default to nothing (the code uses India). The message may be dictated by voice: "ambience" / "ambiance" usually means campaign, "adsense" / "ad sense" means ad set; read it that way. "Paused" / "in paused state" is how the campaign is to be created (it always is), not a request to pause something. "Test" in a name is part of the name.`;

/** The audiences the model chose, as a list with Meta's size range for each (the figures come from the account, never from the model). */
function showAudiences(show, audiences) {
  const byName = new Map(audiences.map((a) => [a.name.trim().toLowerCase(), a]));
  const seen = new Set(); const rows = [];
  for (const n of Array.isArray(show?.names) ? show.names : []) {
    const a = byName.get(String(n).trim().toLowerCase());
    if (a && !seen.has(a.id)) { seen.add(a.id); rows.push(a); }
    if (rows.length >= 30) break;
  }
  if (!rows.length) return null;
  const note = typeof show.note === "string" && show.note.trim() ? `${show.note.trim().slice(0, 400)}\n\n` : "";
  const lines = rows.map((a) => `- **${a.name}** (${TYPE_WORDS[a.subtype] || String(a.subtype || "audience").toLowerCase()}): ${sizeText(a)}`);
  return `${note}${lines.join("\n")}\n\nSizes are Meta's estimate for the audience. Tell me which one each ad set should use, or say "broad" / "Advantage+" for no custom audience.`;
}

/** A message that mentions the account's audiences (the model decides what it wants; this only decides whether to ask it). */
export const audienceMention = (m) => /\baudiences?\b/i.test(String(m || "")) && !/\b(roas|cpa|cpm|ctr|spend|spent|cost per|perform\w*|compare|breakdown)\b/i.test(String(m || ""));

/**
 * One turn of a launch conversation. -> null when the message is not about the launch (the caller answers it normally and the draft is dropped), or
 * { text, pending, item?, done? }. `lookup`: no launch is being set up; the message only mentions audiences, so only a question about them is answered.
 */
export async function runLaunchTurn({ message, draft, history, token, accountId, currency, today, signal, bill, lookup = false }) {
  const env = { token, accountId, currency, cache: {} };
  // The summary was shown: a plain yes runs it, a plain no drops it (no model needed).
  if (draft?.ask === "confirm" && draft.plan) {
    if (NO.test(message)) return { text: "Cancelled. Nothing was created.", pending: null };
    if (YES.test(message) && message.trim().split(/\s+/).length <= 6) {
      const out = await executePlan({ token, accountId, plan: draft.plan, currency });
      return { text: out.ok ? out.done : out.error, pending: null, memo: out.ok ? `created a paused campaign from the plan the person confirmed: ${out.campaignId}` : undefined };
    }
  }
  // A change to an existing ad set's audiences was shown: yes makes it, no drops it.
  if (draft?.intent === "adset_audience" && draft.ask === "confirm" && draft.spec) {
    if (NO.test(message)) return { text: "Cancelled. Nothing was changed.", pending: null };
    if (YES.test(message) && message.trim().split(/\s+/).length <= 6) {
      const out = await runEdit({ token, accountId, spec: draft.spec });
      return { text: out.ok ? out.done : out.error, pending: null, memo: out.ok ? "changed the audiences of an ad set the person confirmed" : undefined };
    }
  }
  const current = draft?.plan ? cleanPlan(draft.plan) : cleanPlan({});
  const audiences = await fetchAudiences(env);
  const seenNames = new Set();
  const table = audiences.filter((a) => { const k = a.name.trim().toLowerCase(); return seenNames.has(k) ? false : (seenNames.add(k), true); }).slice(0, 120).map((a) => `${a.name.slice(0, 60)} | ${TYPE_WORDS[a.subtype] || a.subtype} | ${sizeText(a)}`).join("\n");
  let obj = null;
  try {
    const recent = (history || []).slice(-4).map((h) => `${h.role}: ${String(h.content).slice(0, h.role === "assistant" ? 1600 : 500)}`).join("\n");
    const r = await chatJson({
      model: CHAT_MODEL.id, maxTokens: 1800, temperature: 0, signal, timeoutMs: 55000, fast: true,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Today: ${today}. Account currency: ${currency}.\nACCOUNT AUDIENCES (name | type | size):\n${table || "(none found)"}\nRECENT MESSAGES:\n${recent || "(none)"}\nCURRENT PLAN: ${JSON.stringify(current)}\nSUMMARY JUST SHOWN: ${draft?.ask === "confirm" ? "yes" : "no"}\nNEW MESSAGE: ${message}` }],
    }, bill);
    obj = r.obj;
  } catch (e) { if (e?.name === "Cancelled") throw e; obj = null; }
  if (obj?.talk === "edit_adset") {
    const p = await proposeEdit({ token, accountId, edit: obj.edit });
    if (!p.spec) return { text: p.text, pending: draft || { intent: "audience_chat" } };
    const item = { priority: "high", title: `Change the audiences of ${p.summary.adset.name}`, why: "You asked for this change.", how: "Updates the ad set's custom audiences.", expected: "", where: "", do: { kind: "adset_audience", spec: p.spec }, ask: false };
    return { text: p.text, pending: { intent: "adset_audience", ask: "confirm", spec: p.spec }, item, memo: `proposed changing the audiences of ad set ${p.summary.adset.name}; waiting for the person to confirm` };
  }
  if (lookup) {
    // not in a launch conversation: only an answer about the audiences, everything else goes to the normal chat
    // Only an explicit "this is not about audiences" goes to the normal chat (which cannot see audiences and would guess). Otherwise the audiences are shown: the model's
    // choice when it made one, and the plain list when it was slow or gave none.
    if (obj?.talk === "unrelated") return null;
    const chosen = obj?.talk === "show" ? showAudiences(obj.show, audiences) : null;
    if (chosen) return { text: chosen, pending: { intent: "audience_chat" } };
    const plain = showAudiences({ names: audiences.map((a) => a.name) }, audiences);
    return plain ? { text: `${obj ? "I could not narrow that down, so here" : "The assistant was slow, so here"} is the plain list (first 30 of ${audiences.length}). Ask for a type or a word in the name to narrow it:\n\n${plain}`, pending: { intent: "audience_chat" } } : null;
  }
  if (!obj) return { text: "I could not read that as a campaign plan. Tell me what to launch, for example: \"launch a sales campaign with 3 ad sets on custom audiences, ABO, ₹500 a day each\".", pending: draft || null };
  if (obj.talk === "show") {
    const text = showAudiences(obj.show, audiences);
    if (text) return { text, pending: draft || null };
    return { text: `I could not match that to an audience in this account. It has ${audiences.length} custom audiences: ask me for a type (lookalikes, website visitors, customer lists), the biggest ones, or a word in the name.`, pending: draft || null };
  }
  if (obj.talk === "unrelated" && !launchFromText(message)) return null;
  if (obj.talk === "cancel") return { text: "Cancelled. Nothing was created.", pending: null };
  if (obj.talk === "confirm" && draft?.ask === "confirm" && draft.plan) {
    const out = await executePlan({ token, accountId, plan: draft.plan, currency });
    return { text: out.ok ? out.done : out.error, pending: null, memo: out.ok ? `created a paused campaign from the plan the person confirmed: ${out.campaignId}` : undefined };
  }
  const reviewed = await reviewPlan(obj.plan, env);
  const keep = cleanPlan(obj.plan); // what the person said, not the defaults the review filled in (those would stick and block later changes: a new campaign name must rename the ad sets too)
  const notes = reviewed.notes.length ? `\n\n${reviewed.notes.map((n) => `- ${n}`).join("\n")}` : "";
  if (!reviewed.ready) {
    const have = reviewed.plan.campaign.objective || reviewed.plan.adsets.length ? "To set this up I still need:" : "Sure. To set this up I need:";
    return { text: `${have}\n\n${reviewed.questions.map((q) => `- ${q}`).join("\n")}${notes}`, pending: { intent: "launch_campaign", ask: "details", plan: keep } };
  }
  const summary = describePlan(reviewed.plan, currency);
  const text = `Here is what I will create. Nothing is made until you confirm:\n\n${summary}${notes}\n\nReply **yes** to create it, or tell me what to change.`;
  const item = { priority: "high", title: `Create the campaign "${reviewed.plan.campaign.name}"`, why: "You asked for this campaign.", how: "Creates it paused.", expected: "", where: "", do: { kind: "launch", plan: keep }, ask: false };
  return { text, pending: { intent: "launch_campaign", ask: "confirm", plan: keep }, item, memo: `proposed a campaign launch (${reviewed.plan.adsets.length} ad sets); waiting for the person to confirm` };
}
