import { useRouter } from "next/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import Layout from "@/components/Layout";
import AccountSelect from "@/components/AccountSelect";
import ChatMarkdown from "@/components/chat/ChatMarkdown";
import ReportView from "@/components/chat/ReportView";
import AccountContext from "@/components/chat/AccountContext";
import PinBoard from "@/components/chat/PinBoard";
import { DICTATION_LANGS, useDictation } from "@/components/chat/useDictation";
import { useAccounts } from "@/components/AccountProvider";
import { DRAFT_KEY, useChatRuns } from "@/components/chat/ChatRuns";
import { ChatIcon, CheckIcon, ChartIcon, ChevronIcon, CloseIcon, CopyIcon, HistoryIcon, MicIcon, PinIcon, PlusIcon, RocketIcon, SearchIcon, SendIcon, StopIcon } from "@/components/icons";
import styles from "@/styles/Chat.module.css";

// Starter cards on an empty chat: "ask" ones are sent as they are; "fill" ones put a starter in the box for the person to finish.
const STARTERS = [
  { title: "Investigate", Icon: ChartIcon, items: [
    { t: "How is my account doing over the last 7 days?" },
    { t: "Why did my ROAS change compared with the 7 days before?" },
    { t: "Which campaigns spend the most but return the least?" },
    { t: "Where is the biggest drop-off in my funnel right now?" },
    { t: "Do a full audit of my account for the last 30 days." },
  ] },
  { title: "Make changes", Icon: RocketIcon, items: [
    { t: "Launch a new campaign", fill: "Launch a new Sales campaign named \"\" with 3 ad sets, daily budget " },
    { t: "Duplicate an ad set", fill: "Duplicate the ad set \"\" 2 times in the same campaign" },
    { t: "Add an audience to an ad set", fill: "Add the custom audience \"\" to the ad set \"\"" },
    { t: "Pause or resume something", fill: "Pause the ad set \"\"" },
    { t: "Change a budget", fill: "Raise the budget of the campaign \"\" by 20%" },
  ] },
  { title: "Look things up", Icon: SearchIcon, items: [
    { t: "Show my biggest custom audiences" },
    { t: "When did the pixel last fire, and on which events?" },
    { t: "What was changed in the account this week?" },
    { t: "Which ad sets wasted money in the last 14 days?" },
  ] },
];

const rel = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); if (m < 60) return `${m} min`; const h = Math.floor(m / 60); if (h < 36) return `${h}h ${m % 60 ? `${m % 60}m` : ""}`.trim(); return `${Math.round(h / 24)} days`; };
// "2:23 PM" today, "Mon 2:23 PM" this week, a date otherwise: tells apart conversations that start with the same words.
const stamp = (iso) => {
  try {
    const d = new Date(iso); const days = (Date.now() - d) / 86400000;
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (d.toDateString() === new Date().toDateString()) return time;
    return days < 6 ? `${d.toLocaleDateString([], { weekday: "short" })} ${time}` : d.toLocaleDateString([], { day: "numeric", month: "short" });
  } catch { return ""; }
};
const when = (iso) => { try { const d = new Date(iso); const far = d - Date.now() > 20 * 3600 * 1000; return d.toLocaleString([], far ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit" }); } catch { return ""; } };
const TOOL_LABEL = { get_funnel: "Walked the funnel", compare_periods: "Compared two periods", get_performance: "Read performance", get_changes: "Checked account changes", list_entities: "Looked up campaigns / ad sets", read_landing_page: "Read a landing page", get_landing_pages: "Found the pages your ads send traffic to", remember_fact: "Saved to account context" };

function UsageMeter({ allowance }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  if (!allowance) return null;
  const bars = [["5 hours", allowance.fiveHour], ["7 days", allowance.week]];
  return (
    <div className={styles.meter} title="How much of your chat allowance you have used. A window starts with your first question after the last one ended, and resets when its time is up.">
      {bars.map(([label, w]) => {
        const left = w.resetsAt ? new Date(w.resetsAt).getTime() - now : 0;
        return (
          <div key={label} className={styles.meterBlock}>
            <div className={styles.meterRow}>
              <span className={styles.meterLabel}>{label}</span>
              <span className={styles.meterTrack}><span className={`${styles.meterFill} ${w.pct >= 90 ? styles.meterHot : ""}`} style={{ width: `${Math.max(w.pct, w.pct > 0 ? 3 : 0)}%` }} /></span>
              <span className={styles.meterNums}>{w.pct}%</span>
            </div>
            <span className={styles.meterSub}>{w.resetsAt && left > 0 ? `Resets ${when(w.resetsAt)} · in ${rel(left)}` : "Starts with your next question"}</span>
          </div>
        );
      })}
    </div>
  );
}

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.max(0, Math.round((now - (since || now)) / 1000));
  return <span className={styles.elapsed}>{Math.floor(sec / 60)}:{String(sec % 60).padStart(2, "0")}</span>;
}

function LimitBanner({ blocked }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const left = blocked.resetsAt ? new Date(blocked.resetsAt).getTime() - now : 0;
  return (
    <div className={styles.limit}>
      You&apos;ve used your {blocked.window === "week" ? "7-day" : "5-hour"} limit. {blocked.resetsAt && left > 0 ? `It resets ${when(blocked.resetsAt)} (in ${rel(left)}).` : "It is about to reset."}
    </div>
  );
}

function AssistantFooter({ meta, text }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const steps = meta?.trace || [];
  return (
    <div className={styles.msgFoot}>
      <button type="button" className={styles.footBtn} onClick={() => { navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}>
        {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />} {copied ? "Copied" : "Copy"}
      </button>
      {meta?.ms && <span className={styles.footMeta}>{Math.round((meta.ms || 0) / 1000)}s</span>}
      {(steps.length > 0 || meta?.debug) && <button type="button" className={styles.footBtn} onClick={() => setOpen(!open)}>{open ? "Hide" : "How I got this"}</button>}
      {open && (
        <ul className={styles.trace}>
          {meta?.debug?.map((d, i) => <li key={`d${i}`}>Model reply was empty ({[d.model, d.finish, d.error].filter(Boolean).join(" · ")})</li>)}
          {steps.map((s, i) => (
            <li key={i}>{TOOL_LABEL[s.tool] || s.tool}{s.args?.last_n_days ? ` · last ${s.args.last_n_days} days` : ""}{s.args?.level ? ` · ${s.args.level}` : ""}{s.args?.url ? ` · ${String(s.args.url).replace(/^https?:\/\//, "").slice(0, 50)}` : ""}{s.args?.breakdown && s.args.breakdown !== "none" ? ` · by ${String(s.args.breakdown).replace(/_/g, " ")}` : ""}{s.error ? " · failed" : ""}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Chat() {
  const router = useRouter();
  const { adAccounts, accountsLoading, selectedAccountId, setSelectedAccountId } = useAccounts();
  const { runs, unread, allowance, setAllowance, lastDone, lastThread, lastError, send: startSend, stop, watch, setViewing } = useChatRuns();
  const [threads, setThreads] = useState([]);
  const [threadsLoaded, setThreadsLoaded] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const [threadAccount, setThreadAccount] = useState("");
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const scroller = useRef(null);
  const box = useRef(null);
  // Events that happened before this page mounted (a run that finished while you were on another screen) are not replayed.
  const seenRef = useRef(null);
  const cache = useRef(new Map()); // conversations already opened: switching back is instant, then refreshed quietly
  const activeRef = useRef(null);
  const instantScroll = useRef(false);
  const [loadingThread, setLoadingThread] = useState(false);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const [pinData, setPinData] = useState({ account: null, list: [] });
  const pins = useMemo(() => (pinData.account === selectedAccountId ? pinData.list : []), [pinData, selectedAccountId]);
  const pinsLoading = !!selectedAccountId && pinData.account !== selectedAccountId;
  const setPins = (fn) => setPinData((d) => (d.account === selectedAccountId ? { ...d, list: fn(d.list) } : d));
  const [boardOpen, setBoardOpen] = useState(false);
  const [ctxCount, setCtxCount] = useState(null);
  const inputRef = useRef("");
  const dictation = useDictation({ getText: () => inputRef.current, setText: (t) => setInput(t) });
  const [ctxData, setCtxData] = useState(null); // the account's shared context, fetched when the account is picked so the dialog opens instantly

  // The answer being worked on for the conversation on screen (it keeps running when you look elsewhere).
  const run = runs[activeId || DRAFT_KEY] || null;
  const busy = !!run;
  const status = run?.text || "";
  const plan = run?.plan || null;
  const accountName = useMemo(() => adAccounts.find((a) => a.id === selectedAccountId)?.name || "", [adAccounts, selectedAccountId]);
  const blocked = allowance?.blocked || null;

  const refreshThreads = useCallback(async () => {
    try {
      const r = await fetch("/api/chat/threads");
      const j = await r.json();
      if (r.ok) { setThreads(j.threads || []); setAllowance(j.allowance); }
      else if (r.status === 503) setError(j.error || "The chat is not available yet.");
    } catch { /* offline */ }
    setThreadsLoaded(true);
  }, [setAllowance]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of this person's conversations
    refreshThreads();
  }, [refreshThreads]);

  // Snapshot of the events that already happened when this page mounted.
  if (seenRef.current === null) seenRef.current = { done: 0, thread: 0, error: 0 };
  useEffect(() => {
    seenRef.current = { done: lastDone?.tick || 0, thread: lastThread?.tick || 0, error: lastError?.tick || 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);
  useEffect(() => {
    if (!selectedAccountId) return undefined;
    let off = false;
    fetch(`/api/chat/context?account=${encodeURIComponent(selectedAccountId)}`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (off || !j) return;
      setCtxData({ account: selectedAccountId, facts: j.facts, keys: j.keys }); setCtxCount(j.facts.length);
    }).catch(() => {});
    return () => { off = true; };
  }, [selectedAccountId]);
  useEffect(() => {
    if (!selectedAccountId) return undefined;
    let off = false;
    fetch(`/api/chat/pins?account=${encodeURIComponent(selectedAccountId)}`).then((r) => (r.ok ? r.json() : { pins: [] })).then((j) => { if (!off) setPinData({ account: selectedAccountId, list: j.pins || [] }); }).catch(() => { if (!off) setPinData({ account: selectedAccountId, list: [] }); });
    return () => { off = true; };
  }, [selectedAccountId]);
  useEffect(() => {
    inputRef.current = input;
    const el = box.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; }
  }, [input]);
  useEffect(() => { setViewing(activeId); return () => setViewing(null); }, [activeId, setViewing]);
  useEffect(() => {
    const instant = instantScroll.current; instantScroll.current = false;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: instant ? "auto" : "smooth" });
  }, [messages, status]);

  // A new conversation got its id from the server.
  useEffect(() => {
    if (!lastThread || lastThread.tick <= seenRef.current.thread) return;
    seenRef.current.thread = lastThread.tick;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- adopt the id the server gave the conversation we just started
    if (!activeId) { activeRef.current = lastThread.id; setActiveId(lastThread.id); setThreadAccount(lastThread.accountId); }
    refreshThreads();
  }, [lastThread, activeId, refreshThreads]);

  // An answer finished, here or in the background: show it if that conversation is open.
  useEffect(() => {
    if (!lastDone || lastDone.tick <= seenRef.current.done) return;
    seenRef.current.done = lastDone.tick;
    cache.current.delete(lastDone.threadId);
    if (lastDone.message && lastDone.threadId === activeId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- append the finished answer to the open conversation
      setMessages((m) => (m.some((x) => x.id === lastDone.message.id) ? m : [...m, lastDone.message]));
    }
    refreshThreads();
  }, [lastDone, activeId, refreshThreads]);

  useEffect(() => {
    if (!lastError || lastError.tick <= seenRef.current.error) return;
    seenRef.current.error = lastError.tick;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- surface a failed answer of the open conversation
    if (lastError.threadId === activeId || (!activeId && lastError.threadId === DRAFT_KEY)) setError(lastError.error);
  }, [lastError, activeId]);

  function newChat() {
    activeRef.current = null; setLoadingThread(false);
    setActiveId(null); setThreadAccount(""); setMessages([]); setError("");
    setTimeout(() => box.current?.focus(), 0);
  }

  async function loadThread(id) {
    const r = await fetch(`/api/chat/threads?id=${encodeURIComponent(id)}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Could not open that conversation");
    cache.current.set(id, j);
    return j;
  }

  function prefetch(id) { if (!cache.current.has(id) && id !== activeRef.current) loadThread(id).catch(() => {}); }

  function show(j) {
    setThreadAccount(j.thread.accountId); setMessages(j.messages);
    if (j.thread.accountId && j.thread.accountId !== selectedAccountId) setSelectedAccountId(j.thread.accountId); // a global change: only when it differs
    if (j.run?.status === "running") watch(j.thread.id, j.run);
    else if (j.run?.status === "error") setError("The last answer in this conversation did not finish. Please ask again.");
  }

  async function openThread(id) {
    if (id === activeId) return;
    setError("");
    // The conversation is highlighted at once; cached ones show immediately, others show a short loading state.
    activeRef.current = id; instantScroll.current = true;
    setActiveId(id);
    const cached = cache.current.get(id);
    if (cached) { setLoadingThread(false); show(cached); } else { setMessages([]); setLoadingThread(true); }
    try {
      const j = await loadThread(id);
      if (activeRef.current !== id) return; // the person moved on while it loaded
      setLoadingThread(false);
      if (!cached || JSON.stringify(cached.messages.at(-1)?.id) !== JSON.stringify(j.messages.at(-1)?.id) || cached.messages.length !== j.messages.length) show(j);
      else if (j.run?.status === "running") watch(id, j.run);
    } catch (e) { if (activeRef.current === id) { setLoadingThread(false); setError(e.message); } }
  }

  // The open conversation lives in the address (?c=<id>) so a reload keeps it; the last one is also remembered in this browser.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !threadsLoaded || !router.isReady) return;
    restored.current = true;
    let want = typeof router.query.c === "string" ? router.query.c : "";
    if (!want) { try { want = localStorage.getItem("chat:last") || ""; } catch { /* no storage */ } }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reopen the conversation named in the address
    if (want && threads.some((t) => t.id === want)) openThread(want);
  });
  useEffect(() => {
    if (!restored.current || !router.isReady) return;
    try { if (activeId) localStorage.setItem("chat:last", activeId); else localStorage.removeItem("chat:last"); } catch { /* no storage */ }
    if ((router.query.c || null) !== activeId) router.replace({ pathname: "/chat", query: activeId ? { c: activeId } : {} }, undefined, { shallow: true });
  }, [activeId, router]);

  async function removeThread(e, id) {
    e.stopPropagation();
    if (runs[id]) await stop(id);
    await fetch(`/api/chat/threads?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    if (id === activeId) newChat();
    refreshThreads();
  }

  function pickAccount(id) {
    setSelectedAccountId(id);
    if (activeId && id !== threadAccount) newChat(); // a conversation belongs to one account
  }

  // "Ask about this" on any widget: puts it into the message box as the subject of the next question.
  const pinKeys = useMemo(() => new Set(pins.map((p) => p.key)), [pins]);
  async function togglePin(visual, key) {
    if (!selectedAccountId) return;
    if (pinKeys.has(key)) {
      setPins((l) => l.filter((p) => p.key !== key));
      fetch(`/api/chat/pins?account=${encodeURIComponent(selectedAccountId)}&key=${encodeURIComponent(key)}`, { method: "DELETE" }).catch(() => {});
      return;
    }
    const { id, ...snapshot } = visual; void id;
    const temp = { id: `tmp-${key}`, key, title: visual.title, visual: snapshot, createdAt: new Date().toISOString() };
    setPins((l) => [temp, ...l]);
    try {
      const r = await fetch("/api/chat/pins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: selectedAccountId, key, visual: snapshot }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.pin) throw new Error(j.error || "Could not pin");
      setPins((l) => l.map((p) => (p.key === key ? j.pin : p)));
    } catch (e) { setPins((l) => l.filter((p) => p.key !== key)); setError(String(e.message || "Could not pin this widget")); }
  }
  function unpinFromBoard(p) {
    setPins((l) => l.filter((x) => x.id !== p.id));
    fetch(`/api/chat/pins?id=${encodeURIComponent(p.id)}`, { method: "DELETE" }).catch(() => {});
  }
  const askAbout = (title) => { setInput(`About "${title}": `); setTimeout(() => box.current?.focus(), 0); };

  async function send(text) {
    const message = (text ?? input).trim();
    if (busy || message.length < 2 || !selectedAccountId || blocked) return;
    dictation.stop(true); setInput(""); setError("");
    setMessages((m) => [...m, { id: `u${Date.now()}`, role: "user", content: message }]);
    const out = await startSend({ threadId: activeId, accountId: selectedAccountId, accountName, message });
    if (out?.silent) { setMessages((m) => m.slice(0, -1)); return; } // a double click: the first send is already running
    if (out?.error) {
      setMessages((m) => m.slice(0, -1));
      if (out.error !== "allowance") { setInput(message); setError(out.error); } else setInput(message);
    }
  }

  const onKey = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } };
  const empty = messages.length === 0;
  const lastBotId = [...messages].reverse().find((m) => m.role === "assistant")?.id;

  return (
    <Layout>
      <Head><title>Ask Sentinel</title></Head>
      <div className={styles.shell}>
        {histOpen && <div className={styles.railScrim} onClick={() => setHistOpen(false)} />}
        <aside className={`${styles.rail} ${histOpen ? styles.railOpen : ""}`}>
          <button type="button" className={styles.newBtn} onClick={() => { newChat(); setHistOpen(false); }}><PlusIcon size={14} /> New chat</button>
          <div className={styles.threadList}>
            {threadsLoaded && threads.length === 0 && <p className={styles.railEmpty}>Your conversations will show up here.</p>}
            {threads.map((t) => (
              <div key={t.id} role="button" tabIndex={0} className={`${styles.thread} ${t.id === activeId ? styles.threadOn : ""}`} onClick={() => { openThread(t.id); setHistOpen(false); }} onMouseEnter={() => prefetch(t.id)} onKeyDown={(e) => { if (e.key === "Enter") openThread(t.id); }}>
                <span className={styles.threadTitle}>{runs[t.id] ? <i className={styles.spin} title="Working on an answer" /> : unread.has(t.id) ? <i className={styles.unreadDot} title="New answer" /> : null}{t.title}</span>
                <span className={styles.threadSub}>{[t.accountName || t.accountId, stamp(t.updatedAt)].filter(Boolean).join(" · ")}</span>
                <button type="button" className={styles.threadDel} aria-label="Delete conversation" onClick={(e) => removeThread(e, t.id)}><CloseIcon size={12} /></button>
              </div>
            ))}
          </div>
          <UsageMeter allowance={allowance} />
        </aside>

        <section className={styles.chat}>
          <header className={styles.head}>
            <button type="button" className={styles.histBtn} aria-label="Conversations" onClick={() => setHistOpen(true)}><HistoryIcon size={16} />{Object.keys(runs).length > 0 || unread.size > 0 ? <i className={styles.unreadDot} /> : null}</button>
            <div className={styles.headTitle}><ChatIcon size={16} /> Ask Sentinel</div>
            <button type="button" className={styles.ctxBtn} disabled={!selectedAccountId} onClick={() => setBoardOpen(true)} title="Widgets you pinned from answers"><PinIcon size={13} /> Pinned{pins.length ? <b>{pins.length}</b> : null}</button>
            <button type="button" className={styles.ctxBtn} disabled={!selectedAccountId} onClick={() => setCtxOpen(true)} title="What Sentinel knows about this account: shared with your team">Account context{ctxCount ? <b>{ctxCount}</b> : null}</button>
            <div className={styles.headAcct}>
              <AccountSelect accounts={adAccounts} value={selectedAccountId} onChange={pickAccount} placeholder="Select an ad account…" loading={accountsLoading} />
            </div>
          </header>

          <div className={styles.scroll} ref={scroller}>
            {loadingThread && <div className={styles.skel}><i /><i /><i /></div>}
            {empty && !loadingThread && (
              <div className={styles.hello}>
                <h1 className={styles.helloTitle}>What do you want to know about {accountName || "your ad account"}?</h1>
                <p className={styles.helloSub}>Ask in plain words. I investigate your live Meta data like an analyst: what moved, why, where and when, with charts, and a prioritised plan of what to do. I can also make changes for you (launch, duplicate, pause, audiences, budgets): I show exactly what will change and nothing happens until you confirm. E-commerce and marketing questions only. Tip: tell me what you changed and when (discounts, site revamp) and I will line it up against the data.</p>
                <div className={styles.starters}>
                  {STARTERS.map((g, gi) => (
                    <section key={g.title} className={styles.starterGroup} style={{ "--d": `${gi * 90}ms` }}>
                      <h2 className={styles.starterHead}><g.Icon size={14} />{g.title}</h2>
                      {g.items.map((it) => (
                        <button key={it.t} type="button" className={styles.starter} disabled={!selectedAccountId || busy || !!blocked}
                          onClick={() => { if (it.fill) { setInput(it.fill); setTimeout(() => { const el = box.current; if (el) { el.focus(); const q = it.fill.indexOf('""'); const at = q >= 0 ? q + 1 : it.fill.length; el.setSelectionRange?.(at, at); } }, 0); } else send(it.t); }}>
                          <span className={styles.starterText}>{it.t}</span>
                          <span className={styles.starterGo}>{it.fill ? "Fill in" : "Ask"}<ChevronIcon size={13} /></span>
                        </button>
                      ))}
                    </section>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={m.role === "user" ? styles.rowUser : styles.rowBot}>
                <div className={m.role === "user" ? styles.bubbleUser : styles.bubbleBot}>
                  {m.role === "user" ? m.content : m.meta?.blocks?.length ? <ReportView blocks={m.meta.blocks} onAsk={askAbout} onSend={!busy && !blocked && m.id === lastBotId ? send : undefined} onPin={togglePin} pinKeys={pinKeys} msgId={m.id} accountId={selectedAccountId} /> : <ChatMarkdown text={m.content} />}
                </div>
                {m.role === "assistant" && <AssistantFooter meta={m.meta} text={m.content} />}
                {m.role === "assistant" && !busy && m.id === lastBotId && m.meta?.followups?.length > 0 && (
                  <div className={styles.follow}>{m.meta.followups.map((q) => <button key={q} type="button" className={styles.chip} disabled={!!blocked} onClick={() => send(q)}>{q}</button>)}</div>
                )}
              </div>
            ))}
            {busy && (
              <div className={styles.rowBot}>
                <div className={styles.working}>
                  <div className={styles.workHead}><span className={styles.dots}><i /><i /><i /></span>{status}<Elapsed since={run?.startedAt} /><button type="button" className={styles.stopLink} disabled={run?.stopping} onClick={() => stop(activeId || DRAFT_KEY)}>{run?.stopping ? "Stopping…" : "Stop"}</button></div>
                  <p className={styles.bgNote}>This is what I am doing right now. You can open another conversation or screen; I will keep working and tell you when it is ready.</p>
                  {run?.actions?.length > 0 ? (
                    <ul className={styles.actLog}>
                      {run.actions.map((a) => (
                        <li key={a.id} className={a.state === "running" ? styles.actNow : a.state === "error" ? styles.actErr : styles.actDone}>
                          {a.state === "running" ? <span className={styles.actSpin} /> : a.state === "error" ? <CloseIcon size={12} /> : <CheckIcon size={12} />}
                          <span>{a.label}</span>
                          {a.state !== "running" && a.ms > 600 && <em>{(a.ms / 1000).toFixed(1)}s</em>}
                          {a.state === "error" && <em>could not be read</em>}
                        </li>
                      ))}
                    </ul>
                  ) : plan && (
                    <ol className={styles.planList}>
                      {plan.steps.map((st, i) => { const done = Math.min(plan.done, plan.steps.length - 1); return <li key={st} className={i < done ? styles.planDone : i === done ? styles.planNow : ""}>{i < done ? <CheckIcon size={12} /> : <span className={styles.planDot} />}{st}</li>; })}
                    </ol>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className={styles.dock}>
            {error && <div className={styles.err}>{error}</div>}
            {blocked && <LimitBanner blocked={blocked} />}
            {dictation.error && <div className={styles.err}>{dictation.error}</div>}
            {dictation.listening && <div className={styles.listening}><span className={styles.recDot} />Listening… speak now, then press the mic again or Send</div>}
            <div className={styles.composer}>
              <textarea ref={box} className={styles.input} rows={1} value={input} maxLength={3000} readOnly={dictation.listening} disabled={!!blocked} placeholder={selectedAccountId ? "Ask about performance, spend, funnel, changes…" : "Pick an ad account to start"} onChange={(e) => { setInput(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`; }} onKeyDown={onKey} />
              {dictation.supported && (
                <span className={styles.micGroup}>
                  <button type="button" className={`${styles.micBtn} ${dictation.listening ? styles.micOn : ""}`} aria-label={dictation.listening ? "Stop voice input" : "Speak your question"} aria-pressed={dictation.listening} title={dictation.listening ? "Stop listening" : "Speak your question: it is typed into the box"} disabled={!!blocked} onClick={dictation.toggle}><MicIcon size={16} /></button>
                  <button type="button" className={styles.micLang} title={`Speaking in ${DICTATION_LANGS.find((l) => l.code === dictation.lang)?.name}. Click to switch.`} disabled={dictation.listening} onClick={() => dictation.setLang(DICTATION_LANGS[(DICTATION_LANGS.findIndex((l) => l.code === dictation.lang) + 1) % DICTATION_LANGS.length].code)}>{DICTATION_LANGS.find((l) => l.code === dictation.lang)?.label}</button>
                </span>
              )}
              {busy
                ? <button type="button" className={`${styles.sendBtn} ${styles.stopBtn}`} aria-label="Stop" title="Stop this answer" disabled={run?.stopping} onClick={() => stop(activeId || DRAFT_KEY)}><StopIcon size={14} /></button>
                : <button type="button" className={styles.sendBtn} aria-label="Send" disabled={!!blocked || input.trim().length < 2 || !selectedAccountId} onClick={() => send()}><SendIcon size={16} /></button>}
            </div>
          </div>
        </section>
      </div>
      {boardOpen && selectedAccountId && <PinBoard pins={pins} accountName={accountName} loading={pinsLoading} onUnpin={unpinFromBoard} onAsk={(t) => { setBoardOpen(false); askAbout(t); }} onClose={() => setBoardOpen(false)} />}
      {ctxOpen && selectedAccountId && <AccountContext accountId={selectedAccountId} accountName={accountName} initial={ctxData?.account === selectedAccountId ? ctxData : null} onClose={() => setCtxOpen(false)} onChange={setCtxCount} />}
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
