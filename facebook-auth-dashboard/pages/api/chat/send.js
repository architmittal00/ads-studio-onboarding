import { getServerSession } from "next-auth/next";
import { saveTrace } from "@/lib/chat/traces";
import { authOptions } from "../auth/[...nextauth]";
import { Cancelled } from "@/lib/chat/llm";
import { runChatTurn } from "@/lib/chat/engine";
import { appSession } from "@/lib/chat/appActions";
import { CHAT_MODEL, FALLBACK_MODEL, MAX_TURN_USD } from "@/lib/chat/models";
import { addMessage, chatConfigured, ensureThread, finishRun, clientMeta, getAllowance, listFacts, patchRun, publicAllowance, recentTurns, recordSpend, startRun, stopWasRequested } from "@/lib/chat/chatDb";

// POST { threadId?, accountId, accountName?, message } -> newline-delimited JSON events, so the page can show progress while
// the model works: {type:"thread"} · {type:"status"} · {type:"done", message, allowance} · {type:"error"}.
// The answer is a background run: it keeps going if the browser tab is closed or the person opens another conversation, its
// progress is saved (chat_runs) so a reload can pick it up, and POST /api/chat/stop cancels it. The owner is the session's Google email; the spend allowance (see lib/chat/models.js) is checked before the model is called
// and every cent actually spent is written to the ledger, even when the turn fails half way.
export default async function handler(req, res) {
  const tHandler = Date.now();
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const session = await getServerSession(req, res, authOptions);
  const email = session?.googleEmail ? String(session.googleEmail).toLowerCase() : null;
  if (!email || !session?.accessToken) return res.status(401).json({ error: "Sign in to use the chat" });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Cross-site request" });
  if (process.env.CHAT_DISABLED === "1") return res.status(503).json({ error: "The chat is switched off right now" });
  if (!process.env.OPENROUTER_API_KEY) return res.status(503).json({ error: "The chat is not set up yet (missing model key)" });
  if (!chatConfigured()) return res.status(503).json({ error: "The chat database is not configured" });

  const { threadId, accountId, accountName, message } = req.body || {};
  const text = typeof message === "string" ? message.trim() : "";
  if (text.length < 2 || text.length > 3000) return res.status(400).json({ error: "Write a message of 2 to 3000 characters" });
  if (!/^act_\d+$/.test(String(accountId || ""))) return res.status(400).json({ error: "Pick an ad account first" });

  let allowance;
  let thread;
  try {
    allowance = await getAllowance(email);
    if (allowance.blocked) return res.status(429).json({ error: "allowance", allowance: publicAllowance(allowance) });
    thread = await ensureThread(email, { id: threadId, accountId, accountName: String(accountName || "").slice(0, 120), firstMessage: text });
  } catch (err) {
    console.error("chat setup failed:", err?.message);
    return res.status(500).json({ error: "Could not reach the chat database" });
  }
  if (thread === undefined) return res.status(404).json({ error: "Conversation not found" });
  let run;
  try { run = await startRun(email, thread.id); } catch (err) { console.error("chat run start failed:", err?.message); return res.status(500).json({ error: "Could not reach the chat database" }); }
  if (run?.busy) return res.status(409).json({ error: "This conversation is still working on an answer. Wait for it or stop it first." });
  if (run?.tooMany) return res.status(429).json({ error: "You already have 3 answers running. Wait for one to finish or stop one." });

  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  const send = (o) => { try { res.write(`${JSON.stringify(o)}\n`); } catch { /* the browser went away */ } };
  send({ type: "thread", id: thread.id, accountId: thread.accountId });

  const usage = { requests: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 };
  // A stop request is noticed within ~1.5 s: the model call in flight is cancelled and no further step starts.
  const abort = new AbortController();
  let stopRequested = false;
  const watcher = setInterval(async () => {
    try { if (!stopRequested && await stopWasRequested(run.id)) { stopRequested = true; abort.abort(); } } catch { /* try again next tick */ }
  }, 1500);
  const actionsLog = [];
  const track = (patch) => { patchRun(run.id, patch).catch(() => {}); };
  let finalStatus = "error";
  let runClosed = false;
  try {
    const [recent, accountFacts] = await Promise.all([threadId ? recentTurns(thread.id) : { turns: [], pending: null }, listFacts(thread.accountId, email)]);
    const history = recent.turns;
    const userSaved = addMessage(thread.id, "user", text); // saved while the answer is being worked out
    const setupMs = Date.now() - tHandler;
    const out = await runChatTurn({
      token: session.accessToken,
      app: appSession(req),
      accountId: thread.accountId,
      email,
      threadId: thread.id,
      accountFacts,
      history,
      pending: recent.pending,
      lastEntities: recent.entities || null,
      lastFrame: recent.frame || null,
      lastProvenance: recent.provenance || null,
      lastMemory: recent.memory || null,
      message: text,
      engine: req.body?.engine === "orchestrator" ? "orchestrator" : undefined,
      engineModel: req.body?.engineModel === "main" ? "main" : undefined,
      budgetUsd: Math.min(MAX_TURN_USD, allowance.remainingUsd),
      usage,
      signal: abort.signal,
      shouldStop: () => stopRequested,
      onStatus: (s) => { send({ type: "status", text: s }); track({ text: s }); },
      onPlan: (steps, skills) => { send({ type: "plan", steps, skills }); track({ plan: { steps, skills } }); },
      onStep: (n) => { send({ type: "step", n }); track({ step: n }); },
      onAction: (e) => {
        send({ type: "action", ...e });
        const i = actionsLog.findIndex((x) => x.id === e.id);
        if (i >= 0) actionsLog[i] = { ...actionsLog[i], ...e }; else actionsLog.push(e);
        track({ plan: { actions: actionsLog } });
      },
    });
    const usedModel = out.stopped === "backup-model" ? FALLBACK_MODEL.id : CHAT_MODEL.id;
    const meta = { trace: out.trace, costUsd: Math.round(usage.costUsd * 1e6) / 1e6, tokens: usage.promptTokens + usage.completionTokens, ms: out.ms, model: usedModel, stopped: out.stopped || undefined, failed: out.failed || undefined, debug: out.debug, blocks: out.blocks, followups: out.followups, skills: out.skills, refused: out.refused || undefined, memo: out.memo || undefined, intent: out.intent, pending: out.pending || undefined, entities: out.entities || undefined, frame: out.frame || undefined, provenance: out.provenance || undefined, memory: out.memory || undefined, checks: out.checks, orchestrated: out.orchestrated, timings: out.timings ? { ...out.timings, setup_ms: setupMs, handler_ms: Date.now() - tHandler } : undefined };
    // The answer is sent as soon as it is saved. The bookkeeping (the trace, the spend, the new allowance) follows: it is a few database round trips the person should not wait for.
    // the run is closed BEFORE the answer is sent: a follow-up typed right away must not find the conversation "still working"
    const [saved] = await Promise.all([addMessage(thread.id, "assistant", out.answer, meta), userSaved.catch(() => null), finishRun(run.id, "done").then(() => { runClosed = true; }).catch(() => null)]);
    finalStatus = "done";
    send({ type: "done", message: { id: saved?.id, role: "assistant", content: out.answer, meta: clientMeta(meta), createdAt: saved?.createdAt }, allowance: publicAllowance(allowance) });
    try {
      await Promise.all([out.capture ? saveTrace({ email, accountId: thread.accountId, threadId: thread.id, messageId: saved?.id, capture: out.capture }) : null, recordSpend(email, thread.id, CHAT_MODEL.id, usage)]);
      send({ type: "allowance", allowance: publicAllowance(await getAllowance(email)) });
    } catch (err) { console.error("chat bookkeeping failed:", err?.message); }
  } catch (e) {
    if (e instanceof Cancelled || stopRequested) {
      // The person pressed Stop: keep a note in the conversation, and count what was already spent.
      finalStatus = "stopped";
      try {
        const meta = { cancelled: true, costUsd: Math.round(usage.costUsd * 1e6) / 1e6, tokens: usage.promptTokens + usage.completionTokens, model: CHAT_MODEL.id, blocks: [{ type: "markdown", text: "Stopped. I did not finish this answer." }], followups: [] };
        const saved = await addMessage(thread.id, "assistant", "Stopped. I did not finish this answer.", meta);
        await recordSpend(email, thread.id, CHAT_MODEL.id, usage);
        send({ type: "done", message: { id: saved?.id, role: "assistant", content: "Stopped. I did not finish this answer.", meta: clientMeta(meta), createdAt: saved?.createdAt }, allowance: publicAllowance(await getAllowance(email)) });
      } catch (err) { console.error("chat stop save failed:", err?.message); }
    } else {
      console.error("chat turn failed:", e?.message);
      try { await recordSpend(email, thread.id, CHAT_MODEL.id, usage); } catch { /* ledger write failed */ }
      send({ type: "error", error: "Something went wrong while answering. Please try again.", detail: String(e?.message || e).slice(0, 200) });
    }
  } finally {
    clearInterval(watcher);
    if (!runClosed) { try { await finishRun(run.id, finalStatus); } catch { /* the run is closed as stale later */ } }
  }
  res.end();
}
