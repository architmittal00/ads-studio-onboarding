import { neon } from "@neondatabase/serverless";

// Saved media plans, one per ad account, month and platform. Saving again replaces it; the replaced plan is kept in the history table.
let client = null;
let ready = null;
const db = () => {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) return null;
  return (client ||= neon(url));
};
async function ensure(sql) {
  ready ||= Promise.all([
    sql`create table if not exists lt_media_plans (account_id text not null, month text not null, platform text not null, lines jsonb not null, file_name text, uploaded_by text not null, uploaded_at timestamptz not null default now(), primary key (account_id, month, platform))`,
    sql`create table if not exists lt_media_plan_history (id bigserial primary key, account_id text not null, month text not null, platform text not null, lines jsonb not null, file_name text, uploaded_by text, uploaded_at timestamptz, replaced_by text not null, replaced_at timestamptz not null default now())`,
  ]);
  await ready;
}
const shape = (r) => (r ? { accountId: r.account_id, month: r.month, platform: r.platform, lines: r.lines, fileName: r.file_name, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at } : null);

export const storeAvailable = () => !!db();

export async function getPlan(accountId, month, platform = "meta") {
  const sql = db();
  if (!sql) return null;
  await ensure(sql);
  const rows = await sql`select * from lt_media_plans where account_id = ${accountId} and month = ${month} and platform = ${platform}`;
  return shape(rows[0]);
}

/** The months that have a saved plan for an ad account, newest first. */
export async function listMonths(accountId, platform = "meta") {
  const sql = db();
  if (!sql) return [];
  await ensure(sql);
  const rows = await sql`select month, uploaded_by, uploaded_at, file_name from lt_media_plans where account_id = ${accountId} and platform = ${platform} order by month desc`;
  return rows.map((r) => ({ month: r.month, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at, fileName: r.file_name }));
}

/** Saves a plan. A plan that already exists is only replaced with `overwrite`; the old one goes to the history. -> { saved } | { exists: plan } */
export async function savePlan({ accountId, month, platform = "meta", lines, fileName, email, overwrite }) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensure(sql);
  const old = await getPlan(accountId, month, platform);
  if (old && !overwrite) return { exists: old };
  if (old) await sql`insert into lt_media_plan_history (account_id, month, platform, lines, file_name, uploaded_by, uploaded_at, replaced_by) values (${accountId}, ${month}, ${platform}, ${JSON.stringify(old.lines)}::jsonb, ${old.fileName}, ${old.uploadedBy}, ${old.uploadedAt}, ${email})`;
  await sql`insert into lt_media_plans (account_id, month, platform, lines, file_name, uploaded_by) values (${accountId}, ${month}, ${platform}, ${JSON.stringify(lines)}::jsonb, ${fileName || null}, ${email})
    on conflict (account_id, month, platform) do update set lines = excluded.lines, file_name = excluded.file_name, uploaded_by = excluded.uploaded_by, uploaded_at = now()`;
  return { saved: true, replaced: !!old };
}

// ── who gets the report: one shared list per ad account (anyone using the account can add or remove; it changes for everyone) ──
let readyShare = null;
async function ensureShare(sql) {
  readyShare ||= Promise.all([
    sql`create table if not exists lt_report_recipients (account_id text not null, email text not null, added_by text not null, added_at timestamptz not null default now(), primary key (account_id, email))`,
    sql`create table if not exists lt_report_sends (id bigserial primary key, account_id text not null, month text not null, report_type text not null, sent_by text not null, recipients text not null, subject text, status text not null, error text, sent_at timestamptz not null default now())`,
  ]);
  await readyShare;
}

export async function listRecipients(accountId) {
  const sql = db();
  if (!sql) return [];
  await ensureShare(sql);
  const rows = await sql`select email, added_by, added_at from lt_report_recipients where account_id = ${accountId} order by added_at`;
  return rows.map((r) => ({ email: r.email, addedBy: r.added_by, addedAt: r.added_at }));
}
export async function addRecipient(accountId, email, by) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensureShare(sql);
  await sql`insert into lt_report_recipients (account_id, email, added_by) values (${accountId}, ${email}, ${by}) on conflict (account_id, email) do nothing`;
}
export async function removeRecipient(accountId, email) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensureShare(sql);
  await sql`delete from lt_report_recipients where account_id = ${accountId} and email = ${email}`;
}
export async function logSend({ accountId, month, type, by, recipients, subject, status, error }) {
  const sql = db();
  if (!sql) return;
  await ensureShare(sql);
  await sql`insert into lt_report_sends (account_id, month, report_type, sent_by, recipients, subject, status, error) values (${accountId}, ${month}, ${type}, ${by}, ${recipients.join(", ")}, ${subject}, ${status}, ${error || null})`;
}
