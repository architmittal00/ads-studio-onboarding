import { useEffect, useRef, useState } from "react";
import Loader from "@/components/Loader";
import { track } from "@/lib/analytics";
import styles from "@/styles/Home.module.css";

// The Audience Builder's chat: describe who to reach, or paste any website (yours or a competitor's), and get up to five audiences
// (close match, related, explore), each at least 20 lakh people. Tick the ones you want (at most five), confirm their names, create them all here.
const MAX_PICK = 5;
const TIER_STYLE = { match: "rgba(34,197,94,.16)", adjacent: "rgba(59,130,246,.16)", explore: "rgba(245,158,11,.18)" };
const EXAMPLES = ["Women who buy skincare and haircare", "https://www.mamaearth.in", "Premium fitness buyers who order prepaid"];
const IDEAL = [5_000_000, 10_000_000];

const people = (n) => (n >= 1e7 ? `${+(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `${+(n / 1e5).toFixed(2)} L` : Math.round(n).toLocaleString("en-IN"));

async function post(path, body) {
  let res;
  try { res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(58000) }); }
  catch { throw new Error("That took too long. Try again."); }
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { error: `Request failed (${res.status})` }; }
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

const sizeText = (s) => `${s.exact ? "" : "~"}${people(s.estimate)} people${s.exact ? "" : ` (likely ${people(s.low)} to ${people(s.high)})`}`;
const describe = (s) => s.selection.categories.map((c) => c.cat.replace(/_/g, " ")).join(", ") || "any category";
// what goes back to the server as the assistant's turn, so a follow-up ("broader", "only women") builds on it
const memo = (m) => `${m.reply}${m.business ? ` Brand: ${m.business}.` : ""} Suggested: ${(m.suggestions || []).map((s) => `${s.name} [${s.tierLabel}; ${describe(s)}; ${people(s.estimate)}]`).join("; ")}.`;

function Avatar() {
  return <div aria-hidden style={{ width: 28, height: 28, borderRadius: 999, flex: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 800, background: "var(--accent, #6d4aff)", color: "#fff" }}>✦</div>;
}

export default function AudienceChat({ accountId, blocked, onUseManually }) {
  const [msgs, setMsgs] = useState([]);        // [{ role: "user", text } | { role: "assistant", reply, business, suggestions, notes, error }]
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState({});    // key (m<index>-<id>) -> true
  const [confirm, setConfirm] = useState(null); // { rows: [{ key, preview }], names: { key: label } } | null
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);      // [{ audienceName, ok, error }]
  const scroller = useRef(null);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); }, [msgs.length, busy, done]);

  const all = msgs.flatMap((m, mi) => (m.suggestions || []).map((s) => ({ ...s, key: `m${mi}-${s.id}` })));
  const chosen = all.filter((s) => picked[s.key]);

  async function send(text) {
    const t = String(text ?? input).trim();
    if (!t || busy) return;
    const next = [...msgs, { role: "user", text: t }];
    setMsgs(next); setInput(""); setBusy(true); setDone(null);
    track("audience_chat_asked", { hasUrl: /https?:\/\/|\.\w{2,}\//i.test(t) });
    try {
      const j = await post("/api/audience/plan", { messages: next.map((m) => (m.role === "user" ? { role: "user", text: m.text } : { role: "assistant", text: memo(m) })) });
      setMsgs([...next, { role: "assistant", ...j }]);
    } catch (e) { setMsgs([...next, { role: "assistant", reply: "", suggestions: [], error: e.message }]); }
    setBusy(false);
  }

  function toggle(key) { setPicked((p) => { if (!p[key] && Object.values(p).filter(Boolean).length >= MAX_PICK) { setError(`You can create at most ${MAX_PICK} at a time.`); return p; } setError(""); return { ...p, [key]: !p[key] }; }); }

  // the check before anything is sent: each audience is validated and sized, then the person confirms (and can change) the names
  async function openConfirm() {
    setError(""); setCreating(true);
    try {
      const j = await post("/api/audience/create-many", { accountId, audiences: chosen.map((s) => ({ audienceName: s.name, selection: s.selection })), confirm: false });
      const bad = j.results.find((r) => !r.ok);
      if (bad) throw new Error(`${bad.audienceName}: ${bad.error}`);
      setConfirm({ rows: chosen.map((s, i) => ({ key: s.key, s, preview: j.results[i].preview })), names: Object.fromEntries(chosen.map((s) => [s.key, s.name])) });
    } catch (e) { setError(e.message); }
    setCreating(false);
  }
  async function create() {
    const labels = confirm.rows.map((r) => String(confirm.names[r.key] || "").trim());
    if (labels.some((l) => !l)) return setError("Every audience needs a name.");
    if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) return setError("Give each audience its own name.");
    setCreating(true); setError("");
    try {
      const j = await post("/api/audience/create-many", { accountId, audiences: confirm.rows.map((r, i) => ({ audienceName: labels[i], selection: r.s.selection })), confirm: true });
      setDone(j.results); setConfirm(null);
      track("audiences_created_from_chat", { count: j.results.filter((r) => r.ok && r.sent).length, failed: j.results.filter((r) => !(r.ok && r.sent)).length });
      setPicked((p) => { const n = { ...p }; for (const r of confirm.rows) delete n[r.key]; return n; });
    } catch (e) { setError(e.message); }
    setCreating(false);
  }

  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", padding: 0, overflow: "hidden" }}>
      <div ref={scroller} style={{ display: "flex", flexDirection: "column", gap: 16, padding: 20, minHeight: 360, maxHeight: "62vh", overflowY: "auto" }}>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
          <Avatar />
          <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            <div style={{ fontSize: 14 }}>
              <b>Tell me who you want to reach.</b> Describe your customers, or paste a website (yours or a competitor’s) and I’ll suggest audiences to try, each with its size. Every audience I suggest has at least 20 lakh people.
            </div>
            {msgs.length === 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {EXAMPLES.map((e) => <button key={e} type="button" className={styles.tab} style={{ margin: 0 }} onClick={() => send(e)}>{e}</button>)}
              </div>
            )}
          </div>
        </div>

        {msgs.map((m, mi) => m.role === "user" ? (
          <div key={mi} style={{ alignSelf: "flex-end", maxWidth: "80%", background: "var(--accent, #6d4aff)", color: "#fff", borderRadius: "14px 14px 4px 14px", padding: "9px 14px", fontSize: 14, wordBreak: "break-word" }}>{m.text}</div>
        ) : (
          <div key={mi} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <Avatar />
            <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0, flex: 1 }}>
              {m.error && <div className={styles.error}>{m.error}</div>}
              {m.reply && <div style={{ fontSize: 14 }}>{m.reply}</div>}
              {(m.notes || []).map((n) => <div key={n} className={styles.muted} style={{ fontSize: 12 }}>{n}</div>)}
              {(m.suggestions || []).map((s) => {
                const key = `m${mi}-${s.id}`;
                const ideal = s.estimate >= IDEAL[0] && s.estimate <= IDEAL[1];
                return (
                  <label key={key} style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer", border: `1px solid ${picked[key] ? "var(--accent, #6d4aff)" : "var(--border)"}`, background: picked[key] ? "rgba(109,74,255,.06)" : "transparent", borderRadius: 12, padding: 12 }}>
                    <input type="checkbox" checked={!!picked[key]} onChange={() => toggle(key)} style={{ marginTop: 4 }} />
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: TIER_STYLE[s.tier] }}>{s.tierLabel}</span>
                        <b style={{ fontSize: 14 }}>{s.name}</b>
                        {ideal && <span style={{ fontSize: 11, color: "#15803d", fontWeight: 700 }}>Ideal size</span>}
                      </div>
                      <div style={{ fontSize: 13 }}>{s.why}</div>
                      <div className={styles.muted} style={{ fontSize: 12, wordBreak: "break-word" }}>{describe(s)}{s.filters?.length ? ` · filters: ${s.filters.map((f) => f.replace(/_/g, " ")).join(", ")}` : ""}</div>
                      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>{sizeText(s)}</span>
                        {onUseManually && <button type="button" className={styles.btnSecondary} style={{ fontSize: 12, padding: "2px 10px" }} onClick={(e) => { e.preventDefault(); onUseManually(s.selection); }}>Edit by hand</button>}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
        {busy && <div style={{ display: "flex", gap: 10, alignItems: "center" }}><Avatar /><Loader inline label="Reading and matching categories…" /></div>}
        {done && (
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <Avatar />
            <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
              <b>{done.some((r) => r.ok && r.sent) ? "Audience creation started" : "Nothing was created"}</b>
              {done.map((r) => <span key={r.audienceName}>{r.ok && r.sent ? "✓" : "✗"} {r.preview?.audienceName || r.audienceName}{r.ok && r.sent ? "" : ` — ${r.error}`}</span>)}
              <span className={styles.muted} style={{ fontSize: 12 }}>They are built in the background and take a few minutes to appear in your ad account.</span>
            </div>
          </div>
        )}
      </div>

      {chosen.length > 0 && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, borderTop: "1px solid var(--border)", padding: "10px 20px" }}>
          <span style={{ fontSize: 13 }}>{chosen.length} selected{chosen.length >= MAX_PICK ? " (the most at once)" : ""}</span>
          <button type="button" className={styles.btnPrimary} disabled={!accountId || !!blocked || creating} onClick={openConfirm} title={blocked || (accountId ? "" : "Select an ad account first")}>{creating && !confirm ? "Checking…" : `Create ${chosen.length} audience${chosen.length > 1 ? "s" : ""}`}</button>
        </div>
      )}
      {error && !confirm && <div className={styles.error} style={{ margin: "0 20px 10px" }}>{error}</div>}

      <form onSubmit={(e) => { e.preventDefault(); send(); }} style={{ display: "flex", gap: 8, borderTop: "1px solid var(--border)", padding: 14 }}>
        <input className={styles.select} style={{ flex: 1, minWidth: 0 }} value={input} onChange={(e) => setInput(e.target.value)} placeholder={msgs.length ? "Refine it: broader, only women, add haircare…" : "e.g. people who buy healthy snacks, or https://example.com"} maxLength={1500} autoFocus />
        <button type="submit" className={styles.btnPrimary} disabled={busy || !input.trim()}>Send</button>
      </form>

      {confirm && (
        <div onClick={creating ? undefined : () => setConfirm(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 900, padding: 16 }}>
          <div role="dialog" aria-label="Confirm the audiences" onClick={(e) => e.stopPropagation()} style={{ background: "var(--bg)", color: "var(--t1)", border: "1px solid var(--border)", borderRadius: 14, padding: 22, width: "min(620px, 100%)", display: "flex", flexDirection: "column", gap: 12, maxHeight: "90vh", overflow: "auto" }}>
            <strong style={{ fontSize: 16 }}>Name your audience{confirm.rows.length > 1 ? "s" : ""}</strong>
            <span style={{ fontSize: 13 }}>They will be created in <b>{confirm.rows[0].preview.accountName}</b>. Change a name if you like.</span>
            {confirm.rows.map((r) => (
              <div key={r.key} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 10, display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className={styles.muted} style={{ fontSize: 12 }}>SR - {r.preview.accountName} -</span>
                  <input className={styles.select} style={{ flex: 1, minWidth: 160, fontWeight: 700 }} value={confirm.names[r.key]} maxLength={80} aria-label="Audience name" onChange={(e) => setConfirm((c) => ({ ...c, names: { ...c.names, [r.key]: e.target.value } }))} />
                </div>
                <span>{sizeText(r.preview)}</span>
                {(r.preview.warnings || []).map((w) => <span key={w} className={styles.muted} style={{ fontSize: 12 }}>⚠ {w}</span>)}
              </div>
            ))}
            <span className={styles.muted} style={{ fontSize: 12 }}>This sends your customers' hashed phone numbers and emails from the data warehouse to this ad account, through the audience pipeline. Each audience is built in the background.</span>
            {error && <div className={styles.error}>{error}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className={styles.btnSecondary} disabled={creating} onClick={() => { setConfirm(null); setError(""); }}>Cancel</button>
              <button type="button" className={styles.btnPrimary} disabled={creating} onClick={create}>{creating ? "Sending…" : `Create ${confirm.rows.length}`}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
