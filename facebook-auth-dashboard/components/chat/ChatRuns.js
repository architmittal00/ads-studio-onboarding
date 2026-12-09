import { useSession } from "next-auth/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

// Keeps every chat answer alive outside the /chat page: the stream is read here (in _app), so opening another conversation, another
// screen or another browser tab does not lose it. The server also keeps working if the tab closes, and saves its progress, so
// after a reload the runs are picked up again by polling. Finished answers wait as "unread" until their conversation is opened.
const Ctx = createContext(null);
const DRAFT = "draft";
const upsert = (list = [], e) => { const i = list.findIndex((x) => x.id === e.id); return i >= 0 ? list.map((x, k) => (k === i ? { ...x, ...e } : x)) : [...list, e]; }; // a new conversation's run, until the server tells us its id

const USED_KEY = "sentinel-chat-used"; // only people who have used the chat are checked for running answers on page load
const used = () => { try { return localStorage.getItem(USED_KEY) === "1"; } catch { return false; } };

export function ChatRunsProvider({ children }) {
  const { status: authStatus } = useSession();
  const [runs, setRuns] = useState({}); // { [threadId | "draft"]: { text, plan, step, startedAt, stopping } }
  const [unread, setUnread] = useState(() => new Set());
  const [allowance, setAllowance] = useState(null);
  const [lastDone, setLastDone] = useState(null); // { threadId, message, tick }
  const [lastThread, setLastThread] = useState(null); // { id, accountId, tick }
  const [lastError, setLastError] = useState(null); // { threadId, error, tick }
  const viewing = useRef(null);
  const polls = useRef(new Map());
  const tick = useRef(0);
  const savedTitle = useRef(null);
  const inflight = useRef(new Set()); // sends in this tab not yet answered by the server (guards a double click)

  const patch = useCallback((key, p) => setRuns((r) => (r[key] ? { ...r, [key]: { ...r[key], ...p } } : r)), []);
  const drop = useCallback((key) => setRuns((r) => { if (!r[key]) return r; const n = { ...r }; delete n[key]; return n; }), []);

  const finish = useCallback((threadId, message, nextAllowance) => {
    drop(threadId);
    if (nextAllowance) setAllowance(nextAllowance);
    setLastDone({ threadId, message, tick: ++tick.current });
    if (viewing.current !== threadId) setUnread((u) => new Set(u).add(threadId));
    if (typeof document !== "undefined" && document.hidden && message && !message.meta?.cancelled) {
      if (savedTitle.current === null) savedTitle.current = document.title;
      document.title = "● Answer ready · Ask Sentinel";
    }
  }, [drop]);

  useEffect(() => {
    const restore = () => { if (!document.hidden && savedTitle.current !== null) { document.title = savedTitle.current; savedTitle.current = null; } };
    document.addEventListener("visibilitychange", restore);
    return () => document.removeEventListener("visibilitychange", restore);
  }, []);

  // Follow a run that is happening on the server without a stream we are reading (after a reload, or a dropped connection).
  const watch = useCallback((threadId, initial) => {
    if (polls.current.has(threadId)) return;
    setRuns((r) => (r[threadId] ? r : { ...r, [threadId]: { text: initial?.text || "Working…", plan: initial?.plan?.steps ? { steps: initial.plan.steps, done: initial.step || 0, skills: initial.plan.skills } : null, actions: initial?.plan?.actions || [], startedAt: initial?.startedAt ? new Date(initial.startedAt).getTime() : Date.now(), stopping: !!initial?.stopping } }));
    const id = setInterval(async () => {
      try {
        const res = await fetch(`/api/chat/threads?id=${encodeURIComponent(threadId)}`);
        const j = await res.json();
        if (!res.ok) return;
        if (j.run?.status === "running") {
          patch(threadId, { text: j.run.text || "Working…", plan: j.run.plan?.steps ? { steps: j.run.plan.steps, done: j.run.step || 0, skills: j.run.plan.skills } : null, actions: j.run.plan?.actions || [], stopping: !!j.run.stopping });
          return;
        }
        clearInterval(id); polls.current.delete(threadId);
        if (j.run?.status === "error") { drop(threadId); setLastError({ threadId, error: "That answer did not finish. Please ask again.", tick: ++tick.current }); return; }
        const last = [...(j.messages || [])].reverse().find((m) => m.role === "assistant");
        finish(threadId, last || null, j.allowance);
      } catch { /* offline: try again on the next tick */ }
    }, 3000);
    polls.current.set(threadId, id);
  }, [drop, finish, patch]);

  useEffect(() => () => { for (const id of polls.current.values()) clearInterval(id); polls.current.clear(); }, []);

  // On first load: pick up any answers still running from before a reload.
  useEffect(() => {
    if (authStatus !== "authenticated" || !used()) return undefined;
    let off = false;
    fetch("/api/chat/threads").then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (off || !j) return;
      if (j.allowance) setAllowance(j.allowance);
      for (const id of j.running || []) watch(id);
    }).catch(() => {});
    return () => { off = true; };
  }, [watch, authStatus]);

  const send = useCallback(async ({ threadId, accountId, accountName, message }) => {
    try { localStorage.setItem(USED_KEY, "1"); } catch { /* private mode */ }
    let key = threadId || DRAFT;
    if (inflight.current.has(key)) return { error: "busy", silent: true };
    inflight.current.add(key);
    setRuns((r) => ({ ...r, [key]: { text: "Thinking…", plan: null, startedAt: Date.now(), stopping: false } }));
    let finished = false;
    try {
      const res = await fetch("/api/chat/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ threadId, accountId, accountName, message }) });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        drop(key);
        if (res.status === 429 && j.allowance) { setAllowance(j.allowance); return { error: "allowance" }; }
        return { error: j.error || `Request failed (${res.status})` };
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "thread") {
            if (key === DRAFT) {
              const id = ev.id;
              setRuns((r) => { const { [DRAFT]: d, ...rest } = r; return { ...rest, [id]: d || { text: "Thinking…", plan: null, startedAt: Date.now() } }; });
              key = id;
            }
            setLastThread({ id: ev.id, accountId: ev.accountId, tick: ++tick.current });
          } else if (ev.type === "status") patch(key, { text: ev.text });
          else if (ev.type === "action") setRuns((r) => (r[key] ? { ...r, [key]: { ...r[key], actions: upsert(r[key].actions, ev) } } : r));
          else if (ev.type === "plan") patch(key, { plan: { steps: ev.steps, done: 0, skills: ev.skills } });
          else if (ev.type === "step") setRuns((r) => (r[key]?.plan ? { ...r, [key]: { ...r[key], plan: { ...r[key].plan, done: ev.n } } } : r));
          else if (ev.type === "done") { finished = true; finish(key, ev.message, ev.allowance); }
          else if (ev.type === "allowance") { if (ev.allowance) setAllowance(ev.allowance); }
          else if (ev.type === "error") { finished = true; drop(key); setLastError({ threadId: key, error: ev.error, tick: ++tick.current }); }
        }
      }
      // The connection ended without an answer (tab slept, network blip): the server may still be working, so keep following it.
      if (!finished && key !== DRAFT) watch(key);
      else if (!finished) drop(key);
    } catch {
      if (!finished && key !== DRAFT) watch(key); else drop(key);
    }
    finally { setTimeout(() => inflight.current.delete(threadId || DRAFT), 1500); }
    return { ok: true };
  }, [drop, finish, patch, watch]);

  const stop = useCallback(async (key) => {
    patch(key, { stopping: true, text: "Stopping…" });
    if (key === DRAFT) return;
    try { await fetch("/api/chat/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ threadId: key }) }); } catch { /* the run ends on its own */ }
  }, [patch]);

  const markRead = useCallback((threadId) => setUnread((u) => { if (!u.has(threadId)) return u; const n = new Set(u); n.delete(threadId); return n; }), []);
  const setViewing = useCallback((threadId) => { viewing.current = threadId; if (threadId) markRead(threadId); }, [markRead]);

  const value = useMemo(() => ({ runs, unread, allowance, setAllowance, lastDone, lastThread, lastError, send, stop, watch, setViewing, markRead, activeCount: Object.keys(runs).length }), [runs, unread, allowance, lastDone, lastThread, lastError, send, stop, watch, setViewing, markRead]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const EMPTY = { runs: {}, unread: new Set(), allowance: null, setAllowance() {}, lastDone: null, lastThread: null, lastError: null, send: async () => ({ error: "Chat is not ready" }), stop() {}, watch() {}, setViewing() {}, markRead() {}, activeCount: 0 };
export const useChatRuns = () => useContext(Ctx) || EMPTY;
export const DRAFT_KEY = DRAFT;
