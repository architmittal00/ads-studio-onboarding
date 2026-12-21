// "Open in Google Sheets" for the report: runs in the browser, like the Launch Ad "Choose from Google Drive" button (launch-ad/lib/google-drive.ts) and with the
// same Google keys. Google's sign-in pop-up asks the person for access to only the files this app creates for them (drive.file); the report's Excel file is
// then uploaded to THEIR Drive and Google converts it into a Google Sheet (tabs, number formats, merged cells come along). Nothing goes through our server and
// the token is never stored. Needs NEXT_PUBLIC_GOOGLE_CLIENT_ID (the Drive API is already on for the project because the picker uses it).

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
export const sheetDriveConfigured = () => !!CLIENT_ID;
/** Who every report sheet is shared with (can edit) as soon as it is made or updated, besides its maker. Comma list; override with NEXT_PUBLIC_LT_SHEET_SHARE. */
export const DEFAULT_SHEET_SHARE = (process.env.NEXT_PUBLIC_LT_SHEET_SHARE || "archit.mittal@pickrr.com").split(",").map((e) => e.trim()).filter(Boolean);

/** Gives each address edit access to the file (no notification email). -> { shared: [emails], failed: [emails] }; the maker's own address and any Drive refusal land in failed, never throw. */
async function shareWith(id, token, emails) {
  const shared = [], failed = [];
  for (const emailAddress of emails) {
    try {
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/permissions?sendNotificationEmail=false`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "user", role: "writer", emailAddress }),
      });
      (r.ok ? shared : failed).push(emailAddress);
    } catch { failed.push(emailAddress); }
  }
  return { shared, failed };
}

let gis = null;
/** Loads Google's sign-in script (call early, e.g. when the report appears, so the click that follows can open the pop-up at once). */
export function loadGoogleSignIn() {
  gis ||= new Promise((resolve, reject) => {
    if (typeof window === "undefined") return reject(new Error("no window"));
    if (window.google?.accounts?.oauth2) return resolve();
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client"; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gis = null; reject(new Error("Could not load Google sign-in. Check your connection or ad blocker.")); };
    document.head.appendChild(s);
  });
  return gis;
}

let cached = null; // { token, until }: Google's token lasts about an hour, so a batch of sheets asks the person once
function accessToken() {
  if (cached && cached.until > Date.now()) return Promise.resolve(cached.token);
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE,
      callback: (r) => {
        if (!r?.access_token) return reject(new Error(r?.error === "access_denied" ? "Google Drive access was not allowed." : `Could not sign in to Google${r?.error ? ` (${r.error}${r.error_description ? `: ${String(r.error_description).slice(0, 120)}` : ""})` : ""}.`));
        cached = { token: r.access_token, until: Date.now() + Math.max(60, (Number(r.expires_in) || 3600) - 120) * 1000 };
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e?.type === "popup_closed" ? "cancelled" : e?.type === "popup_failed_to_open" ? "Your browser blocked Google's sign-in pop-up. Allow pop-ups for this site (the icon in the address bar) and press the button again." : `Could not sign in to Google${e?.type ? ` (${e.type})` : ""}.`)),
    });
    client.requestAccessToken({ prompt: "" });
  });
}
/** True when a Google token is already held, so a click can open another tab and still leave Google's sign-in pop-up out of it. */
export const hasDriveToken = () => !!cached && cached.until > Date.now();
/** Asks for Google access now (call it straight from a click) so a batch of sheets can follow without another pop-up. Throws Error("cancelled") if they close it. */
export async function driveSignIn() { await loadGoogleSignIn(); await accessToken(); }

/** The multipart body Drive wants: the file's details, then the .xlsx bytes (a Blob). Exported for the tests. */
export function driveUploadBody(metadata, bytes, boundary) {
  return new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`,
  ]);
}

/**
 * Replaces the content of a Google Sheet this app made earlier (same file, same link) with fresh Excel bytes; Google converts them again. -> { id, url }.
 * Throws Error("missing") when the file is gone or is not one this person can change (it was made by someone else, or deleted), Error("cancelled") on a closed pop-up.
 */
export async function updateSheetInMyDrive({ id, bytes, name, share = DEFAULT_SHEET_SHARE }) {
  await loadGoogleSignIn();
  const token = await accessToken();
  const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media&fields=id,webViewLink,trashed`, {
    method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, body: bytes,
  });
  const file = await res.json().catch(() => ({}));
  if (res.status === 404 || res.status === 403 || file.trashed) throw new Error("missing");
  if (!res.ok || !file.id) throw new Error(`Google Drive did not update the sheet (${String(file.error?.message || res.status).slice(0, 140)}).`);
  if (name) await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name }) }).catch(() => {});   // the name carries the update date
  return { id: file.id, url: file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}/edit`, ...(await shareWith(file.id, token, share)) };
}

/** Uploads the Excel bytes to the person's own Drive as a Google Sheet. -> { id, url } ; throws Error("cancelled") when they close the pop-up. */
export async function createSheetInMyDrive({ name, bytes, share = DEFAULT_SHEET_SHARE }) {
  await loadGoogleSignIn();
  const token = await accessToken();
  const boundary = `sentinel${Math.random().toString(36).slice(2)}${Date.now()}`;
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body: driveUploadBody({ name, mimeType: "application/vnd.google-apps.spreadsheet" }, bytes, boundary),
  });
  const file = await res.json().catch(() => ({}));
  if (!res.ok || !file.id) throw new Error(res.status === 403 ? "Google Drive would not let this app create the sheet. Check that the Drive API is on for the project." : `Google Drive did not create the sheet (${String(file.error?.message || res.status).slice(0, 140)}).`);
  return { id: file.id, url: file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}/edit`, ...(await shareWith(file.id, token, share)) };
}
