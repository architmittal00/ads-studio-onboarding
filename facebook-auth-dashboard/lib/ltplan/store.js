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

// ── the Google Sheet made for a report: one per ad account, month and report type, shared like the recipient list, so the next report can update that same file ──
let readySheet = null;
async function ensureSheet(sql) {
  readySheet ||= sql`create table if not exists lt_report_sheets (account_id text not null, month text not null, report_type text not null, sheet_id text not null, url text not null, created_by text not null, updated_by text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), primary key (account_id, month, report_type))`;
  await readySheet;
}
export async function getReportSheet(accountId, month, type) {
  const sql = db();
  if (!sql) return null;
  await ensureSheet(sql);
  const r = (await sql`select sheet_id, url, created_by, updated_by, created_at, updated_at from lt_report_sheets where account_id = ${accountId} and month = ${month} and report_type = ${type}`)[0];
  return r ? { sheetId: r.sheet_id, url: r.url, createdBy: r.created_by, updatedBy: r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at } : null;
}
/** Remembers the sheet. `fresh` (a new file was made) starts it over under the new owner; otherwise only who updated it and when change. */
export async function saveReportSheet({ accountId, month, type, sheetId, url, by, fresh }) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensureSheet(sql);
  await sql`insert into lt_report_sheets (account_id, month, report_type, sheet_id, url, created_by, updated_by) values (${accountId}, ${month}, ${type}, ${sheetId}, ${url}, ${by}, ${by})
    on conflict (account_id, month, report_type) do update set sheet_id = excluded.sheet_id, url = excluded.url, updated_by = excluded.updated_by, updated_at = now(), created_by = case when ${!!fresh} then excluded.created_by else lt_report_sheets.created_by end, created_at = case when ${!!fresh} then now() else lt_report_sheets.created_at end`;
}

/** Every saved plan of a month for the given ad accounts (one query). -> [{ accountId, lines, fileName, uploadedBy, uploadedAt }] */
export async function listPlansForMonth(accountIds, month, platform = "meta") {
  const sql = db();
  if (!sql || !accountIds.length) return [];
  await ensure(sql);
  const rows = await sql`select account_id, lines, file_name, uploaded_by, uploaded_at from lt_media_plans where month = ${month} and platform = ${platform} and account_id = any(${accountIds})`;
  return rows.map((r) => ({ accountId: r.account_id, lines: r.lines, fileName: r.file_name, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at }));
}
/** The Google Sheets already made for a month's report, for the given ad accounts. -> [{ accountId, sheetId, url, createdBy, updatedBy, updatedAt }] */
export async function listSheetsForMonth(accountIds, month, type) {
  const sql = db();
  if (!sql || !accountIds.length) return [];
  await ensureSheet(sql);
  const rows = await sql`select account_id, sheet_id, url, created_by, updated_by, updated_at from lt_report_sheets where month = ${month} and report_type = ${type} and account_id = any(${accountIds})`;
  return rows.map((r) => ({ accountId: r.account_id, sheetId: r.sheet_id, url: r.url, createdBy: r.created_by, updatedBy: r.updated_by, updatedAt: r.updated_at }));
}

// ── Meta account <-> Google Ads account pairs: which Google account reports together with a Meta account (one shared list for the team; several Meta accounts may share a Google account) ──
let readyPairs = null;
async function ensurePairs(sql) {
  readyPairs ||= sql`create table if not exists lt_account_pairs (meta_account_id text primary key, google_customer_id text not null, google_login_id text, google_name text, linked_by text not null, linked_at timestamptz not null default now())`;
  await readyPairs;
}
const pairShape = (r) => ({ metaAccountId: r.meta_account_id, googleCustomerId: r.google_customer_id, googleLoginId: r.google_login_id || "", googleName: r.google_name || "", linkedBy: r.linked_by, linkedAt: r.linked_at });
/** The pairs of the given Meta accounts (all pairs when no list is given). */
export async function listPairs(metaAccountIds) {
  const sql = db();
  if (!sql) return [];
  await ensurePairs(sql);
  const rows = metaAccountIds ? await sql`select * from lt_account_pairs where meta_account_id = any(${metaAccountIds})` : await sql`select * from lt_account_pairs`;
  return rows.map(pairShape);
}
export async function getPair(metaAccountId) {
  const sql = db();
  if (!sql) return null;
  await ensurePairs(sql);
  const rows = await sql`select * from lt_account_pairs where meta_account_id = ${metaAccountId}`;
  return rows[0] ? pairShape(rows[0]) : null;
}
export async function savePair({ metaAccountId, googleCustomerId, googleLoginId, googleName, by }) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensurePairs(sql);
  await sql`insert into lt_account_pairs (meta_account_id, google_customer_id, google_login_id, google_name, linked_by) values (${metaAccountId}, ${googleCustomerId}, ${googleLoginId || ""}, ${googleName || ""}, ${by})
    on conflict (meta_account_id) do update set google_customer_id = excluded.google_customer_id, google_login_id = excluded.google_login_id, google_name = excluded.google_name, linked_by = excluded.linked_by, linked_at = now()`;
}
export async function deletePair(metaAccountId) {
  const sql = db();
  if (!sql) throw new Error("The database is not configured here.");
  await ensurePairs(sql);
  await sql`delete from lt_account_pairs where meta_account_id = ${metaAccountId}`;
}
