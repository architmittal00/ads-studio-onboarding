import { neon } from "@neondatabase/serverless";
import { randomUUID } from "crypto";
import { LIMITS } from "./models";
import { FACT_KEYS, MAX_FACTS, authorTag } from "./accountContext";
import { dropUnansweredQuestions } from "./turns";

// Chat storage: conversations, their messages, and a spend ledger. Everything is keyed by the Google email of the signed-in
// session (never by anything the browser sends). The ledger is what the 5-hour and 7-day allowances are counted from.
let client = null;
let tablesReady = null;

function db() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) return null;
  return (client ||= neon(url));
}

// One round trip when the schema is already there (the normal case on every cold start); otherwise the tables are created side by side,
// then their indexes side by side. (It used to run 18 statements one after another: 1-2 seconds before the first answer.)
async function ensureTables(sql) {
  tablesReady ||= (async () => {
    const [have] = await sql`select to_regclass('public.chat_threads') is not null and to_regclass('public.chat_messages') is not null and to_regclass('public.chat_usage') is not null and to_regclass('public.chat_images') is not null and to_regclass('public.chat_runs') is not null and to_regclass('public.chat_account_facts') is not null as all_there`;
    if (have?.all_there) return;
    await Promise.all([
      sql`create table if not exists chat_threads (
      id text primary key,
      google_email text not null,
      account_id text not null,
      account_name text,
      title text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
      sql`create table if not exists chat_messages (
      id bigserial primary key,
      thread_id text not null,
      role text not null,
      content text not null,
      meta jsonb,
      created_at timestamptz not null default now()
    )`,
      sql`create table if not exists chat_usage (
      id bigserial primary key,
      google_email text not null,
      thread_id text,
      model text,
      cost_usd double precision not null,
      prompt_tokens integer not null default 0,
      completion_tokens integer not null default 0,
      created_at timestamptz not null default now()
    )`,
      sql`create table if not exists chat_images (
      id text primary key,
      google_email text not null,
      thread_id text,
      mime text not null,
      data bytea not null,
      created_at timestamptz not null default now()
    )`,
      sql`create table if not exists chat_runs (
      id text primary key,
      thread_id text not null,
      google_email text not null,
      status text not null default 'running',
      plan jsonb,
      step integer not null default 0,
      status_text text,
      stop_requested boolean not null default false,
      started_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
      sql`create table if not exists chat_account_facts (
      id bigserial primary key,
      account_id text not null,
      fact_key text not null,
      value text not null,
      event_date date,
      added_by text not null,
      source text not null default 'person',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
    ]);
    await Promise.all([
      sql`create index if not exists chat_threads_owner_idx on chat_threads (google_email, updated_at desc)`,
      sql`create index if not exists chat_messages_thread_idx on chat_messages (thread_id, id)`,
      sql`create unique index if not exists chat_runs_one_running on chat_runs (thread_id) where status = 'running'`,
      sql`create index if not exists chat_runs_owner_idx on chat_runs (google_email, status)`,
      sql`create index if not exists chat_account_facts_acct_idx on chat_account_facts (account_id, fact_key)`,
      sql`create index if not exists chat_usage_owner_idx on chat_usage (google_email, created_at desc)`,
    ]);
  })();
  try { await tablesReady; } catch (err) { tablesReady = null; throw err; }
}

async function ready() {
  const sql = db();
  if (!sql) return null;
  await ensureTables(sql);
  return sql;
}

export const chatConfigured = () => !!db();

const r4 = (n) => Math.round(n * 1e4) / 1e4;

/**
 * Pure: one allowance window, from this person's ledger rows (oldest first). A window starts with the first answer after the
 * previous window ended and ends `ms` later (like a 5-hour session), so the reset time is a single clear moment. With no
 * answers in a live window there is nothing to reset: the next answer starts one.
 */
export function windowState(rows, now, { ms, usd, label }) {
  let start = null;
  for (const r of rows) if (start === null || r.at >= start + ms) start = r.at;
  const active = start !== null && now < start + ms;
  const used = active ? rows.filter((r) => r.at >= start).reduce((t, r) => t + r.cost, 0) : 0;
  return {
    used: r4(used), limit: usd, remaining: r4(Math.max(usd - used, 0)), label,
    pct: Math.min(100, Math.round((used / usd) * 100)),
    resetsAt: active ? new Date(start + ms).toISOString() : null,
    full: used >= usd,
  };
}

export async function getAllowance(email) {
  const sql = await ready();
  if (!sql) return null;
  // Window boundaries chain from earlier answers, so replay a long stretch of history (cheap: one small row per answer).
  const since = new Date(Date.now() - LIMITS.week.ms * 9).toISOString();
  const rows = (await sql`select cost_usd, created_at from chat_usage where google_email = ${email} and created_at > ${since} order by created_at asc`)
    .map((r) => ({ cost: Number(r.cost_usd), at: new Date(r.created_at).getTime() }));
  const now = Date.now();
  const fiveHour = windowState(rows, now, LIMITS.fiveHour);
  const week = windowState(rows, now, LIMITS.week);
  const full = [["fiveHour", fiveHour], ["week", week]].filter(([, w]) => w.full);
  // Blocked until every full window has reset.
  const blocked = full.length ? { window: full.sort((x, y) => (y[1].resetsAt || "").localeCompare(x[1].resetsAt || ""))[0][0], resetsAt: full.map(([, w]) => w.resetsAt).filter(Boolean).sort().pop() } : null;
  return { fiveHour, week, blocked, remainingUsd: Math.min(fiveHour.remaining, week.remaining) };
}

/** Message metadata without what an answer cost: money and token counts are ours, not shown to people. */
export function clientMeta(meta) {
  if (!meta) return null;
  const { costUsd, tokens, model, memo, pending, entities, frame, provenance, memory, ...rest } = meta;
  return rest;
}

/** What the browser may see: percentages and reset times only. The dollar limits are ours, never shown to people. */
export function publicAllowance(a) {
  if (!a) return null;
  const w = (x) => ({ pct: x.pct, resetsAt: x.resetsAt, full: x.full });
  return { fiveHour: w(a.fiveHour), week: w(a.week), blocked: a.blocked || null };
}

export async function recordSpend(email, threadId, model, usage) {
  const sql = await ready();
  if (!sql || !usage?.costUsd) return;
  await sql`insert into chat_usage (google_email, thread_id, model, cost_usd, prompt_tokens, completion_tokens)
    values (${email}, ${threadId}, ${model}, ${usage.costUsd}, ${usage.promptTokens || 0}, ${usage.completionTokens || 0})`;
}

export async function listThreads(email) {
  const sql = await ready();
  if (!sql) return null;
  const rows = await sql`select id, account_id, account_name, title, updated_at from chat_threads where google_email = ${email} order by updated_at desc limit 60`;
  return rows.map((r) => ({ id: r.id, accountId: r.account_id, accountName: r.account_name, title: r.title, updatedAt: r.updated_at }));
}

export async function getThread(email, id) {
  const sql = await ready();
  if (!sql) return null;
  const [t] = await sql`select id, account_id, account_name, title from chat_threads where id = ${id} and google_email = ${email}`;
  if (!t) return undefined;
  const msgs = await sql`select id, role, content, meta, created_at from chat_messages where thread_id = ${id} order by id asc limit 200`;
  return {
    thread: { id: t.id, accountId: t.account_id, accountName: t.account_name, title: t.title },
    messages: msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, meta: clientMeta(m.meta), createdAt: m.created_at })),
  };
}

/** Creates the conversation on the first message; later messages must belong to the same person. */
export async function ensureThread(email, { id, accountId, accountName, firstMessage }) {
  const sql = await ready();
  if (!sql) return null;
  if (id) {
    const [t] = await sql`select id, account_id, account_name from chat_threads where id = ${id} and google_email = ${email}`;
    return t ? { id: t.id, accountId: t.account_id, accountName: t.account_name, isNew: false } : undefined;
  }
  const newId = randomUUID();
  const title = firstMessage.replace(/\s+/g, " ").trim().slice(0, 60);
  await sql`insert into chat_threads (id, google_email, account_id, account_name, title) values (${newId}, ${email}, ${accountId}, ${accountName || null}, ${title})`;
  return { id: newId, accountId, accountName, isNew: true };
}

export async function addMessage(threadId, role, content, meta = null) {
  const sql = await ready();
  if (!sql) return null;
  const [row] = await sql`insert into chat_messages (thread_id, role, content, meta) values (${threadId}, ${role}, ${content}, ${meta ? JSON.stringify(meta) : null}::jsonb) returning id, created_at`;
  await sql`update chat_threads set updated_at = now() where id = ${threadId}`;
  return { id: row.id, createdAt: row.created_at };
}

/** The last few turns as plain text, for the model's memory of the conversation. */
export async function recentTurns(threadId, limit = 8) {
  const sql = await ready();
  if (!sql) return { turns: [], pending: null };
  const rows = await sql`select role, content, meta->>'memo' as memo, meta->'pending' as pending, meta->'entities' as entities, meta->'frame' as frame, meta->'provenance' as provenance, meta->'memory' as memory from chat_messages where thread_id = ${threadId} and coalesce(meta->>'failed', '') <> 'true' and coalesce(meta->>'refused', '') <> 'true' and coalesce(meta->>'cancelled', '') <> 'true' and content not like 'I only %' order by id desc limit ${limit}`;
  const ordered = dropUnansweredQuestions(rows.reverse());
  // A question we asked is still open only while our answer is the last thing in the conversation.
  const last = ordered[ordered.length - 1];
  const pending = last?.role === "assistant" && last.pending && typeof last.pending === "object" ? last.pending : null;
  const turns = ordered.map((r) => ({ role: r.role, content: r.role === "assistant" ? `${r.content.slice(0, 700)}${r.content.length > 700 ? " …(earlier answer, shortened)" : ""}${r.memo ? `\n[Notes from that answer, for your memory: ${r.memo}]` : ""}` : r.content }));
  // The most recent answer that listed named ad sets / campaigns / ads: "these five" in a follow-up means those.
  const lastEntities = [...ordered].reverse().find((r) => r.role === "assistant" && r.entities && Array.isArray(r.entities.items) && r.entities.items.length)?.entities || null;
  const lastFrame = [...ordered].reverse().find((r) => r.role === "assistant" && r.frame && typeof r.frame === "object" && r.frame.slots)?.frame || null;
  const lastProvenance = [...ordered].reverse().find((r) => r.role === "assistant")?.provenance || null;
  const lastMemory = [...ordered].reverse().find((r) => r.role === "assistant" && r.memory)?.memory || null;
  return { turns, pending, entities: lastEntities, frame: lastFrame, provenance: lastProvenance, memory: lastMemory };
}

export async function deleteThread(email, id) {
  const sql = await ready();
  if (!sql) return null;
  const owned = await sql`delete from chat_threads where id = ${id} and google_email = ${email} returning id`;
  if (owned.length) await sql`delete from chat_messages where thread_id = ${id}`;
  return owned.length > 0;
}

/** Page screenshots taken by the agent, kept so the answer still shows them when the conversation is reopened. */
export async function saveImage(email, threadId, mime, buffer) {
  const sql = await ready();
  if (!sql) return null;
  const id = randomUUID();
  await sql`delete from chat_images where google_email = ${email} and created_at < now() - interval '45 days'`;
  await sql`insert into chat_images (id, google_email, thread_id, mime, data) values (${id}, ${email}, ${threadId}, ${mime}, decode(${buffer.toString("base64")}, 'base64'))`;
  return id;
}

export async function getImage(email, id) {
  const sql = await ready();
  if (!sql) return null;
  const [row] = await sql`select mime, encode(data, 'base64') as b64 from chat_images where id = ${id} and google_email = ${email}`;
  return row ? { mime: row.mime, buffer: Buffer.from(row.b64, "base64") } : undefined;
}

// ── background runs: an answer keeps being worked on after the browser tab is closed, and can be stopped ──
// A run that has not reported progress for this long is treated as dead (the function was killed).
const STALE = "6 minutes";
const MAX_ACTIVE_RUNS = 3;

export async function startRun(email, threadId) {
  const sql = await ready();
  if (!sql) return null;
  await sql`update chat_runs set status = 'error', updated_at = now() where status = 'running' and updated_at < now() - interval '6 minutes'`;
  const [same] = await sql`select id from chat_runs where thread_id = ${threadId} and status = 'running'`;
  if (same) return { busy: true };
  const [{ n }] = await sql`select count(*)::int as n from chat_runs where google_email = ${email} and status = 'running'`;
  if (n >= MAX_ACTIVE_RUNS) return { tooMany: true };
  const id = randomUUID();
  try {
    await sql`insert into chat_runs (id, thread_id, google_email) values (${id}, ${threadId}, ${email})`;
  } catch (err) {
    if (/unique|duplicate/i.test(String(err?.message))) return { busy: true }; // two sends raced; the other one won
    throw err;
  }
  return { id };
}

export async function patchRun(id, { plan, step, text } = {}) {
  const sql = await ready();
  if (!sql) return;
  await sql`update chat_runs set
    plan = coalesce(${plan ? JSON.stringify(plan) : null}::jsonb, plan),
    step = coalesce(${step ?? null}::int, step),
    status_text = coalesce(${text ?? null}, status_text),
    updated_at = now() where id = ${id}`;
}

export async function finishRun(id, status) {
  const sql = await ready();
  if (!sql) return;
  await sql`update chat_runs set status = ${status}, updated_at = now() where id = ${id}`;
}

export async function stopWasRequested(id) {
  const sql = await ready();
  if (!sql) return false;
  const [r] = await sql`select stop_requested from chat_runs where id = ${id}`;
  return !!r?.stop_requested;
}

export async function requestStop(email, threadId) {
  const sql = await ready();
  if (!sql) return false;
  const rows = await sql`update chat_runs set stop_requested = true where thread_id = ${threadId} and google_email = ${email} and status = 'running' returning id`;
  return rows.length > 0;
}

/** The answer being worked on for this conversation, if any (a dead one is closed and reported once as failed). */
export async function activeRun(email, threadId) {
  const sql = await ready();
  if (!sql) return null;
  const [r] = await sql`select id, status, plan, step, status_text, stop_requested, started_at, updated_at < now() - interval '6 minutes' as stale
    from chat_runs where thread_id = ${threadId} and google_email = ${email} and status = 'running' order by started_at desc limit 1`;
  if (!r) return null;
  if (r.stale) { await sql`update chat_runs set status = 'error', updated_at = now() where id = ${r.id}`; return { status: "error" }; }
  return { status: "running", plan: r.plan, step: r.step, text: r.status_text, stopping: r.stop_requested, startedAt: r.started_at };
}

export async function runningThreadIds(email) {
  const sql = await ready();
  if (!sql) return [];
  const rows = await sql`select thread_id from chat_runs where google_email = ${email} and status = 'running' and updated_at > now() - interval '6 minutes'`;
  return rows.map((r) => r.thread_id);
}

// ── shared account context (see lib/chat/accountContext.js) ──
const factRow = (r, me) => ({ id: Number(r.id), key: r.fact_key, value: r.value, eventDate: r.event_date ? String(r.event_date).slice(0, 10) : null, updatedAt: r.updated_at, mine: !!me && r.added_by === me });

export async function listFacts(accountId, email) {
  const sql = await ready();
  if (!sql) return [];
  const rows = await sql`select id, fact_key, value, to_char(event_date, 'YYYY-MM-DD') as event_date, added_by, updated_at from chat_account_facts where account_id = ${accountId} order by fact_key, event_date nulls last, id`;
  const me = email ? authorTag(email) : null;
  return rows.map((r) => factRow(r, me));
}

/** Single-valued kinds (website, category…) replace the old value; others (offers, site changes) add a line. */
export async function saveFact(accountId, email, { key, value, eventDate, source = "person" }) {
  const sql = await ready();
  if (!sql) return null;
  const me = authorTag(email);
  const [{ n }] = await sql`select count(*)::int as n from chat_account_facts where account_id = ${accountId}`;
  if (FACT_KEYS[key]?.single) await sql`delete from chat_account_facts where account_id = ${accountId} and fact_key = ${key}`;
  else if (n >= MAX_FACTS) throw new Error("This account already has the maximum number of saved facts: remove some first");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(eventDate || "")) ? eventDate : null;
  const [r] = await sql`insert into chat_account_facts (account_id, fact_key, value, event_date, added_by, source) values (${accountId}, ${key}, ${value}, ${date}::date, ${me}, ${source}) returning id, fact_key, value, to_char(event_date, 'YYYY-MM-DD') as event_date, added_by, updated_at`;
  return factRow(r, me);
}

export async function updateFact(accountId, email, id, value) {
  const sql = await ready();
  if (!sql) return null;
  const rows = await sql`update chat_account_facts set value = ${value}, updated_at = now() where id = ${id} and account_id = ${accountId} returning id`;
  return rows.length > 0;
}

export async function deleteFact(accountId, id) {
  const sql = await ready();
  if (!sql) return null;
  const rows = await sql`delete from chat_account_facts where id = ${id} and account_id = ${accountId} returning id`;
  return rows.length > 0;
}

// ── pinned board: widgets a person keeps (a snapshot of the chart as it was when pinned), per person and ad account ──
let pinsReady = null;
async function pinsSql() {
  const sql = db();
  if (!sql) return null;
  pinsReady ||= sql`create table if not exists chat_pins (
    id bigserial primary key,
    google_email text not null,
    account_id text not null,
    source_key text not null,
    title text not null,
    visual jsonb not null,
    created_at timestamptz not null default now(),
    unique (google_email, account_id, source_key)
  )`.catch((err) => { pinsReady = null; throw err; });
  await pinsReady;
  return sql;
}
const MAX_PINS = 60;

export async function listPins(email, accountId) {
  const sql = await pinsSql();
  if (!sql) return null;
  const rows = accountId
    ? await sql`select id, account_id, source_key, title, visual, created_at from chat_pins where google_email = ${email} and account_id = ${accountId} order by id desc limit 100`
    : await sql`select id, account_id, source_key, title, visual, created_at from chat_pins where google_email = ${email} order by id desc limit 100`;
  return rows.map((r) => ({ id: String(r.id), accountId: r.account_id, key: r.source_key, title: r.title, visual: r.visual, createdAt: r.created_at }));
}

export async function addPin(email, accountId, { key, title, visual }) {
  const sql = await pinsSql();
  if (!sql) return null;
  const [{ n }] = await sql`select count(*)::int as n from chat_pins where google_email = ${email}`;
  if (n >= MAX_PINS) throw new Error(`You can pin up to ${MAX_PINS} widgets: unpin some first`);
  const [r] = await sql`insert into chat_pins (google_email, account_id, source_key, title, visual) values (${email}, ${accountId}, ${key}, ${title}, ${JSON.stringify(visual)}::jsonb)
    on conflict (google_email, account_id, source_key) do update set visual = excluded.visual, title = excluded.title returning id, created_at`;
  return { id: String(r.id), accountId, key, title, visual, createdAt: r.created_at };
}

export async function removePin(email, { id, key, accountId }) {
  const sql = await pinsSql();
  if (!sql) return false;
  const rows = id
    ? await sql`delete from chat_pins where google_email = ${email} and id = ${Number(id)} returning id`
    : await sql`delete from chat_pins where google_email = ${email} and account_id = ${accountId} and source_key = ${key} returning id`;
  return rows.length > 0;
}

// ── actions taken from the chat (pause, resume, budget step): what changed, so the card can show "Done" and Undo after a reload ──
let actionsReady = null;
async function actionsSql() {
  const sql = db();
  if (!sql) return null;
  actionsReady ||= sql`create table if not exists chat_actions (
    id bigserial primary key,
    google_email text not null,
    account_id text not null,
    entity_id text not null,
    entry jsonb not null,
    undone boolean not null default false,
    created_at timestamptz not null default now()
  )`.catch((err) => { actionsReady = null; throw err; });
  await actionsReady;
  return sql;
}
export async function logChatAction(email, accountId, entry) {
  const sql = await actionsSql();
  if (!sql) return null;
  const [r] = await sql`insert into chat_actions (google_email, account_id, entity_id, entry) values (${email}, ${accountId}, ${String(entry.id)}, ${JSON.stringify(entry)}::jsonb) returning id`;
  return { id: String(r.id) };
}
export async function getChatAction(email, id) {
  const sql = await actionsSql();
  if (!sql || !/^\d+$/.test(String(id))) return null;
  const [r] = await sql`select id, account_id, entry, undone from chat_actions where id = ${Number(id)} and google_email = ${email}`;
  return r ? { id: String(r.id), accountId: r.account_id, entry: r.entry, undone: r.undone } : null;
}
export async function markChatActionUndone(email, id) {
  const sql = await actionsSql();
  if (!sql) return;
  await sql`update chat_actions set undone = true where id = ${Number(id)} and google_email = ${email}`;
}
/** The person's recent actions on one ad account (newest first), so cards can show what was already done. */
export async function listChatActions(email, accountId) {
  const sql = await actionsSql();
  if (!sql) return [];
  const rows = await sql`select id, entry, undone, created_at from chat_actions where google_email = ${email} and account_id = ${accountId} and created_at > now() - interval '30 days' order by id desc limit 100`;
  return rows.map((r) => ({ id: String(r.id), kind: r.entry.kind, entityId: String(r.entry.id), name: r.entry.name, text: r.entry.text, undone: r.undone, at: r.created_at }));
}
