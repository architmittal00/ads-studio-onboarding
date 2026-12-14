import { findAdsetsTool, findLevelTool, listAudiencesTool } from "./operator";
import { APP_ACTIONS, runRead } from "./appActions";

// Read-only look-ups every skill can use (the orchestrator's skills share ONE tool belt: analysis tools in tools.js plus these). Nothing here changes the ad account:
// changes go through the operator's propose -> confirm -> run path only.
const fn = (name, description, properties, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });

export const LOOKUP_DEFS = [
  fn("find_campaigns", "Find campaigns by words of their name, or LIST them by status. Returns id, status, objective, budget (CBO) and the spend / ROAS of the last 7 days for each. For \"the active campaigns\" / \"which are paused\" pass status \"active\" / \"paused\" with an empty query: every one is returned (with total_matches), never a name search. A campaign's status is read here, never guessed.", { query: { type: "string" }, status: { type: "string", enum: ["active", "paused", "any"] } }, ["query"]),
  fn("find_adsets", "Find ad sets by words of their name, or list every ad set of one campaign (campaign_id from find_campaigns). Returns id, status, goal, budget, targeting audiences.", { query: { type: "string" }, campaign_id: { type: "string" } }),
  fn("find_ads", "Find ads by words of their name, or list the ads of one ad set / campaign (adset_id / campaign_id). Returns id, name, status, ad set.", { query: { type: "string" }, adset_id: { type: "string" }, campaign_id: { type: "string" } }),
  fn("list_audiences", "The custom and lookalike audiences of the ad account with sizes. Filter by words of the name or by types (custom, website, lookalike, engagement), sort by size, by name, by recently updated (updated_desc) or newest created (created_desc).", { query: { type: "string" }, types: { type: "array", items: { type: "string" } }, sort: { type: "string", enum: ["size_desc", "size_asc", "name", "updated_desc", "created_desc"] }, limit: { type: "integer" } }),
  fn("app_read", `Read anything else about how the account is set up, using the app's own routes. action is one of: ${APP_ACTIONS.filter((a) => a.kind === "read").map((a) => a.id).join(", ")}. Pass its params as an object (ids must come from the other tools, never typed from memory). ${APP_ACTIONS.filter((a) => a.kind === "read").map((a) => `${a.id}: ${a.about} Params: ${a.params || "none"}.`).join(" ")}`, { action: { type: "string" }, params: { type: "object" } }, ["action"]),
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
  throw new Error(`unknown look-up ${name}`);
}
