import { resolveEntity, pickCandidate } from "../catalog";
import { runTool } from "../tools";
import { graphGet } from "../../facebookGraph";
import { DECIDE_Q, PAUSE_Q, claimsFromText, datesFromText, mentionsFromText, metricsAsked, periodFromText, rankFrameFromText } from "./guards";
import { canonicalMetric } from "../metrics";
import { entityMetricsFrame, resolveReference } from "./memory";

// Questions about ONE named or referred-to item: a decision ("Should I pause X? / it?"), a ranking inside it ("which ads inside X / inside it ..."), its numbers ("How is X doing?",
// "what's its CPA?") or two items against each other. Finds the item at ANY level (a name, "it", "the third one", "that campaign"), asks when it is missing or not unique and
// continues the original question from the reply. Returns { reply } to say something, { apply } to run a skill, or null when the question is not about one item.
const LVL = { campaign: "campaign", adset: "ad set", ad: "ad" };
const PARENT_Q = /\b(which|what) (campaign|ad ?set)\s+(is|was|does|do|are)\s+(it|that|this|the \w+ one|that (ad set|ad|one)|this (ad set|ad|one))\b[^.?!]*\b(in|inside|under|belong\w*|part of|sit\w*)\b|\bwhere does (it|that|this|the \w+ one) (sit|belong|live)\b|\b(its|the) parent (campaign|ad ?set)\b/i;
const FACTS_Q = /\b(?:what(?:'s| is| was) the (?:daily |lifetime )?budget|budget of|how much (?:is|was) the budget|when (?:was|were) (?:it|that|this|the \w+ one|[\w"'_ |.+-]{3,60}?) (?:launched|created|started|set up)|(?:is|are) (?:it|that|this) (?:active|paused|live|running|on|off)|what(?:'s| is) (?:its|the) status)\b/i;
const SKIP = ["take_action", "site_audit", "explain_concept", "explain_previous", "save_context"];
const status = (c) => String(c.status || "").toLowerCase().replace(/_/g, " ");

export async function routeEntityQuestion({ message, u, ctx, pending, today, memory, lastEntities, lastFrame, periodCarry = null }) {
  const carried = periodCarry ? { ...(periodCarry.since ? { since: periodCarry.since, until: periodCarry.until } : periodCarry.last_n_days ? { last_n_days: periodCarry.last_n_days } : {}) } : {};
  const picking = pending?.ask === "which_entity" ? pending : null;
  if (!picking && SKIP.includes(u.intent)) return null;
  const asked = picking ? picking.question : message;

  // 00. two items were just compared: "which is better?", "what about ROAS?", "and for the last 30 days?" re-ask the same comparison with one thing changed
  if (!picking && memory?.compare?.length >= 2 && lastFrame?.intent === "entity_compare" && !mentionsFromText(message).length) {
    const asked = metricsAsked(message).map(canonicalMetric);
    const which = /^\s*(which|who)\b[^.?!]*\b(better|worse|best|worst|wins|higher|lower|more|less|cheaper|stronger|weaker)\b/i.test(message);
    const elliptical = /^\s*(and|also|what about|how about)\b/i.test(message) && (asked.length || periodFromText(message, today) || datesFromText(message, today));
    if (which || elliptical) {
      const dates = datesFromText(message, today); const days = periodFromText(message, today);
      const period = dates ? { since: dates.since, until: dates.until } : days ? { last_n_days: days } : carried.since ? { since: carried.since, until: carried.until } : { last_n_days: carried.last_n_days || lastFrame.slots?.last_n_days || null };
      const metrics = asked.length ? asked : lastFrame.slots?.metric ? [canonicalMetric(lastFrame.slots.metric)] : null;
      return { apply: { intent: "entity_compare", slots: { entities: memory.compare, metrics, ...period, period_defaulted: false }, qframe: { task: "compare", status: "found", mention: null } } };
    }
  }

  // 000. facts about ONE item the account's own list knows: "what is the budget of that ad set?", "when was it launched?", "is it active?"
  if (!picking && FACTS_Q.test(message) && !/\b(raise|increase|cut|reduce|decrease|lower|change|set)\b/i.test(message)) {
    const mentions = mentionsFromText(message);
    const ref = resolveReference(message, memory, lastEntities);
    let e = ref?.entity || (mentions.length ? null : memory?.focus) || null;
    if (!e && mentions.length) { const hit = await resolveEntity(ctx, mentions[0].text, mentions[0].level).catch(() => null); if (hit?.status === "found") e = hit.candidates[0]; }
    if (e?.id) {
      const r = await runTool("list_entities", { level: e.level, ids: [String(e.id)], only_active: false }, ctx).catch(() => null);
      const it = (r?.items || [])[0];
      if (it) {
        const lvl = LVL[e.level] || "item";
        const wantsBudget = /\bbudget|spending limit\b/i.test(message); const wantsDate = /\b(launch\w*|creat\w*|start\w*|set up|when)\b/i.test(message);
        const bits = [];
        if (wantsBudget) bits.push(`${it.name}'s budget is ${it.budget && !/campaign level/i.test(it.budget) ? it.budget : it.budget ? `${it.budget} (this ${lvl} has none of its own)` : "not set on this " + lvl}`);
        if (wantsDate) bits.push(`${it.name} was created on ${it.created || "a date I could not read"}`);
        if (!bits.length) bits.push(`${it.name} is ${String(it.status || "").toLowerCase().replace(/_/g, " ")}`);
        const text = `${bits.join("; ")}.`;
        return { reply: { text, intent: "entity_followup", focus: { level: e.level, id: e.id, name: it.name }, parents: undefined, memo: `answered a fact about ${it.name} from the account list` } };
      }
    }
  }

  // 0000. a Meta id typed or pasted with the question ("SR1201_... (ID: 120251897443830425) - Sales objective"): that exact item, found by its id at any level, never by guessing from its name
  const idm = !picking && String(message).match(/\b(\d{12,19})\b/);
  if (idm && (metricsAsked(message).length || /\b(performance|numbers|stats|how is|how are|how did|how's|doing|results?|delivering|spend|spent)\b/i.test(message)) && !/\b(raise|increase|cut|reduce|decrease|lower|change|set|pause|activate|delete|rename|duplicate|copy)\b/i.test(message)) {
    const item = await entityById(ctx, idm[1]).catch(() => null);
    if (item?.error) return { reply: { text: item.error, intent: "entity_metrics" } };
    if (item) {
      const dates = datesFromText(message, today); const days = periodFromText(message, today);
      const asked = metricsAsked(message).map(canonicalMetric);
      const e = { level: item.level, id: item.id, name: item.name, status: item.status };
      return { apply: { intent: "entity_metrics", slots: { entity: e, metrics: asked.length ? asked : null, compareAccount: false, ...(dates ? { since: dates.since, until: dates.until } : carried.since ? { since: carried.since, until: carried.until } : { last_n_days: days || carried.last_n_days || null }) }, qframe: { task: "metrics", status: "found", mention: item.name } } };
    }
  }

  // 0. "which campaign is it in?", "which ad set is that ad in?": where an item sits, answered from the account's own list (never guessed)
  if (!picking && PARENT_Q.test(message)) {
    const e = resolveReference(message, memory, lastEntities)?.entity || (memory?.focus || null);
    if (!e?.id) return { reply: { text: "Which campaign, ad set or ad do you mean? Name it, or pick one from the list above (the first one, the third one...).", intent: "entity_followup" } };
    if (e.level === "campaign") return { reply: { text: `${e.name} is a campaign, so it is not inside another one. Its ad sets and ads sit inside it.`, intent: "entity_followup", focus: e } };
    const hit = await resolveEntity(ctx, e.name, e.level).catch(() => null);
    const row = (hit?.candidates || []).find((c) => String(c.id) === String(e.id)) || (hit?.candidates || [])[0];
    const parents = { ...(row?.adset ? { adset: row.adset } : {}), ...(row?.campaign ? { campaign: row.campaign } : {}) };
    if (!parents.campaign && !parents.adset) return { reply: { text: `I could not read where ${e.name} sits in this account.`, intent: "entity_followup" } };
    const where = [parents.adset ? `the ad set "${parents.adset}"` : null, parents.campaign ? `the campaign "${parents.campaign}"` : null].filter(Boolean).join(", in ");
    return { reply: { text: `${e.name} is in ${where}.`, intent: "entity_followup", focus: e, parents, memo: `said that ${e.name} sits in ${where}` } };
  }

  // 1. which kind of question is it?
  let kind = null; let rank = null; let mf = null; let compare = null;
  if (picking) { kind = picking.kind || (picking.rank ? "rank" : picking.metrics ? "metrics" : picking.compare ? "compare" : "decision"); rank = picking.rank || null; mf = picking.metrics || null; }
  else {
    rank = rankFrameFromText(message);
    if (rank) kind = "rank";
    else if (DECIDE_Q.test(message)) kind = "decision";
    else {
      const named = mentionsFromText(message);
      if (named.length >= 2 && /\b(vs|versus|compare|compared|against|or|and)\b/i.test(message)) { compare = { mentions: named.slice(0, 2), metrics: null }; kind = "compare"; }
      else { mf = entityMetricsFrame(message, today, memory, lastEntities, lastFrame); if (mf) kind = "metrics"; }
    }
  }
  if (!kind) return null;

  // 2. which item?
  const refEntity = (q) => { const r = resolveReference(q, memory, lastEntities); return r?.entity?.id ? r.entity : null; };
  let mention = null; let entity = null;
  if (picking) {
    if (picking.candidates?.length) {
      const chosen = pickCandidate(message, picking.candidates);
      if (!chosen) return { reply: { text: `I could not tell which of these you mean:\n\n${picking.candidates.map((c, i) => `${i + 1}. ${c.name} (${LVL[c.level]}${c.adset ? `, in the ad set "${c.adset}"` : ""}${c.campaign ? `, campaign "${c.campaign}"` : ""}, ${status(c)})`).join("\n")}\n\nReply with its number, or with part of its ad set name.`, intent: picking.intent, pending: picking, memo: `asked again which item: ${asked}` } };
      entity = chosen;
    } else { mention = { text: String(message).replace(/\b(the|one|please|campaign|ad ?set|adset|ad|called|named|it'?s|its|is)\b/gi, " ").replace(/\s+/g, " ").trim(), level: null }; }
  } else if (kind === "rank") {
    if ((rank.scope?.pronoun || rank.scope?.ref) && !refEntity(message) && resolveReference(message, memory, lastEntities)?.mention) mention = resolveReference(message, memory, lastEntities).mention;
    else if (rank.scope?.pronoun || rank.scope?.ref) { const e = refEntity(message) || (memory?.focus && memory.focus.level !== "ad" ? memory.focus : null); if (!e || e.level === "ad") return { reply: { text: "Which campaign or ad set do you mean? Name it, and I will rank what is inside it.", intent: "ranked_scope" } }; entity = e; }
    else mention = rank.scope;
  } else if (kind === "decision") {
    const named = mentionsFromText(message);
    if (named.length) mention = named[0]; else { entity = refEntity(message); if (!entity) return null; }
  } else if (kind === "metrics") {
    if (mf.ambiguous) return { reply: { text: "Which one do you mean? Name the campaign, ad set or ad, or pick one from the list above (the first one, the third one...).", intent: "entity_metrics" } };
    if (mf.entity) entity = mf.entity; else mention = mf.mention;
  }

  // 3. resolve a name
  let hit = entity ? { status: "found", candidates: [entity] } : null;
  if (!hit && mention?.text) {
    hit = await resolveEntity(ctx, mention.text, mention.level).catch(() => null);
    if (hit?.status === "ambiguous" && kind === "decision" && PAUSE_Q.test(asked)) { const live = hit.candidates.filter((c) => !/PAUSED|ARCHIVED|DELETED/.test(String(c.status))); if (live.length === 1) hit = { status: "found", candidates: live }; else if (live.length > 1) hit = { status: "ambiguous", candidates: live }; }
  }
  const intentFor = { rank: "ranked_scope", decision: "entity_decision", metrics: "entity_metrics", compare: "entity_compare" }[kind];
  const carry = { kind, question: asked, mention: mention?.text || null, mentionLevel: mention?.level || null, rank: rank || undefined, metrics: mf || undefined, compare: compare || undefined };
  if (kind === "compare") {
    const found = [];
    for (const m of compare.mentions) { const h = await resolveEntity(ctx, m.text, m.level).catch(() => null); if (h?.status !== "found") return { reply: { text: h?.status === "ambiguous" ? `More than one item matches "${m.text}". Tell me more of its name and I will compare them.` : `I could not find a campaign, ad set or ad called "${m.text}", so I will not guess. Check the name.`, intent: "entity_compare" } }; found.push(h.candidates[0]); }
    return { apply: { intent: "entity_compare", slots: { entities: found, metrics: entityMetricsFrame(asked, today, memory, lastEntities, lastFrame)?.metrics || null, last_n_days: periodFromText(asked, today) || null, period_defaulted: !periodFromText(asked, today) }, qframe: { task: "compare", status: "found" } } };
  }
  if (hit?.status === "none") return { reply: { text: `I could not find a campaign, ad set or ad called "${mention?.text}" in this ad account, so I will not guess which one you mean. Name it again (or paste more of its name) and I will continue with your question.`, intent: intentFor, pending: { intent: intentFor, ask: "which_entity", candidates: [], ...carry }, memo: `could not find "${mention?.text}"; waiting for the name to answer: ${asked}` }, qframe: { task: kind, status: "none", mention } };
  if (hit?.status === "ambiguous") {
    const list = hit.candidates.map((c, i) => `${i + 1}. ${c.name} (${LVL[c.level]}${c.adset ? `, in the ad set "${c.adset}"` : ""}${c.campaign ? `, campaign "${c.campaign}"` : ""}, ${status(c)})`).join("\n");
    return { reply: { text: `${hit.candidates.length} items carry the name "${mention.text}":\n\n${list}\n\nWhich one? Reply with its number, or with part of its ad set name.`, intent: intentFor, pending: { intent: intentFor, ask: "which_entity", candidates: hit.candidates.slice(0, 6).map((c) => ({ level: c.level, id: c.id, name: c.name, status: c.status, adset: c.adset || null, campaign: c.campaign || null })), ...carry }, memo: `asked which of ${hit.candidates.length} items named ${mention.text} the person means, to answer: ${asked}` } };
  }
  if (hit?.status !== "found") return null;
  const e = hit.candidates[0];
  const words = periodFromText(asked, today);
  if (kind === "rank") return { apply: { intent: "ranked_scope", slots: { ...u.slots, scope: e, rank: rank, last_n_days: rank.last_n_days || carried.last_n_days || 14, period_defaulted: !rank.last_n_days && !carried.last_n_days }, qframe: { task: "rank", status: "found", mention } } };
  if (kind === "decision") return { apply: { intent: "entity_decision", slots: { ...u.slots, entity: e, claims: claimsFromText(asked), last_n_days: words || carried.last_n_days || 14, period_defaulted: !words && !carried.last_n_days }, qframe: { task: "decide", status: "found", mention } } };
  const f = mf || {};
  return { apply: { intent: "entity_metrics", slots: { entity: e, metrics: f.metrics || null, compareAccount: !!f.compareAccount, ...(f.since ? { since: f.since, until: f.until } : carried.since ? { since: carried.since, until: carried.until } : { last_n_days: f.last_n_days || carried.last_n_days || null }) }, qframe: { task: "metrics", status: "found", mention } } };
}

/** A campaign, ad set or ad by its Meta id: { level, id, name, status } | { error } | null. Graph tells the node type itself (metadata=1); asking for fields only some levels have would fail the whole call. */
async function entityById(ctx, id) {
  const o = await graphGet(`/${id}`, ctx.token, { fields: "name,account_id,effective_status", metadata: 1 });
  if (!o?.name) return null;
  if (String(o.account_id || "").replace(/^act_/, "") !== String(ctx.accountId || "").replace(/^act_/, "")) return { error: `${o.name} (${id}) is not in the ad account of this conversation, so I will not read it here.` };
  const type = String(o.metadata?.type || "").toLowerCase();
  const level = type === "ad" ? "ad" : type === "adset" ? "adset" : type === "campaign" ? "campaign" : o.adset_id ? "ad" : o.campaign_id || o.optimization_goal ? "adset" : "campaign";
  return { level, id: String(id), name: o.name, status: String(o.effective_status || "").toLowerCase().replace(/_/g, " ") };
}
