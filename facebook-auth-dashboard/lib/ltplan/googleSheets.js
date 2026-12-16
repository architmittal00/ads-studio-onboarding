import crypto from "crypto";

// Makes a real Google Sheet from the report's Excel file, so "Open in Google Sheets" opens the sheet itself. A company service account does it
// (no per-person Google consent): Drive converts the uploaded .xlsx into a Google Sheet (tabs, number formats and merged cells come along), puts it in a
// shared folder and shares it with the person who asked, who opens it by link.
//   GOOGLE_SA_JSON            the service account's key file (the whole JSON as text)
//   GOOGLE_SHEETS_FOLDER_ID   a Drive folder shared with the service account as Editor (the files count against that folder owner's storage)
// The account needs the Drive API turned on in its Google Cloud project.

export const sheetsConfigured = () => !!process.env.GOOGLE_SA_JSON && !!process.env.GOOGLE_SHEETS_FOLDER_ID;
const b64url = (x) => Buffer.from(x).toString("base64url");

export function serviceAccount() {
  let k;
  try { k = JSON.parse(process.env.GOOGLE_SA_JSON || ""); } catch { throw new Error("GOOGLE_SA_JSON is not valid JSON."); }
  if (!k.client_email || !k.private_key) throw new Error("GOOGLE_SA_JSON has no client_email / private_key.");
  return { email: k.client_email, key: String(k.private_key).replace(/\\n/g, "\n") };
}

/** The signed request Google exchanges for an access token (RS256 JWT). Exported for the tests. */
export function signedAssertion({ email, key }, now = Math.floor(Date.now() / 1000), scope = "https://www.googleapis.com/auth/drive") {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: email, scope, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3300 }));
  const sig = crypto.createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
  return `${head}.${body}.${b64url(sig)}`;
}

async function accessToken() {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(serviceAccount()) }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`Google did not accept the service account (${String(j.error_description || j.error || res.status).slice(0, 120)}).`);
  return j.access_token;
}

/** The multipart body Drive wants: the file's details, then the .xlsx bytes. Exported for the tests. */
export function multipartBody(metadata, bytes, boundary) {
  const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`);
  return Buffer.concat([head, Buffer.from(bytes), Buffer.from(`\r\n--${boundary}--`)]);
}

/** Creates the sheet and shares it with `shareWith` (an email). -> { id, url } */
export async function createSheetFromXlsx({ name, bytes, shareWith }) {
  const token = await accessToken();
  const boundary = `sentinel${crypto.randomBytes(8).toString("hex")}`;
  const up = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink", {
    method: "POST", signal: AbortSignal.timeout(40000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body: multipartBody({ name, mimeType: "application/vnd.google-apps.spreadsheet", parents: [process.env.GOOGLE_SHEETS_FOLDER_ID] }, bytes, boundary),
  });
  const file = await up.json().catch(() => ({}));
  if (!up.ok || !file.id) throw new Error(`Google Drive did not create the sheet (${String(file.error?.message || up.status).slice(0, 160)}).`);
  if (shareWith) {
    const sh = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}/permissions?supportsAllDrives=true&sendNotificationEmail=false`, {
      method: "POST", signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "user", role: "writer", emailAddress: shareWith }),
    });
    if (!sh.ok) { const e = await sh.json().catch(() => ({})); throw new Error(`The sheet was made but could not be shared with ${shareWith} (${String(e.error?.message || sh.status).slice(0, 120)}).`); }
  }
  return { id: file.id, url: file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}/edit` };
}
