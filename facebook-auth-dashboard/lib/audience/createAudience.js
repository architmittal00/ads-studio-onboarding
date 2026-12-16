import { graphGet } from "@/lib/facebookGraph";
import { estimateSelection, loadManifest } from "./service";
import { buildConditions, audienceFullName, audienceDescription, pipelineBody } from "./conditions";
import { logCreate } from "./store";

// Creates (or, without `confirm`, only previews) one audience through the audience pipeline (BigQuery -> Meta). Shared by the one-audience
// route, the several-at-once route and, through them, the chat. Returns { status, body } so each route can pass it on as it is.
// The pipeline answers at once ("Audience creation started", a file id) and builds the audience in the background. The person's Meta
// access token goes to the pipeline from here, never to the browser.
const PIPELINE_URL = () => process.env.AUDIENCE_PIPELINE_URL || "https://ads.pickrr.com/audience/create/";
// Audiences can only be uploaded to ad accounts of one business manager (env AUDIENCE_BM_ID to change it).
export const ALLOWED_BM = () => String(process.env.AUDIENCE_BM_ID || "700854316695918");
export const accountInAllowedBm = (account) => String(account?.business?.id || "") === ALLOWED_BM();
export const MIN_PEOPLE = 100; // Meta needs about this many matched people before an audience can be used

export async function createAudience({ session, accountId, audienceName, selection, confirm }) {
  if (!/^act_\d+$/.test(String(accountId || ""))) return { status: 400, body: { error: "A valid ad account is required" } };
  const label = String(audienceName || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!label) return { status: 400, body: { error: "Give the audience a name" } };
  if (label.length > 80) return { status: 400, body: { error: "The audience name can be at most 80 characters" } };
  if (!selection || typeof selection !== "object") return { status: 400, body: { error: "selection is required" } };

  const manifest = await loadManifest();
  if (!manifest) return { status: 409, body: { error: "The audience data has not been uploaded yet, so the size cannot be checked." } };
  const built = buildConditions(selection, manifest);
  if (built.problems.length) return { status: 400, body: { error: built.problems[0], problems: built.problems } };

  // the real account (and its name) from Meta with the person's own token: proves they can use it
  let account;
  try { account = await graphGet(`/${accountId}`, session.accessToken, { fields: "name,account_id,business{id}" }); } catch { return { status: 403, body: { error: "You do not have access to that ad account." } }; }
  if (!accountInAllowedBm(account)) return { status: 403, body: { error: `Audience upload is only available for ad accounts that belong to business ${ALLOWED_BM()}. This ad account does not.` } };
  const fullName = audienceFullName(account.name, label);
  const description = audienceDescription();
  const size = await estimateSelection(selection);
  const preview = { accountId, accountName: account.name, audienceName: fullName, description, conditions: built.conditions, estimate: size.estimate, low: size.low, high: size.high, exact: size.exact, warnings: built.warnings };

  if (!confirm) return { status: 200, body: { sent: false, preview } };
  if (size.high < MIN_PEOPLE) return { status: 400, body: { error: `Only about ${size.estimate} people match, fewer than the ${MIN_PEOPLE} Meta needs. Widen the filters.`, preview } };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  let r, text;
  try {
    r = await fetch(PIPELINE_URL(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pipelineBody({ conditions: built.conditions, accessToken: session.accessToken, audienceName: fullName, accountId, description })),
      signal: ac.signal,
    });
    text = await r.text();
  } catch (e) {
    return { status: 502, body: { error: e.name === "AbortError" ? "The audience pipeline did not answer in time. Check the ad account before trying again, so it is not made twice." : "Could not reach the audience pipeline.", preview } };
  } finally { clearTimeout(timer); }
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!r.ok || !json || json.success === false) {
    return { status: 502, body: { error: `The audience pipeline did not accept it: ${String(json?.message || json?.error || text || `error ${r.status}`).slice(0, 300)}`, preview } };
  }
  const fileId = json.data?.file_id || null;
  try { await logCreate({ email: session.user?.email || "unknown", accountId, audienceName: fullName, conditions: built.conditions, estimate: size.estimate, fileId }); } catch { /* the log is a record, not a gate */ }
  return { status: 200, body: { sent: true, fileId, message: json.message || "Audience creation started", preview } };
}
