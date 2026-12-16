import { neon } from "@neondatabase/serverless";

// Where the audience builder's data lives: the files built in audience-builder/ (manifest, exact tables, sketches), one row per file,
// and a log of every audience created from the app. Uploaded by an admin from the Audience Builder page; read by the estimate.
let client = null;
let ready = null;

function db() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) return null;
  return (client ||= neon(url));
}

async function ensure(sql) {
  ready ||= Promise.all([
    sql`create table if not exists audience_data (key text primary key, body text not null, updated_at timestamptz not null default now())`,
    sql`create table if not exists audience_log (id bigserial primary key, google_email text not null, account_id text not null, audience_name text not null, conditions text not null, estimate bigint, file_id text, created_at timestamptz not null default now())`,
  ]);
  await ready;
}

const cache = new Map(); // key -> { at, body }  (per server instance; the data only changes when an admin uploads)
const TTL_MS = 10 * 60 * 1000;

export const storeAvailable = () => !!db();

/** Saves files: [{ key, body }]. Replaces a file with the same key. */
export async function putMany(items) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensure(sql);
  for (let i = 0; i < items.length; i += 8) {
    await Promise.all(items.slice(i, i + 8).map((it) => sql`insert into audience_data (key, body) values (${it.key}, ${it.body}) on conflict (key) do update set body = excluded.body, updated_at = now()`));
  }
  for (const it of items) cache.delete(it.key);
  return items.length;
}

/** One file's text, or null when it was never uploaded. */
export async function getData(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.body;
  const sql = db();
  if (!sql) return null;
  await ensure(sql);
  const rows = await sql`select body from audience_data where key = ${key}`;
  const body = rows[0]?.body ?? null;
  if (body !== null) cache.set(key, { at: Date.now(), body });
  return body;
}

export async function getJson(key) {
  const body = await getData(key);
  return body == null ? null : JSON.parse(body);
}

/** Records an audience that was sent to the pipeline (who, where, what, how big it was estimated to be). */
export async function logCreate({ email, accountId, audienceName, conditions, estimate, fileId }) {
  const sql = db();
  if (!sql) return;
  await ensure(sql);
  await sql`insert into audience_log (google_email, account_id, audience_name, conditions, estimate, file_id) values (${email}, ${accountId}, ${audienceName}, ${conditions}, ${estimate ?? null}, ${fileId ?? null})`;
}

// The audiences the planner last suggested to a person, by name: so a later "create these" (in the chat, a turn later) uses the exact selection
// that was sized, never one the model rebuilt from memory.
const planKey = (email, name) => `plan/${String(email).toLowerCase()}/${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80)}`;

export async function rememberPlan(email, suggestions) {
  if (!db() || !email) return;
  await putMany((suggestions || []).map((s) => ({ key: planKey(email, s.name), body: JSON.stringify({ name: s.name, selection: s.selection, at: Date.now() }) })));
}

/** The selection last suggested to this person under that name, or null. */
export async function recallPlan(email, name) {
  if (!db() || !email) return null;
  const hit = await getJson(planKey(email, name));
  return hit?.selection || null;
}
