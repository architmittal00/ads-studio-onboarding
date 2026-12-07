import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import Layout from "@/components/Layout";
import AccountSelect from "@/components/AccountSelect";
import ChatMarkdown from "@/components/chat/ChatMarkdown";
import ReportView from "@/components/chat/ReportView";
import { useAccounts } from "@/components/AccountProvider";
import { DRAFT_KEY, useChatRuns } from "@/components/chat/ChatRuns";
import { ChatIcon, CheckIcon, CloseIcon, CopyIcon, PlusIcon, SendIcon, StopIcon } from "@/components/icons";
import styles from "@/styles/Chat.module.css";

const SUGGESTIONS = [
  "How is my account doing over the last 7 days?",
  "Why did my ROAS change compared with the 7 days before?",
  "Which campaigns spend the most but return the least?",
  "Where is the biggest drop-off in my funnel right now?",
  "Do a full audit of my account for the last 30 days.",
  "What was changed in the account this week?",
  "Which ad sets wasted money in the last 14 days?",
  "Where am I losing people between click and purchase, and why?",
  "Who is adding to cart but not buying: which device or campaign?",
];

const usd = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const cents = (n) => (n < 0.1 ? `${(n * 100).toFixed(1)}¢` : usd(n));
const clock = (iso) => { try { return new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }); } catch { return ""; } };
const TOOL_LABEL = { get_funnel: "Walked the funnel", compare_periods: "Compared two periods", get_performance: "Read performance", get_changes: "Checked account changes", list_entities: "Looked up campaigns / ad sets", read_landing_page: "Read a landing page" };

function UsageMeter({ allowance }) {
  if (!allowance) return null;
  const bars = [["5 hours", allowance.fiveHour], ["7 days", allowance.week]];
  return (
    <div className={styles.meter} title="What you can use of the chat. Spend frees up gradually as older questions age out.">
      {bars.map(([label, w]) => {
        const pct = Math.min(100, Math.round((w.used / w.limit) * 100));
        return (
          <div key={label} className={styles.meterRow}>
            <span className={styles.meterLabel}>{label}</span>
            <span className={styles.meterTrack}><span className={`${styles.meterFill} ${pct >= 90 ? styles.meterHot : ""}`} style={{ width: `${pct}%` }} /></span>
            <span className={styles.meterNums}>{usd(w.used)} / {usd(w.limit)}</span>
          </div>
        );
      })}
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
      {meta && <span className={styles.footMeta}>{cents(meta.costUsd)} · {Math.round((meta.ms || 0) / 1000)}s</span>}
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
  useEffect(() => { setViewing(activeId); return () => setViewing(null); }, [activeId, setViewing]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [messages, status]);

  // A new conversation got its id from the server.
  useEffect(() => {
    if (!lastThread || lastThread.tick <= seenRef.current.thread) return;
    seenRef.current.thread = lastThread.tick;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- adopt the id the server gave the conversation we just started
    if (!activeId) { setActiveId(lastThread.id); setThreadAccount(lastThread.accountId); }
    refreshThreads();
  }, [lastThread, activeId, refreshThreads]);

  // An answer finished, here or in the background: show it if that conversation is open.
  useEffect(() => {
    if (!lastDone || lastDone.tick <= seenRef.current.done) return;
    seenRef.current.done = lastDone.tick;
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
    setActiveId(null); setThreadAccount(""); setMessages([]); setError("");
    setTimeout(() => box.current?.focus(), 0);
  }

  async function openThread(id) {
    if (id === activeId) return;
    setError("");
    try {
      const r = await fetch(`/api/chat/threads?id=${encodeURIComponent(id)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Could not open that conversation");
      setActiveId(j.thread.id); setThreadAccount(j.thread.accountId); setMessages(j.messages); setAllowance(j.allowance);
      if (j.thread.accountId) setSelectedAccountId(j.thread.accountId);
      if (j.run?.status === "running") watch(id, j.run);
      else if (j.run?.status === "error") setError("The last answer in this conversation did not finish. Please ask again.");
    } catch (e) { setError(e.message); }
  }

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

  async function send(text) {
    const message = (text ?? input).trim();
    if (busy || message.length < 2 || !selectedAccountId || blocked) return;
    setInput(""); setError("");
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
        <aside className={styles.rail}>
          <button type="button" className={styles.newBtn} onClick={newChat}><PlusIcon size={14} /> New chat</button>
          <div className={styles.threadList}>
            {threadsLoaded && threads.length === 0 && <p className={styles.railEmpty}>Your conversations will show up here.</p>}
            {threads.map((t) => (
              <div key={t.id} role="button" tabIndex={0} className={`${styles.thread} ${t.id === activeId ? styles.threadOn : ""}`} onClick={() => openThread(t.id)} onKeyDown={(e) => { if (e.key === "Enter") openThread(t.id); }}>
                <span className={styles.threadTitle}>{runs[t.id] ? <i className={styles.spin} title="Working on an answer" /> : unread.has(t.id) ? <i className={styles.unreadDot} title="New answer" /> : null}{t.title}</span>
                <span className={styles.threadSub}>{t.accountName || t.accountId}</span>
                <button type="button" className={styles.threadDel} aria-label="Delete conversation" onClick={(e) => removeThread(e, t.id)}><CloseIcon size={12} /></button>
              </div>
            ))}
          </div>
          <UsageMeter allowance={allowance} />
        </aside>

        <section className={styles.chat}>
          <header className={styles.head}>
            <div className={styles.headTitle}><ChatIcon size={16} /> Ask Sentinel</div>
            <div className={styles.headAcct}>
              <AccountSelect accounts={adAccounts} value={selectedAccountId} onChange={pickAccount} placeholder="Select an ad account…" loading={accountsLoading} />
            </div>
          </header>

          <div className={styles.scroll} ref={scroller}>
            {empty && (
              <div className={styles.hello}>
                <h1 className={styles.helloTitle}>What do you want to know about {accountName || "your ad account"}?</h1>
                <p className={styles.helloSub}>Ask in plain words. I investigate your live Meta data like an analyst: what moved, why, where and when, with charts, and a prioritised plan of what to do. I read the account, I never change it. E-commerce and marketing questions only. Tip: tell me what you changed and when (discounts, site revamp) and I will line it up against the data.</p>
                <div className={styles.chips}>
                  {SUGGESTIONS.map((s) => <button key={s} type="button" className={styles.chip} disabled={!selectedAccountId || busy || !!blocked} onClick={() => send(s)}>{s}</button>)}
                </div>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={m.role === "user" ? styles.rowUser : styles.rowBot}>
                <div className={m.role === "user" ? styles.bubbleUser : styles.bubbleBot}>
                  {m.role === "user" ? m.content : m.meta?.blocks?.length ? <ReportView blocks={m.meta.blocks} /> : <ChatMarkdown text={m.content} />}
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
                  <div className={styles.workHead}><span className={styles.dots}><i /><i /><i /></span>{status}<button type="button" className={styles.stopLink} disabled={run?.stopping} onClick={() => stop(activeId || DRAFT_KEY)}>{run?.stopping ? "Stopping…" : "Stop"}</button></div>
                  <p className={styles.bgNote}>You can open another conversation or screen. I will keep working and tell you when it is ready.</p>
                  {plan && (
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
            {blocked && (
              <div className={styles.limit}>
                You&apos;ve used your {blocked.window === "week" ? "7-day" : "5-hour"} allowance. {blocked.resetsAt ? `More frees up around ${clock(blocked.resetsAt)}.` : ""}
              </div>
            )}
            <div className={styles.composer}>
              <textarea ref={box} className={styles.input} rows={1} value={input} maxLength={3000} disabled={!!blocked} placeholder={selectedAccountId ? "Ask about performance, spend, funnel, changes…" : "Pick an ad account to start"} onChange={(e) => { setInput(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`; }} onKeyDown={onKey} />
              {busy
                ? <button type="button" className={`${styles.sendBtn} ${styles.stopBtn}`} aria-label="Stop" title="Stop this answer" disabled={run?.stopping} onClick={() => stop(activeId || DRAFT_KEY)}><StopIcon size={14} /></button>
                : <button type="button" className={styles.sendBtn} aria-label="Send" disabled={!!blocked || input.trim().length < 2 || !selectedAccountId} onClick={() => send()}><SendIcon size={16} /></button>}
            </div>
          </div>
        </section>
      </div>
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
