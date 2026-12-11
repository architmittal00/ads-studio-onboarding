import { graphGet, graphPost } from "../facebookGraph";
import { entityActionRow, recordRecActions } from "../recLogDb";

// Actions a person can take from the chat: pause or resume a campaign / ad set / ad, or raise or cut its own budget by a percentage.
// Rules that make this safe to hand to a model's suggestion:
//  - nothing runs without an explicit confirm (the card's Confirm button, or a typed "yes" to a proposal), after a preview of the exact change;
//  - the entity must belong to the ad account the conversation is about (checked against Meta, never trusted from the browser);
//  - a budget moves by at most MAX_PCT either way in one step (bigger jumps reset learning and are rarely what was meant);
//  - the outcome is read back from Meta, written to the audit table (recommendation_actions, source "chat") and can be undone.

export const MAX_PCT = 50;
export const KINDS = ["pause", "resume", "budget"];
const LEVELS = ["campaign", "adset", "ad"];
const ID = /^\d{5,}$/;

/** A spec from the browser or the model, cleaned to values the executor accepts; null when it is not a usable action. */
export function cleanDo(d) {
  if (!d || typeof d !== "object") return null;
  const kind = KINDS.includes(d.kind) ? d.kind : null;
  const level = LEVELS.includes(d.level) ? d.level : null;
  if (!kind || !level) return null;
  const out = { kind, level, id: ID.test(String(d.id || "")) ? String(d.id) : null, name: typeof d.name === "string" ? d.name.slice(0, 200) : "" };
  if (kind === "budget") {
    const pct = Number(d.pct);
    if (!Number.isFinite(pct) || pct === 0 || Math.abs(pct) > MAX_PCT) return null;
    out.pct = Math.round(pct * 10) / 10;
  }
  return out;
}

/** What the model may suggest in an action item ("do": {type, level, name, pct}) as a spec without an id yet (the id comes from the evidence, never from the model). */
export function specFromModel(d) {
  if (!d || typeof d !== "object") return null;
  const type = String(d.type || d.kind || "").toLowerCase();
  const level = String(d.level || "").toLowerCase().replace("ad set", "adset").replace("ad_set", "adset");
  const name = typeof d.name === "string" ? d.name.trim() : "";
  if (!name || !LEVELS.includes(level)) return null;
  if (type === "pause") return { kind: "pause", level, id: null, name };
  if (type === "resume" || type === "activate") return { kind: "resume", level, id: null, name };
  if (type === "raise_budget" || type === "cut_budget" || type === "budget") {
    let pct = Math.abs(Number(d.pct));
    if (!Number.isFinite(pct) || pct <= 0) return null;
    pct = Math.min(pct, MAX_PCT);
    return { kind: "budget", level, id: null, name, pct: type === "cut_budget" || Number(d.pct) < 0 ? -pct : pct };
  }
  return null;
}

/** Ids and names of the campaigns, ad sets and ads the evidence of this answer contains: an action may only point at one of these. */
export function entityRegistry(results) {
  const reg = [];
  const add = (level, id, name) => { if (ID.test(String(id || "")) && name) reg.push({ level, id: String(id), name: String(name).replace(/\s+\(in .*\)$/, "") }); };
  for (const r of results || []) {
    const d = r.data || {};
    if (r.name === "get_performance" && ["campaign", "adset", "ad"].includes(r.args?.level)) for (const x of d.rows || []) add(r.args.level, x.id, x.name);
    if (r.name === "list_entities") for (const x of d.items || []) add(d.level, x.id, x.name);
    if (r.name === "get_cart_leak") for (const x of d.worst_overall || []) if (x.id && (x.kind === "campaign" || x.kind === "adset")) add(x.kind, x.id, x.name);
  }
  return reg;
}

/** The id for a named entity when exactly one entity of that level has that name in the evidence. null when unknown or ambiguous. */
export function resolveId(reg, level, name) {
  const k = String(name || "").trim().toLowerCase();
  const hits = [...new Map(reg.filter((e) => e.level === level && e.name.trim().toLowerCase() === k).map((e) => [e.id, e])).values()];
  return hits.length === 1 ? hits[0].id : null;
}

const symbolFor = (currency, n) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 0 }).format(n); } catch { return `${Math.round(n)}`; } };
const FIELDS = { campaign: "name,status,effective_status,account_id,daily_budget,lifetime_budget", adset: "name,status,effective_status,account_id,daily_budget,lifetime_budget", ad: "name,status,effective_status,account_id" };
const plainAcct = (x) => String(x || "").replace(/^act_/, "");
const label = (level) => ({ campaign: "campaign", adset: "ad set", ad: "ad" }[level]);

async function load(token, accountId, spec) {
  const e = await graphGet(`/${spec.id}`, token, { fields: FIELDS[spec.level] });
  if (plainAcct(e.account_id) !== plainAcct(accountId)) throw Object.assign(new Error("That item does not belong to the ad account of this conversation."), { user: true });
  return e;
}

/**
 * What the action would change, computed from the entity as it is now. -> { ok, entity, change: { field, from, to, text }, error }
 * `change.params` is what would be sent to Meta (never shown to the model or the browser as a command).
 */
export async function previewAction({ token, accountId, spec, currency }) {
  const s = cleanDo(spec);
  if (!s || !s.id) return { ok: false, error: "I cannot tell exactly which item this is, so I will not change it." };
  let e;
  try { e = await load(token, accountId, s); } catch (err) { return { ok: false, error: err.user ? err.message : `Could not read this ${label(s.level)} from Meta: ${err.message || "error"}` }; }
  const entity = { id: s.id, name: e.name || s.name, level: s.level, status: e.status, effective_status: e.effective_status };
  if (["ARCHIVED", "DELETED"].includes(e.status)) return { ok: false, entity, error: `This ${label(s.level)} is ${String(e.status).toLowerCase()}, so it cannot be changed.` };
  if (s.kind === "pause") {
    if (e.status === "PAUSED") return { ok: false, entity, error: `${entity.name} is already paused.` };
    return { ok: true, entity, change: { field: "status", from: "ACTIVE", to: "PAUSED", params: { status: "PAUSED" }, text: `Pause this ${label(s.level)}. It stops delivering and spending right away.` } };
  }
  if (s.kind === "resume") {
    if (e.status === "ACTIVE") return { ok: false, entity, error: `${entity.name} is already active.` };
    return { ok: true, entity, change: { field: "status", from: "PAUSED", to: "ACTIVE", params: { status: "ACTIVE" }, text: `Turn this ${label(s.level)} back on. It starts delivering again.` } };
  }
  const field = e.daily_budget ? "daily_budget" : e.lifetime_budget ? "lifetime_budget" : null;
  if (!field) return { ok: false, entity, error: s.level === "ad" ? "Ads have no budget of their own." : `This ${label(s.level)} has no budget of its own (its budget is set at the ${s.level === "adset" ? "campaign" : "ad set"} level), so there is nothing to change here.` };
  const cur = Number(e[field]);
  const next = Math.round(cur * (1 + s.pct / 100));
  if (!(next > 0) || next === cur) return { ok: false, entity, error: "That change would not alter the budget." };
  const per = field === "daily_budget" ? "/day" : " lifetime";
  return { ok: true, entity, change: { field, from: cur, to: next, params: { [field]: next }, text: `${s.pct > 0 ? "Raise" : "Cut"} the ${field === "daily_budget" ? "daily" : "lifetime"} budget from ${symbolFor(currency, cur / 100)}${per} to ${symbolFor(currency, next / 100)}${per} (${s.pct > 0 ? "+" : ""}${s.pct}%).`, fromText: `${symbolFor(currency, cur / 100)}${per}`, toText: `${symbolFor(currency, next / 100)}${per}` } };
}

/** Runs a confirmed action: preview again (so a stale card cannot do the wrong thing), write to Meta, read it back, record it. */
export async function executeAction({ token, accountId, email, spec, currency, log }) {
  const pv = await previewAction({ token, accountId, spec, currency });
  if (!pv.ok) return pv;
  const s = cleanDo(spec);
  const row = (error) => entityActionRow({ entityId: s.id, action: pv.change.field === "status" ? (s.kind === "pause" ? "pause" : "activate") : pv.change.field === "lifetime_budget" ? "set_lifetime_budget" : "set_daily_budget", value: pv.change.field === "status" ? undefined : pv.change.to, rec: { entityType: s.level, entityName: pv.entity.name, accountId, source: "chat", screen: "Ask Sentinel", oldBudget: pv.change.field === "status" ? undefined : pv.change.from, oldStatus: pv.change.field === "status" ? pv.change.from : undefined }, error });
  try {
    await graphPost(`/${s.id}`, token, pv.change.params);
  } catch (err) {
    await recordRecActions({ googleEmail: email }, [row(err.message || "Request failed")]);
    return { ok: false, entity: pv.entity, error: `Meta did not accept the change: ${err.message || "error"}` };
  }
  let after = null;
  try { after = await graphGet(`/${s.id}`, token, { fields: FIELDS[s.level] }); } catch { /* the write went through; the read-back is a check, not a requirement */ }
  await recordRecActions({ googleEmail: email }, [row(null)]);
  const confirmed = !after ? null : pv.change.field === "status" ? after.status === pv.change.to : Number(after[pv.change.field]) === pv.change.to;
  const entry = { kind: s.kind, level: s.level, id: s.id, name: pv.entity.name, field: pv.change.field, from: pv.change.from, to: pv.change.to, text: pv.change.text };
  const saved = log ? await log(entry) : null;
  return { ok: true, entity: pv.entity, change: { field: pv.change.field, from: pv.change.from, to: pv.change.to, text: pv.change.text }, confirmed, actionId: saved?.id || null, done: doneText(entry, confirmed) };
}

const doneText = (e, confirmed) => `${e.kind === "pause" ? "Paused" : e.kind === "resume" ? "Turned back on" : "Budget changed"}: ${e.name}.${confirmed === false ? " Meta did not show the new value yet; check it in Custom Views." : ""}`;

/** Puts an earlier chat action back (status or budget to what it was), after checking the entity still matches what the action left. */
export async function undoAction({ token, accountId, email, entry }) {
  const field = entry.field;
  const s = { id: String(entry.id), level: entry.level };
  let e;
  try { e = await load(token, accountId, s); } catch (err) { return { ok: false, error: err.user ? err.message : `Could not read this item from Meta: ${err.message || "error"}` }; }
  const cur = field === "status" ? e.status : Number(e[field]);
  if (String(cur) !== String(entry.to)) return { ok: false, error: `${e.name} has been changed since (now ${field === "status" ? String(cur).toLowerCase() : "a different budget"}), so I will not undo over that.` };
  try { await graphPost(`/${s.id}`, token, { [field]: entry.from }); } catch (err) { return { ok: false, error: `Meta did not accept the undo: ${err.message || "error"}` }; }
  const action = field === "status" ? (entry.from === "PAUSED" ? "pause" : "activate") : field === "lifetime_budget" ? "set_lifetime_budget" : "set_daily_budget";
  await recordRecActions({ googleEmail: email }, [entityActionRow({ entityId: s.id, action, value: field === "status" ? undefined : entry.from, rec: { entityType: s.level, entityName: e.name, accountId, source: "chat-undo", screen: "Ask Sentinel", oldBudget: field === "status" ? undefined : entry.to, oldStatus: field === "status" ? entry.to : undefined } })]);
  return { ok: true, done: `Undone: ${e.name} is back to ${field === "status" ? String(entry.from).toLowerCase() : "its earlier budget"}.` };
}

/**
 * Gives each action item that carries a model suggestion ("do") a runnable spec, or removes it. The id is never taken from the model: it must be
 * an id from this answer's own data, or (one lookup per name, at most 4) the single item of that level with exactly that name.
 */
export async function resolveActions(items, results, lookup) {
  const reg = entityRegistry(results);
  let lookups = 0;
  const out = [];
  for (const a of items) {
    const { do: raw, ...rest } = a;
    const spec = specFromModel(raw);
    if (!spec) { out.push(rest); continue; }
    let id = resolveId(reg, spec.level, spec.name);
    if (!id && lookup && lookups < 4) { lookups += 1; try { id = await lookup(spec.level, spec.name); } catch { id = null; } }
    const clean = id ? cleanDo({ ...spec, id }) : null;
    out.push(clean ? { ...rest, do: clean } : rest);
  }
  return out;
}

const ACTION_TITLE = (spec, text) => ({ pause: `Pause ${spec.name}`, resume: `Turn ${spec.name} back on`, budget: `${spec.pct > 0 ? "Raise" : "Cut"} the budget of ${spec.name} by ${Math.abs(spec.pct)}%` }[spec.kind] || text);

/**
 * "Pause the LAL campaign": find the one item the words point at and preview the change. Never runs it.
 * search(level, text) -> [{ id, name, status }]. -> { text, spec, item } to confirm, or { text } when it cannot go ahead (not found, several matches, refused).
 */
export async function proposeFromChat({ token, accountId, slots, currency, search, userText = "" }) {
  const kind = { pause: "pause", resume: "resume", raise_budget: "budget", cut_budget: "budget" }[slots.action];
  if (slots?.name) slots = { ...slots, name: String(slots.name).replace(/^(the\s+)?(whole|entire|complete|full|all of)\s+(of\s+)?(the\s+)?/i, "").replace(/\s+(campaign|ad ?set|ad)$/i, "").trim() || slots.name };
  if (!kind || !slots.name) return { text: "Tell me what to do and to which campaign, ad set or ad, for example \"pause the LAL CBO campaign\" or \"raise the budget of the Interest ABO ad set by 15%\"." };
  const levels = slots.level ? [slots.level] : ["campaign", "adset", "ad"];
  const found = [];
  for (const level of levels) for (const x of await search(level, slots.name)) found.push({ ...x, level });
  const exact = found.filter((x) => String(x.name).trim().toLowerCase() === slots.name.trim().toLowerCase());
  const hits = exact.length ? exact : found;
  if (!hits.length) return { text: `I could not find a campaign, ad set or ad with "${slots.name}" in its name in this ad account. Check the name and try again.` };
  if (hits.length > 1) return { text: `More than one item matches "${slots.name}", and I will not guess which to change:\n\n${hits.slice(0, 6).map((x) => `- ${x.name} (${label(x.level)}, ${String(x.status || "").toLowerCase().replace(/_/g, " ")})`).join("\n")}\n\nTell me which one, using more of its name${slots.level ? "" : " and whether it is a campaign, ad set or ad"}.` };
  const hit = hits[0];
  let pct = null;
  let note = "";
  if (kind === "budget") {
    // "set the budget to 1,00,000": an exact amount is not a percent, and guessing a 10% step would change something the person did not ask for
    if (!slots.pct && /\b(to|at|=)\s*(₹|rs\.?|inr)?\s*\d[\d,]*(\.\d+)?\s*(k|lakh|lac|cr|crore)?\b/i.test(userText)) return { text: `You gave an exact amount. I change a budget in percentage steps (at most ${MAX_PCT}% at a time), so say how much to raise or cut it by, for example "raise it by 20%". I have not changed anything.` };
    pct = slots.pct || 10;
    if (!slots.pct) note = " You did not give a percentage, so I used 10%, the usual safe step.";
    if (pct > MAX_PCT) return { text: `I change a budget by at most ${MAX_PCT}% in one step. Tell me a smaller step, or do it in two steps a few days apart.` };
    if (slots.action === "cut_budget") pct = -pct;
  }
  const spec = cleanDo({ kind, level: hit.level, id: hit.id, name: hit.name, ...(pct ? { pct } : {}) });
  const pv = await previewAction({ token, accountId, spec, currency });
  if (!pv.ok) return { text: pv.error };
  return { text: `Here is the change, not made yet:\n\n**${pv.entity.name}** (${label(hit.level)})\n\n${pv.change.text}${note}\n\nPress Confirm below, or reply "yes" to go ahead, or "no" to cancel.`, spec, item: { priority: "high", title: ACTION_TITLE(spec), why: "You asked for this change.", how: pv.change.text, expected: "", where: "", do: spec, ask: true } };
}
