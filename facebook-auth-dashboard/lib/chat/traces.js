import { neon } from "@neondatabase/serverless";

// A full record of what one answer was built from: the question, what the understanding step made of it, every data result, the charts and the written answer.
// It exists so a bad answer can be replayed against new code without asking Meta or a model again (lib/chat/replay.js), and turned into a regression test.
// Owner-only to read (GET /api/chat/eval?traces=1 and ?trace=<id>). Soft-fails: a database problem must never fail an answer.
let client = null;
let ready = null;
const db = () => { const url = process.env.DATABASE_URL || process.env.POSTGRES_URL; return url ? (client ||= neon(url)) : null; };
async function table() {
  const sql = db();
  if (!sql) return null;
  ready ||= sql`create table if not exists chat_traces (
    id bigserial primary key,
    created_at timestamptz not null default now(),
    google_email text not null,
    account_id text not null,
    thread_id text,
    message_id bigint,
    question text not null,
    intent text,
    payload jsonb not null
  )`.catch((e) => { ready = null; throw e; });
  await ready;
  return sql;
}

const MAX_BYTES = 900000;
/** The capture, cut to a size the database takes: the biggest data results are dropped last-to-first until it fits. */
export function fitCapture(c) {
  let out = c;
  const size = (x) => JSON.stringify(x).length;
  if (size(out) <= MAX_BYTES) return out;
  out = { ...c, results: c.results.map((r) => ({ ...r })), truncated: true };
  const order = out.results.map((r, i) => [i, size(r.data)]).sort((a, b) => b[1] - a[1]);
  for (const [i] of order) { if (size(out) <= MAX_BYTES) break; out.results[i] = { ...out.results[i], data: { dropped: "too large to keep" } }; }
  return out;
}

export async function saveTrace({ email, accountId, threadId, messageId, capture }) {
  try {
    const sql = await table();
    if (!sql || !capture) return null;
    const payload = fitCapture(capture);
    const [r] = await sql`insert into chat_traces (google_email, account_id, thread_id, message_id, question, intent, payload) values (${email}, ${accountId}, ${threadId || null}, ${messageId || null}, ${String(capture.question || "").slice(0, 500)}, ${capture.intent || null}, ${JSON.stringify(payload)}::jsonb) returning id`;
    return String(r.id);
  } catch (e) { console.error("saveTrace failed:", e?.message); return null; }
}
export async function listTraces(limit = 40) {
  const sql = await table();
  if (!sql) return [];
  const rows = await sql`select id, created_at, google_email, account_id, question, intent from chat_traces order by id desc limit ${limit}`;
  return rows.map((r) => ({ id: String(r.id), at: r.created_at, email: r.google_email, accountId: r.account_id, question: r.question, intent: r.intent }));
}
export async function getTrace(id) {
  const sql = await table();
  if (!sql || !/^\d+$/.test(String(id))) return null;
  const [r] = await sql`select id, created_at, question, payload from chat_traces where id = ${Number(id)}`;
  return r ? { id: String(r.id), at: r.created_at, question: r.question, capture: r.payload } : null;
}
