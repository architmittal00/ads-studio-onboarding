import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { graphGet } from "@/lib/facebookGraph";
import { estimateSelection, loadManifest } from "@/lib/audience/service";
import { buildConditions, audienceFullName, audienceDescription, pipelineBody } from "@/lib/audience/conditions";
import { logCreate } from "@/lib/audience/store";

// Creates an audience in an ad account through the audience pipeline (BigQuery -> Meta).
//   body: { accountId: "act_123", audienceName: "Healthy food", selection: {...}, confirm: true }
// Without `confirm: true` nothing is sent: the response is the exact request (without the token) and the estimated size.
// The pipeline answers at once ("Audience creation started", a file id) and builds the audience in the background: the audience
// shows up in the ad account later (see ./status). The person's Meta access token goes to the pipeline from here, never to the browser.
const PIPELINE_URL = () => process.env.AUDIENCE_PIPELINE_URL || "https://ads.pickrr.com/audience/create/";
const MIN_PEOPLE = 100; // Meta needs about this many matched people before an audience can be used

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const session = await getServerSession(req, res, authOptions);
  if (!session?.accessToken) return res.status(401).json({ error: "Not authenticated" });

  const { accountId, audienceName, selection, confirm } = req.body || {};
  if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ error: "A valid ad account is required" });
  const label = String(audienceName || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!label) return res.status(400).json({ error: "Give the audience a name" });
  if (label.length > 80) return res.status(400).json({ error: "The audience name can be at most 80 characters" });
  if (!selection || typeof selection !== "object") return res.status(400).json({ error: "selection is required" });

  try {
    const manifest = await loadManifest();
    if (!manifest) return res.status(409).json({ error: "The audience data has not been uploaded yet, so the size cannot be checked." });
    const built = buildConditions(selection, manifest);
    if (built.problems.length) return res.status(400).json({ error: built.problems[0], problems: built.problems });

    // the real account (and its name) from Meta with the person's own token: proves they can use it
    let account;
    try { account = await graphGet(`/${accountId}`, session.accessToken, { fields: "name,account_id" }); } catch { return res.status(403).json({ error: "You do not have access to that ad account." }); }
    const fullName = audienceFullName(account.name, label);
    const description = audienceDescription();
    const size = await estimateSelection(selection);
    const preview = { accountId, accountName: account.name, audienceName: fullName, description, conditions: built.conditions, estimate: size.estimate, low: size.low, high: size.high, exact: size.exact, warnings: built.warnings };

    if (!confirm) return res.status(200).json({ sent: false, preview });
    if (size.high < MIN_PEOPLE) return res.status(400).json({ error: `Only about ${size.estimate} people match, fewer than the ${MIN_PEOPLE} Meta needs. Widen the filters.`, preview });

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
      return res.status(502).json({ error: e.name === "AbortError" ? "The audience pipeline did not answer in time. Check the ad account before trying again, so it is not made twice." : "Could not reach the audience pipeline.", preview });
    } finally { clearTimeout(timer); }
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    if (!r.ok || !json || json.success === false) {
      return res.status(502).json({ error: `The audience pipeline did not accept it: ${String(json?.message || json?.error || text || `error ${r.status}`).slice(0, 300)}`, preview });
    }
    const fileId = json.data?.file_id || null;
    try { await logCreate({ email: session.user?.email || "unknown", accountId, audienceName: fullName, conditions: built.conditions, estimate: size.estimate, fileId }); } catch { /* the log is a record, not a gate */ }
    return res.status(200).json({ sent: true, fileId, message: json.message || "Audience creation started", preview });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
