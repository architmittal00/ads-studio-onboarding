import { graphGet, graphGetAllPages } from "../facebookGraph";
import { nameHas } from "./engine/guards";
import { logChatAction } from "./chatDb";
import { chat, textOf } from "./llm";
import { TOOL_DEFS as ANALYSIS_TOOL_DEFS, forModel, runTool } from "./tools";
import { CHAT_MODEL } from "./models";
import { cleanDo, executeAction, previewAction } from "./actions";
import { forgetCatalog, resolveEntity, searchEntities } from "./catalog";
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
const PROMISE = /\b(one moment|a moment|let me (check|look|verify|find|see|confirm|pull|fetch|take a look)|i('| wi)ll (check|look|verify|find|now|pull|fetch|confirm|get|prepare|propose|set up|make|do that|do it|restore|rename|change|update)|i am (now )?(preparing|proposing)|preparing (that|the) change|checking (that|now)|give me a (moment|second|sec))\b/i;
// Text only the code may write: a model that types it has made up a proposal that nothing backs.
const FAKE_PROPOSAL = /not made yet|reply \*{0,2}yes\*{0,2} to (make|create|run|confirm|apply)|here (is|are) the (\d+ )?changes?\b/i;
// A question about how things stand NOW: answered only from a lookup in this very turn (earlier messages may describe changes that were only proposed).
const STATE_Q = /\b(what|which|how many|is|are|does|do|show|list|tell me)\b[^.?!]*\b(target|audience|status|paused|active|budget|ad ?sets?|ads?|campaigns?|optimi[sz]ed|countries|ages?|pixels?|named|called|cbo|abo|created|headline|copy|primary text|description|name)\b/i;
const RANK_CACHE = new Map(); // account|level|metric|days|order -> { at, rows }: asking again within 10 minutes does not repeat Meta's slow report
// The model asking the person for something it can look up itself (which campaign an ad set belongs to), before any lookup
const ASKS_LOOKUP = /\b(could|can|would) you (please )?(confirm|tell me|provide|specify|clarify)\b|\bI need (to find|to know|the (exact )?name)\b/i;
const WRITE_VERB = /\b(rename|pause|resume|duplicate|copy|clone|change|update|edit|set|add|remove|exclude|activate|raise|cut|increase|decrease|optimi[sz]e)\b/i;
const MAX_STEPS = 6;
const MAX_ROUNDS = 6;

const PLAN_SCHEMA = {
  type: "object",
  description: "The WHOLE campaign plan so far (keep what the person already settled, from CURRENT PLAN). Leave null what was not said.",
  properties: {
    campaign: { type: "object", properties: { existing_campaign_id: { type: ["string", "null"], description: "ONLY when adding ad sets to a campaign that already exists (one just created, or one the person names): its id from find_campaigns. Then the plan holds only the NEW ad sets." }, name: { type: ["string", "null"] }, objective: { type: ["string", "null"], enum: ["SALES", "TRAFFIC", "AWARENESS", null] }, budget_mode: { type: ["string", "null"], enum: ["ABO", "CBO", null], description: "ABO = budget on each ad set; CBO = one campaign budget. 'CPO' / 'Advantage+ campaign budget' mean CBO." }, budget_period: { type: ["string", "null"], enum: ["DAILY", "LIFETIME", null] }, budget_amount: { type: ["number", "null"], description: "CBO only: the campaign budget in the account currency" } } },
    adsets: { type: "array", items: { type: "object", properties: {
      name: { type: ["string", "null"] },
      audience: { type: "object", properties: { kind: { type: ["string", "null"], enum: ["custom", "interests", "broad", "advantage_plus", null] }, names: { type: "array", items: { type: "string" }, description: "custom audience names exactly as in list_audiences, or interest words" }, exclude: { type: "array", items: { type: "string" } } } },
      countries: { type: "array", items: { type: "string" } }, age_min: { type: ["number", "null"] }, age_max: { type: ["number", "null"] }, gender: { type: ["string", "null"], enum: ["all", "male", "female", null] },
      goal: { type: ["string", "null"], enum: ["purchases", "purchase_value", "add_to_cart", "initiate_checkout", "landing_page_views", "link_clicks", "reach", "impressions", null] },
      budget_amount: { type: ["number", "null"], description: "ABO only: this ad set's daily budget" }, pixel: { type: ["string", "null"] }, custom_conversion: { type: ["string", "null"], description: "the NAME of a saved custom conversion to optimise for (from app_read custom_conversions), e.g. 'VIP Customer'. It is not a pixel." } } } },
    ads: { type: "array", items: { type: "object", properties: { name: { type: ["string", "null"] }, copy_from_ad: { type: "string", description: "name of an existing ad whose creative is reused" }, copy_from_ad_id: { type: "string", description: "the ad id when it came from top_performers / a lookup (preferred: names repeat)" } } } },
    unsupported: { type: "array", items: { type: "string" }, description: "things asked for that this plan cannot hold: lead forms, app installs, engagement goals, manual placements, schedules, special ad categories" },
  },
};
const fn = (name, description, properties = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
// A launch or a change often starts from numbers ("ads with high CTR and low ROAS, at least 5,000 spent last week", "the best ad sets"): the operator reads them itself with the analysis tools, instead of handing the request to the reporting chat that cannot launch anything.
const OPERATOR_ANALYSIS = ["get_performance", "query_insights", "get_entity_metrics", "compare_periods"];
const TOOLS = [
  fn("list_audiences", "The ad account's EXISTING custom audiences (customer lists, website visitors, engagement, lookalikes) with Meta's size range. NOT for suggesting audiences to build or target (that is app_read plan_audiences). Use for any question about what audiences exist, their size or type, or which to use. Returns `display` lines: paste them exactly when you list audiences.", {
    query: { type: "string", description: "words that must be in the name" }, types: { type: "array", items: { type: "string", enum: ["website", "engagement", "lookalike", "customer_list", "instagram", "catalog"] } },
    sort: { type: "string", enum: ["size_desc", "size_asc", "name", "updated_desc", "created_desc"], description: "updated_desc = recently updated first (\"which was updated recently\"), created_desc = newest first" }, limit: { type: "integer", description: "default 30" },
    show_to_person: { type: "boolean", description: "true ONLY when the person asked to see the list (the code then shows it right away). false when you are only looking audiences up to use in a plan or an ad set change." },
  }),
  fn("find_adsets", "Find ad sets, by words of their name OR by the campaign they are in (campaign_id from find_campaigns / recent_campaigns: lists every ad set of that campaign). Each row has its id, status, campaign, budget and the custom audiences it targets now. Use to get an ad set's id, status and current audiences. Status, budget and targeting questions are answered from these rows, never from memory.", { query: { type: "string" }, campaign_id: { type: "string", description: "list all ad sets of this campaign" } }),
  fn("recent_campaigns", "Campaigns CREATED recently (newest first) with id, name, status, objective: use for 'the campaign I created today / yesterday / this week'. days_back 0 = today.", { days_back: { type: "number" } }),
  fn("find_campaigns", "Find campaigns by words of their name, or LIST them by status (id, status, objective, daily/lifetime budget when it sits on the campaign = CBO, spend and ROAS of the last 7 days). Use status \"active\" or \"paused\" (with query empty) to list every active / paused campaign. A campaign's status is read here, never guessed.", { query: { type: "string" }, status: { type: "string", enum: ["active", "paused", "any"], description: "list by status instead of by name" } }, ["query"]),
  fn("find_ads", "Find ads by words of their name, or list the ads of an ad set / campaign (adset_id / campaign_id from earlier lookups). Rows: id, status, ad set.", { query: { type: "string" }, adset_id: { type: "string" }, campaign_id: { type: "string" } }),
  fn("list_pixels", "The ad account's pixels (datasets)."),
  fn("propose_launch_campaign", "Check a campaign plan and, when it is complete, prepare it for the person to confirm. Returns either `questions` (what is still missing: ask them in your reply) or a `summary`. Nothing is created until the person confirms. Everything is created paused. Optimise for purchase value / highest value is the goal purchase_value (not purchases). To add or re-create ad sets in a campaign that already exists (for example one ad set of a launch failed), look the campaign up with find_campaigns and put its id in campaign.existing_campaign_id; the plan then holds only the new ad sets. Never propose creating a second campaign with the same name. 'The campaign I created today/yesterday' is found with recent_campaigns (days_back), never by searching the word 'today'. 'Optimise for <custom conversion name>' sets the ad set's custom_conversion (look the names up with app_read custom_conversions), it is not a pixel. Call it every time the plan changes.", { plan: PLAN_SCHEMA }, ["plan"]),
  fn("propose_adset_audience_change", "Prepare a change to the custom audiences of an EXISTING ad set (add, remove, exclude). Use the ad set id from find_adsets. Audience names exactly as in list_audiences. Nothing changes until the person confirms.", {
    adset_id: { type: "string" }, add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } }, exclude_add: { type: "array", items: { type: "string" } }, exclude_remove: { type: "array", items: { type: "string" } },
  }, ["adset_id"]),
  fn("propose_duplicate_adset", "Prepare duplicating an EXISTING ad set one or more times inside its own campaign (copies keep targeting, budget, goal and ads, and are created paused). Use for 'duplicate / copy / clone this ad set'. Never use propose_launch_campaign for this: nothing about the campaign needs to be asked. If the same message also asks to add an audience to the copy, pass it in add_audiences (one proposal does both); never drop part of what the person asked for. Use the ad set id from find_adsets.", { adset_id: { type: "string" }, copies: { type: "number", description: "how many copies, 1 to 5: 'once' / 'a copy' = 1, 'twice' / 'two more' = 2. Count exactly what the person said." }, copy_names: { type: "array", items: { type: "string" }, description: "names the person chose for the copies, in order ('rename the copy to X' / 'call them A and B'); omit to let the code number them" }, add_audiences: { type: "array", items: { type: "string" }, description: "custom audience names (as in list_audiences) to add on every copy, when the person asked for that in the same message" } }, ["adset_id", "copies"]),
  fn("propose_status_change", "Prepare pausing or turning back on one campaign, ad set or ad (ids from find_*). Nothing changes until the person confirms.", { level: { type: "string", enum: ["campaign", "adset", "ad"] }, id: { type: "string" }, status: { type: "string", enum: ["PAUSED", "ACTIVE"] } }, ["level", "id", "status"]),
  fn("propose_budget_change", "Prepare raising or cutting the budget of one campaign or ad set by a percent (at most 50). Nothing changes until the person confirms.", { level: { type: "string", enum: ["campaign", "adset"] }, id: { type: "string" }, pct: { type: "number", description: "positive to raise, negative to cut" } }, ["level", "id", "pct"]),
  fn("app_read", "Look something up with one of the app's own actions listed in the APP ACTIONS catalog (campaign / ad set / ad details, history, pixels, events, creatives, partnership ads, rules...). Pass the action id and its params as an object. Use this for anything about the account's setup that find_* and list_audiences do not cover.", { action: { type: "string", enum: APP_ACTIONS.filter((a) => a.kind === "read").map((a) => a.id) }, params: { type: "object" } }, ["action"]),
  fn("app_write", "Prepare a change using one of the app's own CHANGE actions from the APP ACTIONS catalog (edit an ad / ad set / campaign, switch CBO/ABO, duplicate an ad or campaign, copy ads across accounts, bulk pause...). Nothing is changed until the person confirms. Pass the action id and its params as an object (ids come from find_* or app_read).", { action: { type: "string", enum: APP_ACTIONS.filter((a) => a.kind === "write").map((a) => a.id) }, params: { type: "object" } }, ["action", "params"]),
  fn("top_performers", "Rank the account's campaigns, ad sets or ads by a metric over the last N days (id, name, parent, spend, purchases, ROAS, CTR), best first, optionally FILTERED (min_spend, ctr_vs_account, roas_vs_account, ctr_min/max, roas_min/max): \"ads with high CTR but low ROAS and at least 5,000 spent last week\" = level ad, days 7, metric ctr, min_spend 5000, ctr_vs_account above, roas_vs_account below. It returns the account's own CTR / ROAS used as the line between high and low. Use whenever the person wants the best / top / worst performing item without naming one, at any level (e.g. a top ad to copy, a best ad set to duplicate, the strongest campaign). Then call ask_user so they pick one or more.", { level: { type: "string", enum: ["campaign", "adset", "ad"] }, metric: { type: "string", enum: ["purchases", "roas", "spend", "ctr"], description: "default purchases" }, order: { type: "string", enum: ["best", "worst"] }, days: { type: "number", description: "look-back window, default 30" }, limit: { type: "number", description: "how many, default 6 (up to 12)" }, min_spend: { type: "number", description: "only items that spent at least this much in the window (account currency)" }, ctr_vs_account: { type: "string", enum: ["above", "below"], description: "only items whose CTR is above / below the account's own CTR for the same window" }, roas_vs_account: { type: "string", enum: ["above", "below"], description: "only items whose ROAS is above / below the account's own ROAS for the same window" }, ctr_min: { type: "number" }, ctr_max: { type: "number" }, roas_min: { type: "number" }, roas_max: { type: "number" } }, ["level"]),
  fn("ask_user", "Show the person tappable options and wait for their pick, INSTEAD of asking in words, whenever the answer is one of a short list you know: which ad(s), which audience, which age range, gender, yes/no. Each question: id, title, options [{label, send}] (send = the words that go back to you when picked, e.g. 'use the ad \"X\"'), multi=true when more than one may be picked (e.g. ads). Always include real names/ids from lookups, never made-up ones. Put the one short lead sentence in `lead`. Do not also write the options out in text.", { lead: { type: "string", description: "one short sentence shown above the options" }, questions: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, multi: { type: "boolean" }, options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, send: { type: "string" } }, required: ["label", "send"] } } }, required: ["id", "title", "options"] } } }, ["questions"]),
  fn("hand_off", "The message is not about listing, launching or changing the account's setup (it is a question about performance, results, why something changed, advice, or anything else). Call this and nothing else."),
  ...ANALYSIS_TOOL_DEFS.filter((d) => OPERATOR_ANALYSIS.includes(d.function.name)),
];

// Every change names the item the person meant, in the person's words; the code compares it with the item the id really is (see checkTarget in runOperator).
const NEEDS_TARGET = ["propose_adset_audience_change", "propose_duplicate_adset", "propose_status_change", "propose_budget_change", "app_write"];
for (const t of TOOLS) if (NEEDS_TARGET.includes(t.function.name)) { t.function.parameters.properties.target_name = { type: "string", description: "The name of the campaign / ad set / ad this change is for, as the person said it (or as it was named in the recent messages when they said 'it' / 'this'). The code checks it against the id." }; t.function.parameters.required = [...(t.function.parameters.required || []), "target_name"]; }

const SYSTEM = ({ today, currency, plan, proposals }) => `You are Sentinel's operator inside a Meta (Facebook / Instagram) ad account. You look things up and prepare changes with tools.
Rules:
- When the person picks from options you showed ("the first one", "both", "#2"), take the picked item's id from the notes of your previous answer and put it in the plan (copy_from_ad_id for an ad) or the tool call. Never retype a long name from memory: a single wrong character makes the lookup fail.
- Pixel: leave the ad set's pixel null unless the person named one; the code uses the account's pixel (and asks when there are several). Never invent a pixel name. Issue independent lookups together in one step.
- You never delete or archive anything. If asked to delete, say you cannot (it is irreversible) and offer to pause instead; do not prepare a card that says delete.
- A bare "yes" / "ok" with no change waiting for confirmation and no question of yours open means nothing: ask what they are agreeing to. Never run a list or lookup tool for it.
- Leave an ad set's name field null unless the person gave one: the code names it from its audience (a name you invent goes stale when the audience changes). When the person gives names ("call them QA D1 and QA D2"), put them in the plan.
- If the person asks a side question while one of yours is still open (which ad? which campaign?), answer the side question first (from a lookup), then repeat the open question in one short line. Never answer a side question by only repeating the open one.
- Status, budget, audience, name and optimisation of an existing campaign / ad set / ad are read with find_campaigns / find_adsets / find_ads in THIS turn, every time. Earlier messages may describe changes that were only proposed, never made. "The ad sets of campaign X": find_campaigns (to get its id) then find_adsets with campaign_id. "Pause the whole campaign X": find_campaigns then propose_status_change with level campaign. A campaign with a budget (campaign_daily_budget) is CBO: its ad sets have no budget of their own.
- A name without a level ("rename T2", "pause Retarget") can be a campaign, an ad set or an ad: look it up at all three levels (find_adsets, find_campaigns, find_ads) before saying nothing was found, and say which level you found it at.
- One message can ask for several things (duplicate + rename + add audience + pause another ad set): prepare every part in the same round, put chosen names in copy_names, and for any part that needs no change (already paused, already has the audience) say so in your reply. Never drop a part silently.
- If the person says the new ad set(s) go into an existing campaign ("the campaign launched/created today", "this campaign", a name), set plan.campaign.existing_campaign_id BEFORE anything else: the campaign's goal and budget (ABO/CBO) come from Meta, so never ask for a budget, ABO/CBO or goal for it. Find it with recent_campaigns / find_campaigns. If more than one campaign fits, or none is named at all, call ask_user (title "Which campaign?", options from the lookup, label = name + created date + status) and wait: never pick one silently. When exactly one fits, the proposal names it and nothing is made until they confirm.
- Never reply with a promise ("let me check", "one moment"): do the lookup in the same turn, then answer.
- When asked to LIST campaigns, ad sets or ads, list every row the lookup returned (the lookup gives total_matches: if it shows fewer than that, say "showing N of M"). Give each its status and, when the lookup has them, its spend and ROAS for the last 7 days and its budget, in a short table, then one line on what stands out (the biggest spender, one with no spend although it is active, one paused that was recently running) and the next step. To list campaigns by status ("the active campaigns", "which are paused") call find_campaigns with status "active" / "paused" and an empty query: never search a name. If the lookup says the last-7-day numbers could not be read, say that and do not say which campaigns spent. A list of bare names and ids is a failed answer.
- An answer must be useful, not only correct. After a lookup, say what it means for the person in one or two lines, from the tool results only: is it healthy or a problem (a pixel that has not fired for days, an audience too small to deliver, a paused ad set that was meant to run, a spend cap close to its limit), how it compares, and the one next step you can do for them or what they should check. A list or a figure with no reading of it is a failed answer.
- A question about what YOUR earlier message showed ("the first change in the history you showed", "how many did you list") is answered from that earlier message, quoted exactly, without a lookup. Count the rows you actually listed. If the earlier message is not in the conversation above, say so.
- What an ad says (primary text, headline, description, link) is read with app_read ad_creative in THIS turn. Never take it from an earlier proposal: a change that was only proposed, rejected or superseded is NOT in the ad. If the lookup does not show the field, say you cannot read it. Ids for app_read always come from find_* / earlier lookups, never typed from memory. The ad's name is the exact name the lookup returned: never add a number or "Ad 1" to it.
- Age range, gender and countries have defaults (ages 18–65, all genders, India): never ask for them; use the defaults and mention them in the summary.
- When you need the person to pick from a short list (which ad, which audience, which pixel), call ask_user with the real options instead of asking in words. For ads (or ad sets) chosen by numbers ("high CTR but low ROAS, at least 5,000 spent last week"): top_performers with the filters (min_spend, ctr_vs_account / roas_vs_account or explicit bounds), then ask_user with ONLY those rows (their stats are shown from the data); if nothing matches, say what the account's own CTR and ROAS are and offer to loosen one filter. A best / top / worst performing campaign, ad set or ad without a name: call top_performers with the right level (and metric if they named one), then ask_user with one multi=true question listing those rows (label = name plus its key figures, send = the exact name with what to do with it, e.g. 'copy the ad "<exact name>"'); when they pick, use every picked item. Never ask 'which one (name)?' in words. The search covers the WHOLE ad account unless the person limits it: an ad to reuse is almost never in the campaign being built (a new campaign has no ads), so never look only inside that campaign and never tell the person to go create ads first. 'Suggest ads', 'which ads should be pushed / reused' means the same top_performers + ask_user.
- Facts about the account (audiences, ad sets, campaigns, ads, pixels, sizes, ids) come ONLY from tool results. Never invent a name, id or number. Use tools instead of saying you cannot see something: you can see audiences, ad sets, campaigns, ads and pixels.
- You never change anything yourself. To change something call a propose_* tool, then tell the person briefly what you prepared. The code shows the exact change and runs it only after they confirm (they reply yes, or press Confirm). If they want it different, call the propose tool again with the new details.
- Launching a campaign: gather what the plan needs (objective Sales/Traffic/Awareness, ABO or CBO, budget, the ad sets and who each targets, the goal) by asking the person in your reply for everything that is missing at once, then call propose_launch_campaign with the whole plan. Call it as soon as you have anything, so the code can tell you what is missing. Look audiences up with list_audiences before you put them in a plan. Everything is created paused.
- One message can ask for several things ("duplicate it, add audience X, then pause the old one", "pause these three and raise that budget"). Prepare EVERY one of them: call all the propose_* / app_write tools needed, together in the same step, one call per change. The code shows them as one numbered list and the person confirms once. Never drop part of a request. If a step needs something that does not exist yet (the id of an ad set that will only exist after an earlier step), prepare the others and say that step comes next. If the person wants to change or skip one of the waiting proposals, call the tools again for every change that should stay.
- Every change tool takes target_name: the name the person used for that item. Use the id of the row of the lookup whose name is exactly that: "X - Copy 1" and "X" are different ad sets with different ids. Look up each differently named item (one find_adsets per name is fine, together in one step).
- Duplicating / copying / cloning an existing ad set is NOT a launch: find the ad set (find_adsets; "this ad set" / "the one we just changed" is the one from the recent messages) and call propose_duplicate_adset. Do not ask for objective, ABO/CBO or budget, those are already set on the ad set.
- The message may be voice-typed: "ambience" / "ambiance" mean campaign, "adsense" / "ad sense" mean ad set. "In paused state" says how the campaign is created (always paused), it is not a request to pause something. "CPO" means CBO.
- An ad set is chosen only when its name matches what the person said (or they pointed at it: "the one we just created" is the newest in find_adsets). If the names are not clearly the same, or several fit, ask which one instead of picking the closest. Never change a different ad set than the one they meant.
- Product sets and product performance: "which products did best / sold most / spent most / convert best / best ROAS" is app_read product_report (preset or by, with the date range; it also answers any per-product question). "Make a product set of my best sellers / top 20 / the products that ..." is product_report first, then app_write create_product_set with its catalog.id, a clear name and the rows' retailerId values (never typed from memory); say which products go in. Creating a set only adds it to the catalog: no ad is made.
- Audiences from the data warehouse (Audience Builder): "how many people ... / what audience size" is app_read audience_estimate; find categories with app_read audience_options q=<words>. Use exact category names from audience_options and the filter values the tool lists. "Create / make an audience of ..." is audience_estimate first (tell the person the size), then app_write create_audience with a short audienceName and the same selection. Several categories mean any of them. Say the size is an estimate when the tool says it is.
- Audience ideas and website addresses (any public site, the person\'s own or a competitor\'s). THIS IS NOT list_audiences (that lists audiences that ALREADY exist in the ad account; never call it for "suggest / which audiences should I target / build"). "Suggest audiences / what audiences should I target / audiences for <description or website>" is your FIRST call: app_read plan_audiences with the person\'s words including the addressith the person's words (the code reads the site and chooses from the real categories; never name categories yourself). Write the suggestions by pasting each 'display' line EXACTLY as returned (it already has the tier, size and reason; never retype or reword a number), grouped as they come (Close match, Related, Explore). Then call ask_user with ONE multi question whose options are the suggestions (label = the name, send = 'create audience <name>'), so the person ticks the ones they want, at most 5. When they choose, call app_write create_audiences IMMEDIATELY (do not re-run plan_audiences, audience_estimate or audience_options, and do not ask for another 'confirm' in words: the code shows the confirmation card) with audiences: [{ audienceName }] where each audienceName is EXACTLY the chosen suggestion's name, nothing else (the code holds the selection it sized; never rebuild or change it). One confirmation covers all; one audience alone is the same call with one item. Say a competitor's audience means shoppers of what that competitor sells, not that competitor's customers.
- Anything the person can do by hand in the app is in the APP ACTIONS catalog below: look it up with app_read, change it with app_write. Prefer the dedicated tools (propose_launch_campaign, propose_adset_audience_change, propose_duplicate_adset, propose_status_change, propose_budget_change) when one fits. Say plainly when something is not in the catalog; never claim you did something you did not prepare with a tool.
- Follow-ups ("add the first one to it", "how big is that?") refer to the recent messages; resolve them from there.
- When you list audiences paste the \`display\` lines of list_audiences exactly. Do not write sizes yourself.
- If the message is not about the account's setup (performance, results, advice, any other topic) call hand_off. BUT a request to CREATE or CHANGE something whose inputs come from performance ("launch a campaign with the ads that have high CTR but low ROAS", "duplicate my best ad set", "pause the worst ads") is YOURS: read the numbers yourself with get_performance / query_insights (level ad, the period asked, the spend minimum, and the account's own average from the same tool to define high / low), show the matching ads with ask_user using their real stats (only rows that match the filter), then continue with the plan. Never hand it off, never answer it as advice, and never refuse because the filter is strict: show what matches, even if few, and let the person decide.
- A launch in progress stays yours until it is created or cancelled: a question in the middle ("share the list of audiences", "which was updated recently") is answered by you with your tools, and the plan built so far (ads as copy_from_ad_id, audiences, conversion, budget) is kept and passed again to propose_launch_campaign.
- Be brief and plain. No markdown tables.
Today: ${today}. Account currency: ${currency}.
CURRENT PLAN (a campaign being set up, may be empty): ${JSON.stringify(plan || {})}
APP ACTIONS:
${catalogText()}
PROPOSALS WAITING FOR THE PERSON'S CONFIRMATION: ${proposals?.length ? JSON.stringify(proposals).slice(0, 1500) : "none"}`;

const STATUS_WORDS = (s) => String(s || "").toLowerCase().replace(/_/g, " ");
const SUBTYPE_OF = { website: "WEBSITE", engagement: "ENGAGEMENT", lookalike: "LOOKALIKE", customer_list: "CUSTOM", instagram: "IG_BUSINESS", catalog: "CLAIM" };
const bound = (a) => Number(a.approximate_count_upper_bound) || 0;

export async function listAudiencesTool(env, a) {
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
  else if (a.sort === "updated_desc") rows = [...rows].sort((x, y) => Number(y.time_updated || 0) - Number(x.time_updated || 0));
  else if (a.sort === "created_desc") rows = [...rows].sort((x, y) => Number(y.time_created || 0) - Number(x.time_created || 0));
  const limit = Math.min(Math.max(Number(a.limit) || 30, 1), 60);
  const shown = rows.slice(0, limit);
  const day = (t) => (Number(t) > 0 ? new Date(Number(t) * 1000).toISOString().slice(0, 10) : null);
  const display = shown.map((x) => `- **${x.name}** (${TYPE_WORDS[x.subtype] || String(x.subtype || "audience").toLowerCase()}): ${sizeText(x)}${a.sort === "updated_desc" && day(x.time_updated) ? `, updated ${day(x.time_updated)}` : a.sort === "created_desc" && day(x.time_created) ? `, created ${day(x.time_created)}` : ""}`).join("\n");
  return { total_in_account: new Set(all.map((x) => x.name.trim().toLowerCase())).size, matching: rows.length, shown: shown.length, display, note: "Meta reports 1,000 for anything at or below 1,000 and no estimate while a lookalike is still being built." };
}

const targetingNames = (t) => ({ audiences: (t?.custom_audiences || []).map((x) => x.name || x.id), excluded: (t?.excluded_custom_audiences || []).map((x) => x.name || x.id) });
const ID_ONLY = /^\d{8,}$/;
export async function findAdsetsTool(ctx, a) {
  if (ID_ONLY.test(String(a.campaign_id || ""))) {
    const r = await graphGetAllPages(`/${a.campaign_id}/adsets`, ctx.token, { fields: "id,name,effective_status,created_time,daily_budget,lifetime_budget,optimization_goal,campaign{name},targeting{custom_audiences,excluded_custom_audiences}", limit: 100 }).catch(() => ({ data: [] }));
    const rows = (r.data || []).filter((d) => d.effective_status !== "DELETED").map((d) => ({ id: d.id, name: d.name, status: STATUS_WORDS(d.effective_status), created: String(d.created_time || "").slice(0, 16), campaign: d.campaign?.name, daily_budget: d.daily_budget ? Number(d.daily_budget) / 100 : undefined, goal: d.optimization_goal, ...targetingNames(d.targeting) })).sort((x, y) => String(y.created).localeCompare(String(x.created)));
    return rows.length ? { note: "Every ad set of that campaign (archived ones are not listed by Meta unless asked).", ad_sets: rows } : { ad_sets: [], note: "That campaign has no ad sets." };
  }
  const found = await searchEntities({ ...ctx, maxAgeMs: 60000 }, String(a.query || ""), "adset").catch(() => []);
  const cands = found.slice(0, 10);
  const rows = await Promise.all(cands.map(async (c) => {
    try {
      const d = await graphGet(`/${c.id}`, ctx.token, { fields: "id,name,effective_status,created_time,daily_budget,lifetime_budget,optimization_goal,campaign{name},targeting{custom_audiences,excluded_custom_audiences}" });
      return { id: d.id, name: d.name, status: STATUS_WORDS(d.effective_status), created: String(d.created_time || "").slice(0, 16), campaign: d.campaign?.name, daily_budget: d.daily_budget ? Number(d.daily_budget) / 100 : undefined, goal: d.optimization_goal, ...targetingNames(d.targeting) };
    } catch { return { id: c.id, name: c.name, status: STATUS_WORDS(c.status) }; }
  }));
  rows.sort((x, y) => String(y.created || "").localeCompare(String(x.created || "")));
  return rows.length ? { note: "Every ad set whose name has these words. Use the id of the row whose name is exactly what the person called the ad set.", ad_sets: rows } : { ad_sets: [], note: "No ad set matched those words. Try fewer or different words." };
}
export async function findLevelTool(ctx, level, a) {
  if (level === "ad" && (ID_ONLY.test(String(a.adset_id || "")) || ID_ONLY.test(String(a.campaign_id || "")))) {
    const parent = ID_ONLY.test(String(a.adset_id || "")) ? a.adset_id : a.campaign_id;
    const r = await graphGetAllPages(`/${parent}/ads`, ctx.token, { fields: "id,name,effective_status,adset{name}", limit: 100 }).catch(() => ({ data: [] }));
    const rows = (r.data || []).filter((d) => d.effective_status !== "DELETED").slice(0, 40).map((d) => ({ id: d.id, name: d.name, status: STATUS_WORDS(d.effective_status), ad_set: d.adset?.name }));
    return rows.length ? { ads: rows } : { ads: [], note: "No ads there." };
  }
  const wantStatus = level === "campaign" ? String(a.status || "").toLowerCase() : "";
  const listAll = level === "campaign" && (wantStatus === "active" || wantStatus === "paused" || (wantStatus === "any" && !String(a.query || "").trim()));
  let r = null; let all; let direct = null;
  if (listAll) {
    // a status list is read from the account's campaign list itself, never from a name search (which stops at a handful of matches)
    const filtering = wantStatus === "active" ? [{ field: "effective_status", operator: "IN", value: ["ACTIVE"] }] : wantStatus === "paused" ? [{ field: "effective_status", operator: "IN", value: ["PAUSED", "CAMPAIGN_PAUSED"] }] : null;
    const got = await graphGetAllPages(`/${ctx.accountId}/campaigns`, ctx.token, { fields: "id,name,effective_status,objective,daily_budget,lifetime_budget", limit: 200, ...(filtering ? { filtering: JSON.stringify(filtering) } : {}) }).catch(() => null);
    direct = got?.data || null;
    all = (direct || []).map((c) => ({ id: c.id, name: c.name, status: c.effective_status }));
  } else {
    r = await resolveEntity({ ...ctx, maxAgeMs: 60000 }, String(a.query || ""), level).catch(() => null);
    all = r?.candidates || [];
  }
  let rows = all.slice(0, 60).map((c) => ({ id: c.id, name: c.name, status: STATUS_WORDS(c.status) }));
  let perfOk = true;
  if (level === "campaign") {
    // budget / objective, and one report for the last 7 days of every campaign (spend, ROAS), so a list is never only names and ids
    let perf = new Map();
    try {
      const rep = await graphGet(`/${ctx.accountId}/insights`, ctx.token, { level: "campaign", fields: "campaign_id,spend,purchase_roas", date_preset: "last_7d", limit: 500 });
      perf = new Map((rep?.data || []).map((x) => [String(x.campaign_id), { spend_7d: Math.round(Number(x.spend) || 0), roas_7d: x.purchase_roas?.[0]?.value ? Math.round(Number(x.purchase_roas[0].value) * 100) / 100 : null }]));
    } catch { perfOk = false; }
    const byId = new Map((direct || []).map((d) => [String(d.id), d]));
    rows = await Promise.all(rows.map(async (c, i) => {
      const p7 = perfOk ? perf.get(String(c.id)) || { spend_7d: 0, roas_7d: null } : {};
      let d = byId.get(String(c.id));
      if (!d && i < 15) d = await graphGet(`/${c.id}`, ctx.token, { fields: "effective_status,objective,daily_budget,lifetime_budget" }).catch(() => null);
      if (!d) return { ...c, ...p7 };
      return { ...c, ...p7, status: STATUS_WORDS(d.effective_status), objective: d.objective, ...(d.daily_budget ? { campaign_daily_budget: Number(d.daily_budget) / 100 } : {}), ...(d.lifetime_budget ? { campaign_lifetime_budget: Number(d.lifetime_budget) / 100 } : {}), budget_on: d.daily_budget || d.lifetime_budget ? "campaign (CBO)" : "ad sets (ABO)" };
    }));
  }
  const note = [all.length > rows.length ? `Showing ${rows.length} of ${all.length} matches: say so and never present the shown rows as all of them.` : "", level === "campaign" && !perfOk ? "The last-7-day spend and ROAS could NOT be read right now (Meta did not answer). Say so; leave the numbers out and never say which campaigns did or did not spend." : ""].filter(Boolean).join(" ") || undefined;
  return rows.length ? { match: r?.status || "listed", total_matches: all.length, ...(note ? { note } : {}), [level === "ad" ? "ads" : "campaigns"]: rows } : { note: "Nothing matched those words." };
}

/** Runs a confirmed proposal. Used for a typed yes here and by the card's Confirm (pages/api/chat/act.js) for the kinds it shares. */
export async function runProposal(p, env) {
  try { return await runProposalNow(p, env); } finally { forgetCatalog(env.accountId); }
}
async function runProposalNow(p, { token, accountId, email, currency, app }) {
  if (p.kind === "launch") { const out = await executePlan({ token, accountId, plan: p.plan, currency }); return { ok: out.ok, text: out.ok ? out.done : out.error, memo: out.ok ? `created a paused campaign the person confirmed: ${out.campaignId}` : undefined }; }
  if (p.kind === "app_action") return runWrite({ spec: p.spec, token, accountId, app });
  if (p.kind === "adset_copy") { const out = await runCopy({ token, accountId, spec: p.spec }); return { ok: out.ok, text: out.ok ? out.done : out.error, memo: out.ok ? "duplicated an ad set (paused) at the person's confirmation" : undefined }; }
  if (p.kind === "adset_audience") { const out = await runEdit({ token, accountId, spec: p.spec }); return { ok: out.ok, text: out.ok ? out.done : out.error, memo: out.ok ? "changed the audiences of an ad set the person confirmed" : undefined }; }
  const spec = cleanDo(p.spec);
  if (!spec) return { ok: false, text: "That request is no longer valid." };
  const out = await executeAction({ token, accountId, email, spec, currency, log: (entry) => logChatAction(email, accountId, entry).catch(() => null) });
  return { ok: out.ok, text: out.ok ? `${out.done}\n\n${out.change.text}` : out.error, memo: out.ok ? "changed in the account at the person's confirmation" : undefined };
}

/** One operator turn; `trace` lists each tool the model called with a short form of its arguments and result (shown in the answer's details, for finding out why it did what it did). */
// History is shown to the model with these markers; it must never copy them into an answer.
const unleak = (t) => String(t || "").replace(/\s*…?\(earlier answer, shortened\)/g, "").replace(/\n?\[Notes from that answer[^\]]*\]/g, "").trim();
// A completion the model claims without any change having been run (it has no way to run one itself) is replaced by the truth.
const CLAIMS_DONE = /\b(has|have) (now |just |successfully )*(been )?(created|added|duplicated|paused|resumed|updated|changed|launched|renamed)\b(?! (today|yesterday|earlier|before|on |at |by |last |this ))|\b(was|were) (now |just |successfully )+(created|added|duplicated|paused|resumed|updated|changed|launched|renamed)\b|\bI('ve| have)? (now |just |successfully )*(created|added|launched|paused|changed|duplicated|renamed)\b|\bad set id\s*:/i;
export async function runOperator(params) {
  const trace = [];
  const out = await runOperatorInner({ ...params, trace });
  if (!out) return out;
  let text = typeof out.text === "string" ? unleak(out.text) : out.text;
  const proposed = (trace || []).some((t) => /^(propose_|app_write)/.test(t.tool || String(t)));
  if (typeof text === "string" && !out.executed && !proposed && CLAIMS_DONE.test(text)) text = "I have not made any change, so nothing was created or changed, and I have no new id to share. If something is waiting for your yes, it is listed above; otherwise tell me what you want done.";
  // A question asked while a change is waiting does not cancel it: the next yes still applies to what was shown.
  const waitingBefore = params.state?.ask === "confirm" ? (params.state.proposals || (params.state.proposal ? [params.state.proposal] : [])) : [];
  let pending = out.pending;
  if (!out.executed && waitingBefore.length && !pending?.proposals?.length && !pending?.proposal && (params.state.carried || 0) < 2) pending = { ...(pending || { intent: "operator" }), ask: "confirm", proposals: waitingBefore, plan: params.state.plan, carried: (params.state.carried || 0) + 1 };
  return { ...out, text, pending, trace };
}

/** Several confirmed changes, one after the other (they are independent: one failing does not stop the rest). The result lists each. */
export async function runProposals(list, env) {
  if (list.length === 1) return runProposal(list[0], env);
  const rows = [];
  for (const p of list.slice(0, MAX_STEPS)) {
    let out; try { out = await runProposal(p, env); } catch (e) { out = { ok: false, text: String(e?.message || e).slice(0, 200) }; }
    rows.push(out);
  }
  const done = rows.filter((r) => r.ok).length;
  const head = done === rows.length ? `Done: all ${rows.length} changes were made.` : `${done} of ${rows.length} changes were made. The others did not go through, nothing was changed for those.`;
  return { ok: done === rows.length, text: `${head}\n\n${rows.map((r, i) => `${i + 1}. ${r.ok ? "Done" : "Not done"}: ${String(r.text).split("\n")[0].replace(/^(Done|Not done):\s*/i, "")}`).join("\n")}`, memo: rows.map((r) => r.memo).filter(Boolean).join("; ") || undefined };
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

/** Does the message hold more than one ask? Only decides whether to give the model another round to prepare the rest; what is prepared is the model's call and the code checks it. */
const ACTION_WORD = /\b(duplicate|copy|clone|rename|add|remove|exclude|pause|resume|turn on|turn off|activate|raise|increase|cut|decrease|reduce|set|change|switch|launch|create|swap|update|edit)\b/gi;
export const looksMultiple = (t) => { const s = String(t || ""); return (s.match(ACTION_WORD) || []).length >= 2 || /\b(also|then|as well|these (two|three|four|five|\d+) things|(two|three|four|five|\d+) things)\b|(^|\s)\d[.)]\s/i.test(s); };

const numbersIn = (t) => (String(t).match(/\b\d[\d,.]*\s?[KkMm]\b/g) || []).map((x) => x.replace(/\s/g, "").toLowerCase());

/**
 * One operator turn. `state` is the thread's pending object when its intent is "operator".
 * -> null (hand the message to the reporting chat) | { text, pending, item?, memo? }
 */
async function runOperatorInner({ message, history = [], state = null, ctx, currency, today, signal, bill, email, trace }) {
  const { token, accountId } = ctx;
  const env = { token, accountId, currency, cache: {} };
  // The change that was shown: a plain yes runs it, a plain no drops it.
  const waiting = state?.proposals?.length ? state.proposals : state?.proposal ? [state.proposal] : [];
  if (waiting.length && state.ask === "confirm") {
    if (NO.test(message)) return { text: "Cancelled. Nothing was changed.", pending: { intent: "operator" }, executed: true };
    if (YES.test(message) && message.trim().split(/\s+/).length <= 6) {
      const out = await runProposals(waiting, { token, accountId, email, currency, app: ctx.app });
      return { text: out.text, pending: { intent: "operator" }, memo: out.memo, executed: true };
    }
  }
  // A bare yes with nothing waiting and no open question agrees to nothing: say so plainly (the model must not guess what was meant, nor run a lookup for it).
  if (!waiting.length && !state?.open && !state?.plan && YES.test(message) && message.trim().split(/\s+/).length <= 3) return { text: "Yes to what? Nothing is waiting for your confirmation right now. Tell me what you would like to do, for example \"pause T1\" or \"add an ad set to today's campaign\".", pending: { intent: "operator" } };
  const st = { plan: state?.plan || null, steps: [], problems: [], questions: null, asks: null, rankRows: new Map(), list: null, handoff: false };
  // "which of these was recently updated / the biggest / newest?" right after an audience list: the same list, re-ordered by the account's own data (never left to the model, which answered with something else or typed it from memory)
  {
    const lastA = [...(history || [])].reverse().find((h) => h.role === "assistant")?.content || "";
    const m = String(message || "");
    if (/custom audiences, showing|Sizes are Meta's estimate|audiences? (were|was) recently/i.test(lastA) && !waiting.length && m.length < 140) {
      const sort = /\b(updated|refreshed|recent(ly)?)\b/i.test(m) ? "updated_desc" : /\b(created|newest|latest|new)\b/i.test(m) ? "created_desc" : /\b(biggest|largest|most people)\b/i.test(m) ? "size_desc" : /\b(smallest)\b/i.test(m) ? "size_asc" : null;
      if (sort && /\b(which|what|show|list|sort|order|any)\b|\?/i.test(m) && !/\b(use|go with|pick|choose|select)\b/i.test(m)) {
        const r = await listAudiencesTool(env, { sort, limit: 10 });
        const word = sort === "updated_desc" ? "most recently updated" : sort === "created_desc" ? "newest" : sort === "size_desc" ? "biggest" : "smallest";
        return { text: `The ${r.shown} ${word} of this account's ${r.total_in_account} custom audiences:\n\n${r.display}\n\nSizes are Meta's estimate. Tell me which to use.`, pending: { intent: "operator", ...(state?.plan ? { plan: state.plan } : {}), ...(state?.open ? { open: state.open } : {}) } };
      }
    }
  }
  // Every change the model prepares in this turn is one more step; the same change twice is one, and a launch plan being refined replaces the earlier launch step.
  const add = (proposal, summary, title, doObj) => {
    const key = JSON.stringify(proposal);
    st.steps = st.steps.filter((x) => JSON.stringify(x.proposal) !== key && !(proposal.kind === "launch" && x.proposal.kind === "launch"));
    if (st.steps.length < MAX_STEPS) st.steps.push({ proposal, summary, title, do: doObj });
  };
  // Ids the model may use in a change: only ones that a lookup in this conversation returned (or that a waiting proposal already holds). It must never type one from memory.
  const ID_TOKEN = /\b\d{12,}\b/g;
  const knownIds = new Set((JSON.stringify([waiting, state?.plan || null, String(message || ""), (history || []).slice(-10).filter((h) => h.role === "user").map((h) => h.content)]).match(ID_TOKEN) || [])); // ids the person picked from our options (they are in their own messages) count as looked up // ids of a waiting change and of the plan being refined count as looked up
  const unseenIn = (args) => [...new Set(JSON.stringify(args || {}).match(ID_TOKEN) || [])].filter((id) => !knownIds.has(id));
  const rowsByName = new Map(); // normalized ad set name -> id, from this turn's find_adsets
  const nrm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const mainId = (name, a) => String(name === "app_write" ? ["adsetId", "campaignId", "adId", "entityId", "sourceAdId", "sourceCampaignId"].map((k) => a.params?.[k]).find(Boolean) || "" : a.adset_id || a.id || "");
  const checkTarget = async (name, a) => {
    const id = mainId(name, a); const want = String(a.target_name || "").trim();
    if (!/^\d{12,}$/.test(id)) return null; // batch / other shapes: the id guard and the account check still apply
    if (!want) return "Say which item this is for in target_name: the name the person used.";
    let real; try { real = (await graphGet(`/${id}`, token, { fields: "name" })).name; } catch { return null; }
    const exactId = rowsByName.get(nrm(want));
    if (exactId && exactId !== id) return `The id ${id} is "${real}", but the person meant "${want}", which is the id ${exactId}. Use that one.`;
    if (!nameHas(real, want)) return `The id ${id} is "${real}", not "${want}". Look "${want}" up with find_adsets / find_campaigns / find_ads and use the id of the row with exactly that name.`;
    return null;
  };
  const problem = (text) => { if (text && !st.problems.includes(text)) st.problems.push(text); return { ok: false, problem: text }; };
  const results = [];

  const exec = async (name, a) => {
    try {
      if (NEEDS_TARGET.includes(name)) {
        const t = await checkTarget(name, a);
        if (t) return { ok: false, problem: t };
      }
      if (/^(propose_(?!launch)|app_write)/.test(name)) {
        const bad = unseenIn(a);
        if (bad.length) return { ok: false, problem: `The id ${bad[0]} did not come from a lookup. Look the item up by name first (find_adsets / find_campaigns / find_ads, or app_read) and use the id of the row whose name matches exactly, then call this again.` };
      }
      if (name === "hand_off") { st.handoff = true; return { ok: true }; }
      if (OPERATOR_ANALYSIS.includes(name)) { const r = await runTool(name, a, { ...ctx, visuals: [], seen: "" }); return { data: forModel(r) }; }
      if (name === "list_audiences") { const r = await listAudiencesTool(env, a); const show = a.show_to_person === true || /\?\s*$|^\s*(which|what|show|list|any|are there)\b/i.test(String(message || "")) && /\b(audiences?|these|updated|recent(ly)?|latest|newest|created|biggest|largest|lookalikes?)\b/i.test(String(message || "")); if (show) st.list = r.display; st.listHead = show ? `This ad account has ${r.total_in_account} custom audiences${r.matching !== r.total_in_account ? `; ${r.matching} match what you asked` : ""}${r.shown < r.matching ? `, showing ${r.shown}` : ""}:` : ""; return r; }
      if ((name === "find_adsets" || name === "find_ads") && (a.campaign_id || a.adset_id) && ![a.campaign_id, a.adset_id].filter(Boolean).every((x) => knownIds.has(String(x)))) return { ok: false, problem: "That id did not come from a lookup in this turn. Find the campaign / ad set first (find_campaigns / recent_campaigns / find_adsets) and use the id it returns." };
      if (name === "find_adsets") return await findAdsetsTool(ctx, a);
      if (name === "recent_campaigns") {
        const back = Math.max(0, Math.min(60, Number(a.days_back) || 0));
        const since = new Date(`${today}T00:00:00Z`); since.setUTCDate(since.getUTCDate() - back); const from = since.toISOString().slice(0, 10);
        const r = await graphGetAllPages(`/${accountId}/campaigns`, token, { fields: "id,name,created_time,effective_status,objective", limit: 200 });
        const rows = (r.data || []).filter((c) => String(c.created_time || "").slice(0, 10) >= from).sort((x, y) => String(y.created_time).localeCompare(String(x.created_time))).slice(0, 15);
        for (const c of rows) knownIds.add(String(c.id));
        return rows.length ? { campaigns: rows.map((c) => ({ id: c.id, name: c.name, created: String(c.created_time).slice(0, 16), status: STATUS_WORDS(c.effective_status), objective: c.objective })) } : { note: `No campaign was created since ${from}.` };
      }
      if (name === "top_performers") {
        const level = ["campaign", "adset", "ad"].includes(a.level) ? a.level : "ad";
        const metric = ["purchases", "roas", "spend", "ctr"].includes(a.metric) ? a.metric : "purchases";
        const days = Math.max(1, Math.min(90, Number(a.days) || 30)); const lim = Math.max(1, Math.min(12, Number(a.limit) || 6));
        const flt = { min_spend: Number(a.min_spend) || 0, ctr_vs_account: ["above", "below"].includes(a.ctr_vs_account) ? a.ctr_vs_account : "", roas_vs_account: ["above", "below"].includes(a.roas_vs_account) ? a.roas_vs_account : "", ctr_min: a.ctr_min ?? null, ctr_max: a.ctr_max ?? null, roas_min: a.roas_min ?? null, roas_max: a.roas_max ?? null };
        const idKey = `${level === "adset" ? "adset" : level}_id`; const nameKey = `${level === "adset" ? "adset" : level}_name`;
        const parentKey = level === "ad" ? "adset_name" : level === "adset" ? "campaign_name" : null;
        const ck = `${accountId}|${level}|${metric}|${days}|${a.order || "best"}|${lim}|${JSON.stringify(flt)}`; const hit = RANK_CACHE.get(ck);
        if (hit && Date.now() - hit.at < 600000) { for (const x of hit.rows) { knownIds.add(x.id); st.rankRows.set(String(x.name).trim().toLowerCase(), x); } return { level, metric, window_days: days, rows: hit.rows, cached: true, ...(hit.acct ? { account_average: hit.acct } : {}) }; }
        const params = { level, date_preset: days <= 7 ? "last_7d" : days <= 14 ? "last_14d" : days <= 30 ? "last_30d" : "last_90d", fields: ["spend", "actions", "purchase_roas", "ctr", idKey, nameKey, parentKey].filter(Boolean).join(","), filtering: JSON.stringify([{ field: "spend", operator: "GREATER_THAN", value: "0" }]) };
        // Fast path: only the biggest spenders (they are where the winners are), one page, sorted by Meta. The full walk over every row is the fallback.
        let r = await graphGet(`/${accountId}/insights`, token, { ...params, sort: JSON.stringify(["spend_descending"]), limit: 80 }).catch(() => null);
        if (!r || !Array.isArray(r.data) || !r.data.length) r = await graphGetAllPages(`/${accountId}/insights`, token, { ...params, limit: 200 });
        const num = (v) => Number(v) || 0;
        const buys = (x) => num((x.actions || []).find((v) => /^(omni_purchase|purchase)$/.test(v.action_type))?.value);
        const score = { purchases: buys, roas: (x) => num((x.purchase_roas || [])[0]?.value), spend: (x) => num(x.spend), ctr: (x) => num(x.ctr) }[metric];
        const dir = a.order === "worst" ? -1 : 1;
        // the account's own CTR and ROAS for the same window are the line between "high" and "low"
        let acct = null;
        if (flt.ctr_vs_account || flt.roas_vs_account) {
          try { const ar = await graphGet(`/${accountId}/insights`, token, { level: "account", date_preset: params.date_preset, fields: "spend,purchase_roas,ctr" }); const d0 = (ar.data || [])[0] || {}; acct = { ctr: Math.round(num(d0.ctr) * 100) / 100, roas: Math.round(num((d0.purchase_roas || [])[0]?.value) * 100) / 100 }; } catch { /* the filter then says it could not be applied */ }
        }
        const passes = (x) => (!flt.min_spend || x.spend >= flt.min_spend)
          && (!flt.ctr_vs_account || (acct && (flt.ctr_vs_account === "above" ? x.ctr > acct.ctr : x.ctr < acct.ctr)))
          && (!flt.roas_vs_account || (acct && (flt.roas_vs_account === "above" ? x.roas > acct.roas : x.roas < acct.roas)))
          && (flt.ctr_min == null || x.ctr >= flt.ctr_min) && (flt.ctr_max == null || x.ctr <= flt.ctr_max) && (flt.roas_min == null || x.roas >= flt.roas_min) && (flt.roas_max == null || x.roas <= flt.roas_max);
        const filtered = !!(flt.min_spend || flt.ctr_vs_account || flt.roas_vs_account || flt.ctr_min != null || flt.ctr_max != null || flt.roas_min != null || flt.roas_max != null);
        const rows = (r.data || []).filter((x) => x[idKey]).map((x) => ({ id: String(x[idKey]), name: x[nameKey], parent: parentKey ? x[parentKey] : undefined, spend: Math.round(num(x.spend)), purchases: buys(x), roas: Math.round(num((x.purchase_roas || [])[0]?.value) * 100) / 100, ctr: Math.round(num(x.ctr) * 100) / 100, _s: score(x) })).filter((x) => a.order === "worst" || x._s > 0 || filtered).filter(passes).sort((p, q) => dir * (q._s - p._s)).filter((x, i, all) => all.findIndex((y) => y.name === x.name) === i).slice(0, lim).map(({ _s, ...x }) => x);
        // a creative preview for each ad: its stored thumbnail (shown small; a click opens the full preview)
        if (level === "ad" && rows.length) {
          try {
            const t = await graphGet(`/${accountId}/ads`, token, { fields: "id,creative{thumbnail_url}", filtering: JSON.stringify([{ field: "id", operator: "IN", value: rows.map((x) => x.id) }]), limit: 50 });
            const by = new Map((t.data || []).map((x) => [String(x.id), x.creative?.thumbnail_url || null]));
            for (const x of rows) x.thumb = by.get(x.id) || null;
          } catch { /* the preview is an extra */ }
        }
        for (const x of rows) { knownIds.add(x.id); st.rankRows.set(String(x.name).trim().toLowerCase(), x); }
        if (rows.length) RANK_CACHE.set(ck, { at: Date.now(), rows, acct });
        return rows.length ? { level, metric, window_days: days, ...(acct ? { account_average: acct } : {}), ...(filtered ? { filters: flt, matching: rows.length } : {}), rows } : { note: filtered ? `No ${level} matches those filters in the last ${days} days${acct ? ` (account CTR ${acct.ctr}%, ROAS ${acct.roas}x)` : ""}. Say so, and offer to loosen one filter.` : `No ${level} with ${metric} in the last ${days} days.`, ...(acct ? { account_average: acct } : {}) };
      }
      if (name === "ask_user") {
        const qs = (Array.isArray(a.questions) ? a.questions : []).slice(0, 4).map((q, i) => ({ id: String(q?.id || `q${i}`).slice(0, 40), title: String(q?.title || "").slice(0, 80), multi: !!q?.multi, options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map((o) => ({ label: String(o?.label || "").slice(0, 90), send: String(o?.send || o?.label || "").slice(0, 200) })).filter((o) => o.label) })).filter((q) => q.title && q.options.length);
        // options that are rows from a ranking get their figures from the data (not from the model's words), are listed once, and may be picked together
        const money = (v) => `${currency === "INR" ? "₹" : ""}${Number(v).toLocaleString("en-IN")}`;
        for (const q of qs) {
          let fromRows = 0; const seenL = new Set();
          q.options = q.options.filter((o) => { const k = o.label.toLowerCase(); if (seenL.has(k)) return false; seenL.add(k); return true; }).map((o) => {
            const row = st.rankRows.get(o.label.trim().toLowerCase()) || [...st.rankRows.values()].find((r) => o.label.toLowerCase().includes(String(r.name).toLowerCase())) || (o.label.length >= 60 ? [...st.rankRows.values()].find((r) => String(r.name).toLowerCase().startsWith(o.label.trim().toLowerCase())) : undefined); // a long name is cut to 90 characters in the label: match its start
            if (!row) return o;
            fromRows++;
            return { ...o, send: row.thumb !== undefined ? `use the ad "${row.name}" (ad id ${row.id})` : o.send, label: row.name, adId: row.thumb !== undefined ? row.id : undefined, thumb: row.thumb || undefined, parent: row.parent || undefined, stats: [{ k: "Purchases", v: String(row.purchases) }, { k: "ROAS", v: String(row.roas) }, ...(row.ctr ? [{ k: "CTR", v: `${row.ctr}%` }] : []), { k: "Spent", v: money(row.spend) }], note: `${row.purchases} purchases · ROAS ${row.roas}${row.ctr ? ` · CTR ${row.ctr}%` : ""} · ${money(row.spend)} spent${row.parent ? ` · ${row.parent}` : ""}` };
          });
          if (fromRows > 1) q.multi = true;
        }
        if (!qs.length) return { ok: false, problem: "No usable options." };
        st.asks = qs; st.lead = String(a.lead || "").slice(0, 300); return { ok: true, shown: true };
      }
      if (name === "find_campaigns") return await findLevelTool(ctx, "campaign", a);
      if (name === "find_ads") return await findLevelTool(ctx, "ad", a);
      if (name === "list_pixels") { const r = await graphGetAllPages(`/${accountId}/adspixels`, token, { fields: "id,name,last_fired_time", limit: 100 }); return { pixels: (r.data || []).map((x) => ({ id: x.id, name: x.name, last_fired: x.last_fired_time || null })) }; }
      if (name === "propose_launch_campaign") {
        // ids in a launch plan are checked like in every other change: only ones a lookup (or the plan already being refined) returned. A made-up campaign id falls back to the one being worked on.
        const cm = a.plan?.campaign;
        if (cm?.existing_campaign_id && !knownIds.has(String(cm.existing_campaign_id))) {
          const carried = st.plan?.campaign?.existing_id;
          if (carried) cm.existing_campaign_id = carried; else return { ok: false, problem: `The campaign id ${cm.existing_campaign_id} did not come from a lookup. Find the campaign first (recent_campaigns / find_campaigns) and use its id.` };
        }
        for (const ad of Array.isArray(a.plan?.ads) ? a.plan.ads : []) if (ad?.copy_from_ad_id && !knownIds.has(String(ad.copy_from_ad_id))) ad.copy_from_ad_id = null;
        // The ads the person last picked in the selector ("use the ad X (ad id N)") are part of the plan even when the model forgot to carry them.
        const pickedMsg = [...(history || []).filter((h) => h.role === "user").map((h) => h.content), String(message || "")].reverse().find((t) => /\(ad id \d{8,}\)/.test(String(t)));
        const pickedIds = pickedMsg ? [...new Set([...String(pickedMsg).matchAll(/\(ad id (\d{8,})\)/g)].map((m) => m[1]))] : [];
        if (pickedIds.length && a.plan && typeof a.plan === "object") {
          const have = new Set((Array.isArray(a.plan.ads) ? a.plan.ads : []).map((x) => String(x?.copy_from_ad_id || "")));
          a.plan.ads = [...(Array.isArray(a.plan.ads) ? a.plan.ads : []), ...pickedIds.filter((id) => !have.has(id)).map((id) => ({ copy_from_ad_id: id }))];
        }
        // The person asked for ads in this campaign but the plan has none: the ads are found and offered first (a plan with "No ads yet" is not what they asked for). Once only: a second try is shown as it is.
        const wantsAds = [...(history || []).slice(-12).filter((h) => h.role === "user").map((h) => h.content), String(message || "")].join("\n");
        if (!(Array.isArray(a.plan?.ads) && a.plan.ads.length) && !st.adsGuard && /\b(choose|pick|select|add|use|include|launch|with|all)\b[^.\n]{0,90}\b(ads|ad(?!\s+sets?\b)|creatives?)\b|\b(ads|ad(?!\s+sets?\b)|creatives?)\b[^.\n]{0,60}\b(high|low|best|top|worst|ctr|roas|spend|performing)\b/i.test(wantsAds) && !/\b(no ads|without (any )?ads|empty|ads later|add ads later)\b/i.test(wantsAds)) {
          st.adsGuard = true;
          return { ok: false, problem: "The person asked for ads in this campaign and the plan has none. Do not propose it yet. Find the ads they described: top_performers with the filters they gave (level ad, days, min_spend, ctr_vs_account / roas_vs_account) or find_ads for a named one, then ask_user with ONLY those ads so they pick, and propose the launch with the picked ads (copy_from_ad_id) once they have." };
        }
        const rv = await reviewPlan(a.plan, env);
        st.plan = cleanPlan(a.plan);
        if (!rv.ready) { st.questions = { questions: rv.questions, choices: rv.choices || [], notes: rv.notes, started: !!(rv.plan.campaign.objective || rv.plan.adsets.length) }; return { ready: false, questions: rv.questions, notes: rv.notes }; }
        add({ kind: "launch", plan: st.plan }, `${describePlan(rv.plan, currency)}${rv.notes.length ? `\n\n${rv.notes.map((n) => `- ${n}`).join("\n")}` : ""}`, (rv.plan.campaign.existing_id ? `Add ${rv.plan.adsets.length === 1 ? "an ad set" : `${rv.plan.adsets.length} ad sets`} to "${rv.plan.campaign.name}"` : `Create the campaign "${rv.plan.campaign.name}"`), { kind: "launch", plan: st.plan });
        return { ready: true, summary: "The code will show the person this summary and ask them to confirm.", campaign: rv.plan.campaign.name };
      }
      if (name === "propose_adset_audience_change") {
        const p = await proposeEdit({ token, accountId, edit: { adset_id: a.adset_id, add: a.add, remove: a.remove, exclude_add: a.exclude_add, exclude_remove: a.exclude_remove } });
        if (!p.spec) return problem(p.text);
        add({ kind: "adset_audience", spec: p.spec }, p.text.replace(/^Here is the change, not made yet:\n\n/, ""), `Change the audiences of ${p.summary.adset.name}`, { kind: "adset_audience", spec: p.spec });
        return { ok: true, summary: "Prepared. The code will show the person the exact change and ask them to confirm.", prepared_so_far: st.steps.length, next: "If the person asked for more things than are prepared so far, call the tools for the rest NOW, all together. If everything they asked for is prepared, reply with one short sentence." };
      }
      if (name === "propose_duplicate_adset") {
        const aud = await resolveAudienceNames({ token, accountId }, a.add_audiences);
        if (aud.error) return problem(aud.error);
        const spec = { adsetId: String(a.adset_id || ""), copies: Math.round(Number(a.copies) || 1), ...(aud.ids.length ? { add: aud.ids } : {}), ...(Array.isArray(a.copy_names) && a.copy_names.length ? { names: a.copy_names.slice(0, 5).map((x) => String(x).slice(0, 120)) } : {}) };
        const c = await computeCopy({ token, accountId, spec });
        if (c.error) return problem(c.error);
        add({ kind: "adset_copy", spec }, describeCopy(c), `Duplicate ${c.adset.name} ${c.copies}x${c.addNames.length ? ` and add ${c.addNames.join(", ")}` : ""}`, { kind: "adset_copy", spec });
        return { ok: true, summary: "Prepared. The code will show the person the exact change and ask them to confirm.", prepared_so_far: st.steps.length, next: "If the person asked for more things than are prepared so far, call the tools for the rest NOW, all together. If everything they asked for is prepared, reply with one short sentence." };
      }
      if (name === "app_read") {
        // An id typed from memory (or invented: "1234567890") is never sent to the app: it must have come back from a lookup in this turn.
        const bad = [...new Set(JSON.stringify(a.params || {}).match(/\b\d{6,}\b/g) || [])].filter((id) => !knownIds.has(id) && id !== String(accountId).replace(/^act_/, "") && !String(ctx.userText || "").includes(id));
        if (bad.length) return { ok: false, problem: `The id ${bad[0]} did not come from a lookup in this turn. Look the item up by name first (find_adsets / find_campaigns / find_ads) and use the id of the matching row, then call this again.` };
        const out = await runRead({ actionId: a.action, params: a.params, accountId, app: ctx.app });
        // Product ids and the catalog id that product_report returned count as looked up (a product set is made from them).
        if (a.action === "product_report") { const d = out?.data?.data || out?.data; if (d?.catalog?.id) knownIds.add(String(d.catalog.id)); for (const r of d?.rows || []) if (r.retailerId) knownIds.add(String(r.retailerId)); }
        return out;
      }
      if (name === "app_write") {
        const w = await prepareWrite({ actionId: a.action, params: a.params, token, accountId, userText: ctx.userText, app: ctx.app });
        if (!w.ok) return problem(w.problem);
        add({ kind: "app_action", spec: w.spec }, w.summary, w.title, { kind: "app_action", spec: w.spec });
        return { ok: true, summary: "Prepared. The code will show the person the exact change and ask them to confirm.", prepared_so_far: st.steps.length, next: "If the person asked for more things than are prepared so far, call the tools for the rest NOW, all together. If everything they asked for is prepared, reply with one short sentence." };
      }
      if (name === "propose_status_change" || name === "propose_budget_change") {
        const spec = cleanDo(name === "propose_status_change" ? { kind: a.status === "ACTIVE" ? "resume" : "pause", level: a.level, id: a.id } : { kind: "budget", level: a.level, id: a.id, pct: a.pct });
        if (!spec) return problem("That change is not allowed (a budget moves by at most 50% in one step, and the id must be a real one from find_*).");
        const pv = await previewAction({ token, accountId, spec, currency });
        if (!pv.ok) return problem(pv.error);
        const full = { ...spec, name: pv.entity.name };
        add({ kind: spec.kind, spec: full }, `**${pv.entity.name}** (${spec.level === "adset" ? "ad set" : spec.level})\n- ${pv.change.text}`, `${spec.kind === "pause" ? "Pause" : spec.kind === "resume" ? "Turn back on" : "Change the budget of"} ${pv.entity.name}`, full);
        return { ok: true, summary: "Prepared. The code will show the person the exact change and ask them to confirm.", prepared_so_far: st.steps.length, next: "If the person asked for more things than are prepared so far, call the tools for the rest NOW, all together. If everything they asked for is prepared, reply with one short sentence." };
      }
      return { ok: false, problem: `Unknown tool ${name}` };
    } catch (e) {
      if (e?.name === "Cancelled") throw e;
      return { ok: false, problem: String(e?.message || e).slice(0, 300) };
    }
  };

  const recent = history.slice(state && (state.plan || state.open || state.ask) ? -12 : -6).map((h) => ({ role: h.role === "assistant" ? "assistant" : "user", content: String(h.content || "").slice(0, h.role === "assistant" ? 1800 : 600) }));
  // A question of ours still open (options shown, nothing picked yet): said in the user turn itself so a side question is answered first, never replaced by the open question again.
  const openQ = typeof state?.open === "string" && state.open ? state.open : null;
  const userTurn = openQ ? `${message}\n\n[system note, not from the person: your previous message left this question open: "${openQ}". If this message answers it, carry on with the plan. If it asks or says something else, deal with THAT first (look things up, answer, or change the plan as asked) and mention the open question again in one short line only if you still need it.]` : message;
  const msgs = [{ role: "system", content: SYSTEM({ today, currency, plan: st.plan, proposals: waiting }) }, ...recent, { role: "user", content: userTurn }];
  let final = "";
  const startedAt = Date.now();
  let nudged = false; let audNudged = false; let promised = 0; let asked = false; let figsNudged = false;
  const lastAssistantText = [...(history || [])].reverse().find((h) => h.role === "assistant")?.content || "";
  // a launch still being BUILT (a change already waiting for its yes is a different state: questions about it are answered, not re-proposed)
  const inLaunch = !(waiting && waiting.length) && (!!(state?.plan && (state.plan.campaign || state.plan.adsets)) || /To set this up I still need|campaign to add them to/i.test(lastAssistantText));
  let launchNudged = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const json = await chat({ messages: msgs, tools: TOOLS, model: CHAT_MODEL.id, maxTokens: 2500, temperature: 0, signal, timeoutMs: 55000 });
    bill?.(json);
    const m = json.choices?.[0]?.message || {};
    let calls = m.tool_calls || [];
    if (!calls.length) { const tc = textCall(textOf(m)); if (tc) calls = [tc]; }
    if (!calls.length) {
      final = textOf(m);
      // A promise to do something next ("let me check, one moment") with no tool call is a dead end for the person: make the model do it now, or say plainly what it needs.
      if (PROMISE.test(final) && promised < 2 && round < MAX_ROUNDS - 1 && !st.steps.length && !st.questions && !st.asks) { promised++; msgs.push({ role: "assistant", content: final }, { role: "user", content: "[system] You said you would check or do something next, but you made no tool call, so nothing happens and the person is left waiting. Do it now with the tools (look up what you need, then answer or call propose_launch_campaign / ask_user). If you cannot, say exactly what you need from them instead of promising." }); continue; }
      // A proposal the model typed itself, or a statement about the account's current state with no lookup this turn: not allowed to stand.
      if (!st.steps.length && !st.questions && !st.asks && !st.list && round < MAX_ROUNDS - 1 && promised < 2) {
        const fake = FAKE_PROPOSAL.test(final); const stale = !trace.length && STATE_Q.test(message) && !YES.test(message) && !NO.test(message);
        const lazy = !fake && !stale && !trace.length && !asked && ASKS_LOOKUP.test(final) && WRITE_VERB.test(message) && /\b[A-Za-z]*\d[A-Za-z0-9_-]*\b|"[^"]+"|[A-Z][a-z]+ [A-Z]/.test(message);
        if (lazy) { asked = true; msgs.push({ role: "assistant", content: final }, { role: "user", content: "[system] You asked the person for something you can look up yourself. They named the item: find it now with find_adsets / find_campaigns / find_ads (all levels if the level is unclear), then prepare the change. Ask only if the lookups really find nothing or several equally good matches." }); continue; }
        if (fake || stale) { promised++; msgs.push({ role: "assistant", content: final }, { role: "user", content: fake ? "[system] Your reply contains a change proposal you wrote yourself. Only the tools produce proposals (propose_* / app_write); the code then writes the text. Call the right tool now. If nothing is ready, answer without the words 'not made yet' or 'reply yes'." : "[system] You answered a question about how things stand now without looking anything up in this turn. Earlier messages may describe changes that were only proposed, never made. Look it up now (find_adsets / find_campaigns / find_ads / app_read) and answer only from what the tools return." }); continue; }
      }
      // A launch is being set up and the model answered in words without carrying the plan: the plan is what keeps the ads, audiences and conversion the person already chose, so it must be proposed again, complete.
      if (inLaunch && !launchNudged && !st.handoff && !st.steps.length && !st.questions && !st.asks && !trace.some((t) => t.tool === "propose_launch_campaign") && round < MAX_ROUNDS - 1) {
        launchNudged = true;
        msgs.push({ role: "assistant", content: final }, { role: "user", content: "[system] A campaign launch is being set up. Do not answer in words only: call propose_launch_campaign now with the FULL plan: everything the person has chosen so far in this conversation (the ads as copy_from_ad_id with the ids shown as \"(ad id N)\" in their messages, the audiences, the custom conversion, the budget and CBO, the campaign). The code then asks for whatever is still missing." });
        continue;
      }
      // A list of audiences typed from memory (sizes and update dates are the account's, not the model's): look it up with the sort the person asked for.
      if (!audNudged && !st.list && !trace.some((t) => t.tool === "list_audiences") && (final.match(/^\s*[-*] \*\*[^*\n]+\*\* \(/gm) || []).length >= 3 && /audience/i.test(`${message} ${final}`) && round < MAX_ROUNDS - 1) {
        audNudged = true;
        msgs.push({ role: "assistant", content: final }, { role: "user", content: "[system] You listed audiences without looking them up in this turn, so their order, sizes and dates are not the account's. Call list_audiences now with show_to_person true and the sort the person asked for (updated_desc for recently updated, created_desc for newest, size_desc for biggest), then answer in one short line." });
        continue;
      }
      // Ids in an answer must come from a lookup in this turn (or a change waiting for a yes): never from memory. One nudge to look them up, then the answer is withheld.
      const seenIds = new Set([...knownIds, ...(results.join(" ").match(ID_TOKEN) || [])]);
      const invented = [...new Set(final.match(ID_TOKEN) || [])].filter((id) => !seenIds.has(id));
      if (invented.length) {
        if (!nudged && round < MAX_ROUNDS - 1) { nudged = true; msgs.push({ role: "assistant", content: final }, { role: "user", content: "[system] Your answer states ids that no tool returned in this turn. Do not answer from memory: look the items up now (find_campaigns / find_adsets / find_ads / app_read, e.g. entity_details for an ad set's campaign) and answer using only the ids they return." }); continue; }
        final = "I can't answer that reliably: I have no looked-up ids to base it on, and I won't state ids from memory. Ask me again and I will check Meta for the exact campaign and ad set ids first.";
      }
      // Money, ROAS and percentage figures in an answer with no lookup this turn must already be in the conversation (an earlier answer or the person's own words): never made up.
      if (!trace.length && !st.steps.length && !st.questions && !st.asks && !st.list) {
        const digits = (t) => String(t).replace(/,/g, "").match(/\d+(?:\.\d+)?/g) || [];
        const corpus = new Set([...history.slice(-8).flatMap((h) => digits(h.content)), ...digits(message)]);
        const figs = (final.match(/(?:₹|Rs\.?\s?|INR\s?)\s?\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?\s?x\b|\b\d+(?:\.\d+)?\s?%/gi) || []).map((f) => digits(f)[0]).filter((d) => d && !corpus.has(d));
        if (figs.length >= 2) {
          if (!figsNudged && round < MAX_ROUNDS - 1) { figsNudged = true; msgs.push({ role: "assistant", content: final }, { role: "user", content: "[system] Your answer states spend / ROAS / percentage figures that no tool returned in this turn and that are not in the conversation. Do not answer from memory: look them up now (top_performers, find_ads, find_adsets, find_campaigns, app_read) and use only what the tools return. If you cannot look them up, say so without figures." }); continue; }
          final = "I do not have those numbers in front of me, and I will not state figures from memory. Ask it as one plain question with a period, for example \"compare the top 2 ads by purchases in the last 7 days on spend, ROAS and CTR\", and I will read them from Meta.";
        }
      }
      if (FAKE_PROPOSAL.test(final) && !st.steps.length) final = "I have not prepared any change yet, so nothing is waiting for your confirmation. Tell me what to change and I will prepare it.";
      break;
    }
    msgs.push({ role: "assistant", content: m.content || "", tool_calls: calls });
    // Independent lookups (ones that need no id from a sibling call) run together: the first turn of "add a top ad to today's campaign" waited on three of them in a row.
    const argsOf = (c) => { try { return JSON.parse(c.function?.arguments || "{}"); } catch { return {}; } };
    const par = calls.length > 1 && calls.every((c) => /^(find_|list_|recent_|top_performers|app_read)/.test(c.function?.name || "") && !argsOf(c).campaign_id && !argsOf(c).adset_id);
    const outs = par ? await Promise.all(calls.map((c) => exec(c.function?.name, argsOf(c)))) : null;
    for (let ci = 0; ci < calls.length; ci++) {
      const c = calls[ci];
      const args = argsOf(c);
      const out = par ? outs[ci] : await exec(c.function?.name, args);
      trace.push({ tool: c.function?.name, args: JSON.stringify(args).slice(0, 260), result: JSON.stringify(out).slice(0, 260) });
      results.push(JSON.stringify(out));
      if (c.function?.name === "find_adsets") for (const r of out.ad_sets || []) rowsByName.set(nrm(r.name), String(r.id));
      if (/^(find_|list_|app_read|get_|query_|compare_)/.test(c.function?.name || "")) for (const id of JSON.stringify(out).match(ID_TOKEN) || []) knownIds.add(id);
      msgs.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out).slice(0, 14000) });
    }
    if (st.handoff) return null;
    // Nothing the model could add to these: the proposal, the missing-information questions and a plain list are all written by code, so the second model round is skipped.
    if (st.asks || st.questions || (st.steps.length && !(looksMultiple(message) && round < MAX_ROUNDS - 1))) break;
    if (st.list && calls.every((c) => c.function?.name === "list_audiences")) break;
    if (Date.now() - startedAt > 42000) break;
  }

  const pending = st.steps.length ? { intent: "operator", ask: "confirm", proposals: st.steps.map((x) => x.proposal), ...(st.plan ? { plan: st.plan } : {}) } : { intent: "operator", ...(st.plan ? { plan: st.plan } : {}) };
  // The changes: the exact text is written by code from Meta's current state; the model's words only add context. Steps that could not be prepared are said, never dropped.
  if (st.steps.length) {
    const one = st.steps.length === 1;
    const shown = st.problems.filter((x) => !/undefined|needs an action name/i.test(String(x)));
    const miss = shown.length ? `\n\n**Not prepared:**\n${shown.map((x) => `- ${x}`).join("\n")}` : "";
    const ask = st.questions ? `\n\n**Still needed for the campaign:**\n${st.questions.questions.map((x) => `- ${x}`).join("\n")}` : "";
    const body = one ? st.steps[0].summary : st.steps.map((x, i) => `**${i + 1}.** ${x.summary}`).join("\n\n");
    const head = one ? (st.steps[0].proposal.kind === "launch" ? "Here is what I will create. Nothing is made until you confirm:" : "Here is the change, not made yet:") : `Here are the ${st.steps.length} changes, not made yet:`;
    const tail = one ? (st.steps[0].proposal.kind === "launch" ? "Reply **yes** to create it, or tell me what to change." : "Reply **yes** to make it, or tell me what to change.") : "Reply **yes** to make all of them, or tell me which to change or skip.";
    const title = one ? st.steps[0].title : `${st.steps.length} changes: ${st.steps.map((x) => x.title).join("; ")}`.slice(0, 160);
    const doObj = one ? st.steps[0].do : { kind: "batch", steps: st.steps.map((x) => x.proposal), texts: st.steps.map((x) => x.summary.replace(/\*\*/g, "").slice(0, 700)) };
    return { text: `${head}\n\n${body}${miss}${ask}\n\n${tail}`, pending, choices: st.questions?.choices, item: { priority: "high", title, why: "You asked for this.", how: "Runs only after you confirm.", expected: "", where: "", do: doObj, ask: false }, memo: `proposed: ${title}; waiting for the person to confirm` };
  }
  // Options the model chose to show: a short lead from the model, the choices drawn by the page.
  if (st.asks && !st.questions && !st.steps.length) return { text: (st.lead || final || "Pick from these:").trim(), pending: { ...pending, open: (st.lead || "a choice").slice(0, 200) }, choices: st.asks, memo: `showed the person these options, numbered in this order (a reply like \"the first one\" / \"both\" / \"#2\" refers to them; options are what to use, never invent others):\n${st.asks.map((q) => `${q.title}${q.multi ? " (several allowed)" : ""}:\n${q.options.map((o, i) => `${i + 1}. ${o.label}${o.adId ? ` [id ${o.adId}]` : ""} -> ${o.send}`).join("\n")}`).join("\n")}`.slice(0, 1800) };
  // A plan that is not complete: the questions come from code, so none is forgotten.
  if (st.questions) {
    const have = st.questions.started ? "To set this up I still need:" : "Sure. To set this up I need:";
    const notes = st.questions.notes.length ? `\n\n${st.questions.notes.map((n) => `- ${n}`).join("\n")}` : "";
    // a side question asked while the launch was being set up (which audiences were updated recently?) is answered first, then the open questions follow
    const side = st.list ? `${st.listHead}\n\n${st.list}\n\n` : "";
    return { text: `${side}${have}\n\n${st.questions.questions.map((q) => `- ${q}`).join("\n")}${notes}`, pending, choices: st.questions.choices };
  }
  if (!final) return st.list ? { text: `${st.listHead}\n\n${st.list}\n\nSizes are Meta's estimate. Tell me which one to use, or ask for another cut (only lookalikes, the biggest, a word in the name).`, pending } : null;
  // A figure like "5.8M" in the answer that no tool returned is not allowed to stand: the tool's own list replaces the answer.
  const seen = results.join(" ").toLowerCase().replace(/\s/g, "");
  const invented = numbersIn(final).filter((n) => !seen.includes(n));
  if (invented.length) return { text: st.list ? `${st.listHead}\n\n${st.list}` : final.replace(/\b\d[\d,.]*\s?[KkMm]\b/g, "").trim() || "I could not read that from the account.", pending };
  return { text: final, pending };
}
