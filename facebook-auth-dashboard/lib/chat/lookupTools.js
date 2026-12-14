import { findAdsetsTool, findLevelTool, listAudiencesTool } from "./operator";
import { APP_ACTIONS, runRead } from "./appActions";
import { graphGet } from "../facebookGraph";
import { REFERENCE, EDGES } from "./metaApiRef";

// Read-only look-ups every skill can use (the orchestrator's skills share ONE tool belt: analysis tools in tools.js plus these). Nothing here changes the ad account:
// changes go through the operator's propose -> confirm -> run path only.
const fn = (name, description, properties, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });

export const LOOKUP_DEFS = [
  fn("find_campaigns", "Find campaigns by words of their name, or LIST them by status. Returns id, status, objective, budget (CBO) and the spend / ROAS of the last 7 days for each. For \"the active campaigns\" / \"which are paused\" pass status \"active\" / \"paused\" with an empty query: every one is returned (with total_matches), never a name search. A campaign's status is read here, never guessed.", { query: { type: "string" }, status: { type: "string", enum: ["active", "paused", "any"] } }, ["query"]),
  fn("find_adsets", "Find ad sets by words of their name, or list every ad set of one campaign (campaign_id from find_campaigns). Returns id, status, goal, budget, targeting audiences.", { query: { type: "string" }, campaign_id: { type: "string" } }),
  fn("find_ads", "Find ads by words of their name, or list the ads of one ad set / campaign (adset_id / campaign_id). Returns id, name, status, ad set.", { query: { type: "string" }, adset_id: { type: "string" }, campaign_id: { type: "string" } }),
  fn("list_audiences", "The custom and lookalike audiences of the ad account with sizes. Filter by words of the name or by types (custom, website, lookalike, engagement), sort by size, by name, by recently updated (updated_desc) or newest created (created_desc).", { query: { type: "string" }, types: { type: "array", items: { type: "string" } }, sort: { type: "string", enum: ["size_desc", "size_asc", "name", "updated_desc", "created_desc"] }, limit: { type: "integer" } }),
  fn("app_read", `Read anything else about how the account is set up, using the app's own routes. action is one of: ${APP_ACTIONS.filter((a) => a.kind === "read").map((a) => a.id).join(", ")}. Pass its params as an object (ids must come from the other tools, never typed from memory). ${APP_ACTIONS.filter((a) => a.kind === "read").map((a) => `${a.id}: ${a.about} Params: ${a.params || "none"}.`).join(" ")}`, { action: { type: "string" }, params: { type: "object" } }, ["action"]),
  fn("meta_api_read", `Last resort when no other tool covers the question: a READ-ONLY call to Meta's Marketing API (GET only, never changes anything). Use it for setup, delivery, billing, history, breakdown or diagnostic questions the other tools do not answer, then report what Meta returned. ${REFERENCE}`, { path: { type: "string", description: "e.g. /act_123/activities or /<campaign id>/adsets" }, fields: { type: "string", description: "comma separated, nested {} allowed" }, params: { type: "object", description: "other query params (level, date_preset, breakdowns, filtering, time_range, since, until, q, type ...)" }, limit: { type: "integer" } }, ["path"]),
];

export const LOOKUP_NAMES = new Set(LOOKUP_DEFS.map((d) => d.function.name));

/** Runs one look-up. ctx: the agent's context (token, accountId, app...). */
export async function runLookup(name, a, ctx) {
  const lookupCtx = { ...ctx, token: ctx.token, accountId: ctx.accountId };
  if (name === "find_campaigns") return findLevelTool(lookupCtx, "campaign", a || {});
  if (name === "find_adsets") return findAdsetsTool(lookupCtx, a || {});
  if (name === "find_ads") return findLevelTool(lookupCtx, "ad", a || {});
  if (name === "list_audiences") { const r = await listAudiencesTool({ token: ctx.token, accountId: ctx.accountId, cache: {} }, a || {}); return r; }
  if (name === "app_read") {
    // an id typed from nowhere is never sent: it must be in what the tools returned so far (or the person's own words)
    const bad = [...new Set(JSON.stringify(a?.params || {}).match(/\b\d{6,}\b/g) || [])].filter((id) => !String(ctx.seen || "").includes(id) && !String(ctx.userText || "").includes(id) && id !== String(ctx.accountId || "").replace(/^act_/, ""));
    if (bad.length) return { ok: false, problem: `The id ${bad[0]} did not come from a lookup. Look the item up first (find_campaigns / find_adsets / find_ads) and use the id it returns.` };
    return runRead({ actionId: a?.action, params: a?.params, accountId: ctx.accountId, app: ctx.app });
  }
  if (name === "meta_api_read") return metaApiRead(a || {}, ctx);
  throw new Error(`unknown look-up ${name}`);
}

const ALL_EDGES = new Set(Object.values(EDGES).flat());
const BLOCKED_PARAMS = /^(access_token|appsecret_proof|method|callback|batch|include_headers|transport)$/i;

/** One guarded read: GET only, the connected account or an id a tool already returned, a known edge, bounded size. */
export async function metaApiRead(a, ctx) {
  const path = "/" + String(a.path || "").trim().replace(/^https?:\/\/[^/]+\/v[\d.]+\//, "").replace(/^\/+|\/+$/g, "").split("?")[0];
  const m = path.match(/^\/(act_\d+|\d{5,})(?:\/([a-z_]+))?$/);
  if (!m) return { ok: false, problem: "path must look like /act_<account>/<edge> or /<id>/<edge>." };
  const [, root, edge] = m;
  const mine = String(ctx.accountId || "");
  if (root.startsWith("act_")) { if (root !== mine) return { ok: false, problem: `Only the connected account (${mine}) can be read.` }; }
  else if (!String(ctx.seen || "").includes(root) && !String(ctx.userText || "").includes(root)) return { ok: false, problem: `The id ${root} did not come from a lookup. Find it first (find_campaigns / find_adsets / find_ads) and use the id returned.` };
  if (edge && !ALL_EDGES.has(edge)) return { ok: false, problem: `"${edge}" is not a readable edge. Known edges: ${[...ALL_EDGES].join(", ")}.` };
  const params = {};
  for (const [k, v] of Object.entries(a.params && typeof a.params === "object" ? a.params : {})) { if (!BLOCKED_PARAMS.test(k)) params[k] = v; }
  if (a.fields) params.fields = String(a.fields).slice(0, 600);
  params.limit = Math.max(1, Math.min(100, Number(a.limit) || Number(params.limit) || 25));
  try {
    const r = await graphGet(path, ctx.token, params);
    const text = JSON.stringify(r);
    const rows = Array.isArray(r?.data) ? r.data.length : null;
    return text.length > 8000 ? { ok: true, truncated: true, rows, more: !!r?.paging?.next, data: text.slice(0, 8000) } : { ok: true, rows, more: !!r?.paging?.next, result: r?.paging ? { ...r, paging: undefined } : r };
  } catch (e) {
    return { ok: false, problem: `Meta said: ${String(e?.message || e).slice(0, 300)}. Fix the path or fields and try once more, or say plainly that Meta does not expose it.` };
  }
}
