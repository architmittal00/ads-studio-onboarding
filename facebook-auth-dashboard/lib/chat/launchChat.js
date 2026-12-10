import { chatJson } from "./llm";
import { CHAT_MODEL } from "./models";
import { listAudiences } from "../audienceManager";
import { cleanPlan, describePlan, executePlan, reviewPlan } from "./launchPlan";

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

/** "which custom audiences can I use?", "show audiences with purchasers": answered from the account, in the middle of setting a campaign up. */
const LIST_AUDIENCES = /\b(share|show|list|see|give|tell|what|which|available|options?)\b[^?.!]*\b(custom )?audiences?\b/i;
const KIND = { WEBSITE: "website visitors", ENGAGEMENT: "engagement", LOOKALIKE: "lookalike", CUSTOM: "customer list", IG_BUSINESS: "Instagram", CLAIM: "catalog" };
export async function audienceAnswer(message, { token, accountId }) {
  const all = await listAudiences(accountId, token).catch(() => []);
  if (!all.length) return "I could not read the custom audiences of this ad account just now. Try again in a moment, or tell me an audience name.";
  const filter = (message.match(/\b(?:with|containing|named|called|like|matching|for)\s+["“']?([\w][\w .|%()+-]{1,40})["”']?\s*$/i) || [])[1];
  const words = filter ? filter.toLowerCase().split(/\s+/).filter((w) => w.length > 2) : [];
  const hits = (words.length ? all.filter((a) => words.every((w) => a.name.toLowerCase().includes(w))) : all);
  const seen = new Set(); const uniq = hits.filter((a) => { const k = a.name.toLowerCase(); return seen.has(k) ? false : (seen.add(k), true); });
  const shown = uniq.slice(0, 30);
  const lines = shown.map((a) => `- ${a.name} (${KIND[a.subtype] || String(a.subtype || "audience").toLowerCase()})`);
  return `${words.length ? `${uniq.length} audience${uniq.length === 1 ? "" : "s"} with "${filter}"` : `This ad account has ${uniq.length} custom audiences`}${uniq.length > shown.length ? `, here are the first ${shown.length}` : ""}:\n\n${lines.join("\n") || "- none"}\n\nTell me which one each ad set should use, or say "broad" / "Advantage+" for no custom audience. To narrow the list, ask for example "show audiences with purchasers".`;
}

/** The account's audiences asked for as a list, in any conversation (not their performance: that is a reporting question). */
const PERFORMANCE_WORDS = /\b(spend|spent|roas|cpa|cpm|ctr|cost|perform\w*|purchases?|results?|best|worst|top|bottom|compare|breakdown|campaigns?|ad ?sets?|ads|lookalike (size|large)|large enough)\b/i;
export const audienceListFromText = (m) => { const q = String(m || ""); return LIST_AUDIENCES.test(q) && !PERFORMANCE_WORDS.test(q.replace(/custom audiences?/gi, "")) && !/\bhow (do|to|can)\b/i.test(q); };

const SYSTEM = `You turn a conversation into a plan for a Meta (Facebook / Instagram) ad campaign. Reply with ONLY JSON: {"talk": "plan" | "confirm" | "cancel" | "unrelated", "plan": {...}}.
- "plan": the person describes or changes the campaign. Return the COMPLETE plan: keep everything from CURRENT PLAN unless the person changed it. Fill only what they said or clearly implied; leave the rest null (never invent names, audiences, budgets or goals).
- "confirm": they agree to the summary that was just shown. "cancel": they drop it. "unrelated": the message is not about launching this campaign (a question about performance, another topic).
Plan shape: {"campaign": {"name": string|null, "objective": "SALES"|"TRAFFIC"|"AWARENESS"|null, "budget_mode": "ABO"|"CBO"|null, "budget_period": "DAILY"|"LIFETIME"|null, "budget_amount": number|null},
"adsets": [{"name": string|null, "audience": {"kind": "custom"|"interests"|"broad"|"advantage_plus"|null, "names": [custom audience names or interest words, exactly as the person said them], "exclude": [custom audience names to exclude]}, "countries": [ISO codes] , "age_min": number|null, "age_max": number|null, "gender": "all"|"male"|"female"|null, "goal": "purchases"|"add_to_cart"|"initiate_checkout"|"landing_page_views"|"link_clicks"|"reach"|"impressions"|null, "budget_amount": number|null, "pixel": string|null}],
"ads": [{"name": string|null, "copy_from_ad": "name of an existing ad whose creative is reused"}], "unsupported": [things they asked for that this plan shape cannot hold: lead forms, app installs, engagement goals, manual placements, schedules, special ad categories]}
Rules: ABO = the budget is on each ad set (budget_amount on every ad set); CBO = one campaign budget (campaign.budget_amount). "CPO" or "Advantage+ campaign budget" means CBO. Budgets are in the account currency, as plain numbers; a budget without "lifetime" is DAILY. "N ad sets" means N entries in adsets (copy the shared settings into each); "same budget for all" means the same amount on each. A named custom audience (or lookalike) goes in audience.names with kind "custom". Countries default to nothing (the code uses India). The message may be dictated by voice: "ambience" / "ambiance" usually means campaign, "adsense" / "ad sense" means ad set; read it that way. "Paused" / "in paused state" is how the campaign is to be created (it always is), not a request to pause something. "Test" in a name is part of the name.`;

/**
 * One turn of a launch conversation. -> null when the message is not about the launch (the caller answers it normally and the draft is dropped), or
 * { text, pending, item?, done? }.
 */
export async function runLaunchTurn({ message, draft, history, token, accountId, currency, today, signal, bill }) {
  const env = { token, accountId, currency, cache: {} };
  // The summary was shown: a plain yes runs it, a plain no drops it (no model needed).
  if (draft?.ask === "confirm" && draft.plan) {
    if (NO.test(message)) return { text: "Cancelled. Nothing was created.", pending: null };
    if (YES.test(message) && message.trim().split(/\s+/).length <= 6) {
      const out = await executePlan({ token, accountId, plan: draft.plan, currency });
      return { text: out.ok ? out.done : out.error, pending: null, memo: out.ok ? `created a paused campaign from the plan the person confirmed: ${out.campaignId}` : undefined };
    }
  }
  // A question about what audiences exist is answered from the account, and the draft stays as it is.
  if (draft && LIST_AUDIENCES.test(message) && !/\b(use|using|target|each|every|ad ?set)\b.*\b(budget|\d{3,})/i.test(message)) return { text: await audienceAnswer(message, { token, accountId }), pending: draft };
  const current = draft?.plan ? cleanPlan(draft.plan) : cleanPlan({});
  let obj = null;
  try {
    const recent = (history || []).slice(-4).map((h) => `${h.role}: ${String(h.content).slice(0, 400)}`).join("\n");
    const r = await chatJson({
      model: CHAT_MODEL.id, maxTokens: 1800, temperature: 0, signal, timeoutMs: 40000,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Today: ${today}. Account currency: ${currency}.\nRECENT MESSAGES:\n${recent || "(none)"}\nCURRENT PLAN: ${JSON.stringify(current)}\nSUMMARY JUST SHOWN: ${draft?.ask === "confirm" ? "yes" : "no"}\nNEW MESSAGE: ${message}` }],
    }, bill);
    obj = r.obj;
  } catch (e) { if (e?.name === "Cancelled") throw e; obj = null; }
  if (!obj) return { text: "I could not read that as a campaign plan. Tell me what to launch, for example: \"launch a sales campaign with 3 ad sets on custom audiences, ABO, ₹500 a day each\".", pending: draft || null };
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
