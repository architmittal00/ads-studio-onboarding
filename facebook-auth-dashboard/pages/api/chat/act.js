import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { chatConfigured, getChatAction, listChatActions, logChatAction, markChatActionUndone } from "@/lib/chat/chatDb";
import { cleanDo, executeAction, previewAction, undoAction } from "@/lib/chat/actions";
import { accountMeta } from "@/lib/chat/tools";
import { describePlan, executePlan, reviewPlan } from "@/lib/chat/launchPlan";
import { runProposals } from "@/lib/chat/operator";
import { appSession, prepareWrite, runWrite } from "@/lib/chat/appActions";
import { computeCopy, describeCopy, runCopy } from "@/lib/chat/adsetCopy";
import { computeEdit, describeEdit, runEdit } from "@/lib/chat/adsetAudience";

// Actions from the chat. The browser sends WHAT to do (kind, level, entity id, percent); the server checks the item belongs to the ad account,
// recomputes the change from Meta's current values, and only then writes.
// GET ?account=act_1                       -> { actions }   (what was done in the last 30 days, for the cards)
// POST { op: "preview", accountId, do }    -> { ok, entity, change } | { ok: false, error }
// POST { op: "run", accountId, do }        -> { ok, done, actionId, confirmed } | { ok: false, error }   (only after the person pressed Confirm)
// POST { op: "undo", actionId }            -> { ok, done } | { ok: false, error }
const recent = new Map();
export default async function handler(req, res) {
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email || !session?.accessToken) return res.status(401).json({ error: "Sign in to use the chat" });
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    const account = typeof req.query.account === "string" ? req.query.account : "";
    if (!/^act_\d+$/.test(account)) return res.status(400).json({ error: "Bad ad account" });
    return res.status(200).json({ actions: chatConfigured() ? await listChatActions(email, account).catch(() => []) : [] });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
  const now = Date.now();
  const hits = (recent.get(email) || []).filter((t) => now - t < 60000);
  if (hits.length >= 30) return res.status(429).json({ error: "Too many requests: wait a moment" });
  recent.set(email, [...hits, now]);
  const { op, accountId, actionId } = req.body || {};
  const token = session.accessToken;
  try {
    if (op === "undo") {
      const row = await getChatAction(email, actionId);
      if (!row) return res.status(404).json({ ok: false, error: "That action was not found" });
      if (row.undone) return res.status(200).json({ ok: false, error: "That action was already undone" });
      const out = await undoAction({ token, accountId: row.accountId, email, entry: row.entry });
      if (out.ok) await markChatActionUndone(email, row.id);
      return res.status(200).json(out);
    }
    if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ ok: false, error: "Pick an ad account first" });
    // Launching a campaign from a confirmed plan (lib/chat/launchPlan.js): the plan is checked and looked up in Meta again here, never trusted from the browser.
    if (req.body?.do?.kind === "launch") {
      const { currency } = await accountMeta(accountId, token);
      if (op === "preview") {
        const r = await reviewPlan(req.body.do.plan, { token, accountId, currency, cache: {} });
        return res.status(200).json(r.ready ? { ok: true, entity: { name: r.plan.campaign.name }, change: { text: describePlan(r.plan, currency).replace(/\*\*/g, "") } } : { ok: false, error: r.questions[0]?.replace(/\*\*/g, "") || "This plan is not complete yet." });
      }
      if (op === "run") return res.status(200).json(await executePlan({ token, accountId, plan: req.body.do.plan, currency }));
      return res.status(400).json({ ok: false, error: "Unknown operation" });
    }
    // Several changes confirmed together: each step is run by the same code a single confirmation uses, which re-checks it against this ad account first.
    if (req.body?.do?.kind === "batch") {
      const steps = Array.isArray(req.body.do.steps) ? req.body.do.steps.slice(0, 6) : [];
      if (!steps.length) return res.status(400).json({ ok: false, error: "Nothing to do" });
      if (op === "preview") return res.status(200).json({ ok: true, entity: { name: `${steps.length} changes` }, change: { text: (Array.isArray(req.body.do.texts) ? req.body.do.texts : []).slice(0, 6).map((t, i) => `${i + 1}. ${String(t).slice(0, 700)}`).join("\n\n") } });
      if (op === "run") { const { currency } = await accountMeta(accountId, token); const out = await runProposals(steps, { token, accountId, email, currency, app: appSession(req) }); return res.status(200).json({ ok: out.ok, done: out.text, error: out.ok ? undefined : out.text }); }
      return res.status(400).json({ ok: false, error: "Unknown operation" });
    }
    // Any change from the app's own catalog (lib/chat/appActions.js): re-checked against this ad account, then sent to the same route the screen uses.
    if (req.body?.do?.kind === "app_action") {
      const spec = req.body.do.spec;
      if (op === "preview") {
        const w = await prepareWrite({ actionId: spec?.action, params: spec?.params, token, accountId });
        return res.status(200).json(w.ok ? { ok: true, entity: { name: w.title }, change: { text: w.summary.replace(/\*\*/g, "") } } : { ok: false, error: w.problem });
      }
      if (op === "run") { const out = await runWrite({ spec, token, accountId, app: appSession(req) }); return res.status(200).json({ ok: out.ok, done: out.text, error: out.ok ? undefined : out.text }); }
      return res.status(400).json({ ok: false, error: "Unknown operation" });
    }
    // Duplicating an ad set inside its campaign (lib/chat/adsetCopy.js): paused copies, ad set re-read from Meta here.
    if (req.body?.do?.kind === "adset_copy") {
      const spec = req.body.do.spec;
      if (op === "preview") {
        const c = await computeCopy({ token, accountId, spec });
        return res.status(200).json(c.error ? { ok: false, error: c.error } : { ok: true, entity: { name: c.adset.name }, change: { text: describeCopy(c).replace(/\*\*/g, "") } });
      }
      if (op === "run") return res.status(200).json(await runCopy({ token, accountId, spec }));
      return res.status(400).json({ ok: false, error: "Unknown operation" });
    }
    // Changing the custom audiences of an existing ad set: recomputed from the ad set as it is in Meta now, checked to belong to this ad account.
    if (req.body?.do?.kind === "adset_audience") {
      const spec = req.body.do.spec;
      if (op === "preview") {
        const c = await computeEdit({ token, accountId, spec });
        return res.status(200).json(c.error ? { ok: false, error: c.error } : { ok: true, entity: { name: c.adset.name }, change: { text: describeEdit(c).replace(/\*\*/g, "") } });
      }
      if (op === "run") return res.status(200).json(await runEdit({ token, accountId, spec }));
      return res.status(400).json({ ok: false, error: "Unknown operation" });
    }
    const spec = cleanDo(req.body?.do);
    if (!spec) return res.status(400).json({ ok: false, error: "This action cannot be run" });
    const { currency } = await accountMeta(accountId, token);
    if (op === "preview") return res.status(200).json(await previewAction({ token, accountId, spec, currency }));
    if (op === "run") {
      const out = await executeAction({ token, accountId, email, spec, currency, log: (entry) => logChatAction(email, accountId, entry).catch(() => null) });
      return res.status(200).json(out);
    }
    return res.status(400).json({ ok: false, error: "Unknown operation" });
  } catch (err) {
    console.error("chat act failed:", err?.message);
    return res.status(502).json({ ok: false, error: "Could not reach Meta: nothing was changed" });
  }
}
