import { useEffect, useMemo, useState } from "react";
import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import { canUseRcaLab } from "@/lib/rcaSpike/access";
import { MODELS } from "@/lib/rcaSpike/models";
import Layout from "@/components/Layout";
import AccountSelect from "@/components/AccountSelect";
import { useAccounts } from "@/components/AccountProvider";
import styles from "@/styles/Home.module.css";

// TEMPORARY test tool (to be removed): ask an RCA question about an ad account and see the model's answer, every tool it
// called, the tokens and the real cost. Results are kept in this browser so a reload does not lose them.

const SAMPLES = [
  "Why did my ROAS change in the last 7 days compared with the 7 days before?",
  "Which campaigns are responsible for the change in cost per purchase over the last 7 days versus the previous 7 days?",
  "Where in the funnel (click, landing page view, add to cart, checkout, purchase) is the biggest drop-off right now, and has it got worse than the week before?",
  "Did my spend change a lot over the last 3 days compared with the 3 days before? What drove it?",
  "Was any change made in the account in the last 7 days that could explain a shift in performance?",
  "My CPM looks higher recently. Is it a specific placement, age/gender group, or campaign?",
  "Which ad sets wasted the most money (high spend, few or no purchases) in the last 14 days?",
  "Which ads show creative fatigue (frequency rising and CTR falling) over the last 14 days compared with the 14 before?",
  "If my target ROAS is 3, is my average order value a limiting factor? Do the AOV math using the last 30 days.",
  "Give me a full diagnosis of the account for the last 30 days: what is working, what is broken, and the top 3 actions.",
];
const KEY = "rca-lab-results-v1";
const usd = (n) => (typeof n === "number" ? `$${n.toFixed(4)}` : "–");

function Bold({ text }) {
  return text.split("**").map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : <span key={i}>{part}</span>));
}

export default function RcaLab() {
  const { adAccounts, accountsLoading, selectedAccountId, setSelectedAccountId } = useAccounts();
  const [model, setModel] = useState(MODELS[0].id);
  const [question, setQuestion] = useState("");
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState({});
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of what this browser saved
    try { setResults(JSON.parse(localStorage.getItem(KEY) || "[]")); } catch { /* nothing saved */ }
  }, []);
  const save = (next) => { setResults(next); try { localStorage.setItem(KEY, JSON.stringify(next.slice(0, 80))); } catch { /* storage full */ } };

  async function ask(q) {
    const t0 = Date.now();
    let rec;
    try {
      const res = await fetch("/api/fb/rca-spike", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: selectedAccountId, question: q, model }) });
      const text = await res.text();
      let j; try { j = JSON.parse(text); } catch { j = { error: res.status === 504 ? "Timed out after 2 minutes (the data query was too heavy)." : `HTTP ${res.status}` }; }
      rec = { id: `${Date.now()}-${Math.random()}`, question: q, wallMs: Date.now() - t0, accountId: selectedAccountId, ...j };
    } catch (e) {
      rec = { id: `${Date.now()}-${Math.random()}`, question: q, wallMs: Date.now() - t0, error: String(e.message || e) };
    }
    setResults((prev) => { const next = [rec, ...prev]; try { localStorage.setItem(KEY, JSON.stringify(next.slice(0, 80))); } catch { /* ignore */ } return next; });
  }

  async function runOne() {
    if (!question.trim() || !selectedAccountId) return;
    setBusy("Asking…");
    await ask(question.trim());
    setBusy("");
  }
  async function runTen() {
    if (!selectedAccountId) return;
    for (let i = 0; i < SAMPLES.length; i++) {
      setBusy(`Running question ${i + 1} of ${SAMPLES.length}… (about 40 seconds each, keep this tab open)`);
      await ask(SAMPLES[i]);
    }
    setBusy("");
  }

  const totals = useMemo(() => {
    const ok = results.filter((r) => r.usage);
    return { runs: results.length, answered: ok.length, cost: ok.reduce((s, r) => s + r.usage.costUsd, 0), tokens: ok.reduce((s, r) => s + r.usage.promptTokens + r.usage.completionTokens, 0) };
  }, [results]);

  function copyReport() {
    const md = results.slice().reverse().map((r) => `### ${r.question}\n- model: ${r.model} · account: ${r.account || r.accountId} · ${Math.round((r.wallMs || 0) / 1000)} s · requests ${r.usage?.requests ?? "-"} · tokens in ${r.usage?.promptTokens ?? "-"} / out ${r.usage?.completionTokens ?? "-"} · cost ${usd(r.usage?.costUsd)}\n- tools: ${(r.trace || []).map((t) => `${t.tool}(${JSON.stringify(t.args)})`).join("; ")}\n\n${r.answer || `(no answer: ${r.error || r.stopped})`}\n`).join("\n");
    navigator.clipboard?.writeText(`${md}\nTOTAL: ${totals.answered} answered, ${usd(totals.cost)}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  }

  return (
    <Layout>
      <Head><title>RCA Lab · Facebook Auth Dashboard</title></Head>
      <div className={styles.page}>
        <main className={styles.main} style={{ maxWidth: 980, margin: "0 auto" }}>
          <h1 className={styles.h1}>RCA Lab</h1>
          <p className={styles.sub} style={{ marginTop: -8, marginBottom: 16 }}>
            Ask a root-cause question about an ad account. A cheap open-weight model uses read-only tools on your live Meta data. You see its answer, every tool it called, the tokens and the real cost. Temporary test tool. It sends summaries of the account data (not raw rows) to OpenRouter, with training on your data switched off.
          </p>

          <div className={styles.card} style={{ marginBottom: 16, display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <p className={styles.sub} style={{ marginBottom: 6 }}>Ad account</p>
              <AccountSelect accounts={adAccounts} value={selectedAccountId} onChange={setSelectedAccountId} placeholder="Select an ad account…" loading={accountsLoading} />
            </div>
            <div>
              <p className={styles.sub} style={{ marginBottom: 6 }}>Model</p>
              <select className={styles.select} style={{ width: "100%" }} value={model} onChange={(e) => setModel(e.target.value)} disabled={!!busy}>
                {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}{m.tested ? "" : " · not tested yet"}</option>)}
              </select>
            </div>
            <div>
              <p className={styles.sub} style={{ marginBottom: 6 }}>Your question</p>
              <textarea className={styles.select} style={{ width: "100%", minHeight: 70, fontFamily: "inherit" }} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Why did my CPA go up this week?" disabled={!!busy} />
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                {SAMPLES.map((s, i) => (
                  <button key={s} type="button" className={styles.btnSecondary} style={{ fontSize: 12, padding: "4px 8px" }} onClick={() => setQuestion(s)} disabled={!!busy} title={s}>Sample {i + 1}</button>
                ))}
              </div>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button type="button" className={styles.btnPrimary} onClick={runOne} disabled={!!busy || !question.trim() || !selectedAccountId}>Ask</button>
              <button type="button" className={styles.btnSecondary} onClick={runTen} disabled={!!busy || !selectedAccountId}>Run the 10 sample questions (about 7 minutes, about 6 cents)</button>
              {busy && <span className={styles.sub} style={{ margin: 0 }}>{busy}</span>}
            </div>
          </div>

          <div className={styles.card} style={{ marginBottom: 16, display: "flex", gap: 24, flexWrap: "wrap", alignItems: "center" }}>
            <span><strong>{totals.answered}</strong> answered of {totals.runs}</span>
            <span>Total cost <strong>{usd(totals.cost)}</strong></span>
            <span>Average <strong>{totals.answered ? usd(totals.cost / totals.answered) : "–"}</strong></span>
            <span>{totals.tokens.toLocaleString("en-IN")} tokens</span>
            <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
              <button type="button" className={styles.btnSecondary} onClick={copyReport} disabled={!results.length}>{copied ? "Copied" : "Copy everything as text"}</button>
              <button type="button" className={styles.btnSecondary} onClick={() => save([])} disabled={!results.length || !!busy}>Clear</button>
            </span>
          </div>

          {results.map((r) => (
            <div key={r.id} className={styles.card} style={{ marginBottom: 12 }}>
              <p style={{ fontWeight: 600, marginBottom: 4 }}>{r.question}</p>
              <p className={styles.sub} style={{ marginBottom: 10 }}>
                {r.model ? `${MODELS.find((m) => m.id === r.model)?.label.split(" (")[0] || r.model} · ` : ""}{Math.round((r.wallMs || 0) / 1000)} s
                {r.usage ? ` · ${r.usage.requests} model calls · ${r.usage.promptTokens.toLocaleString("en-IN")} in / ${r.usage.completionTokens.toLocaleString("en-IN")} out tokens · ` : ""}
                {r.usage ? <strong>{usd(r.usage.costUsd)}</strong> : null}
              </p>
              {r.answer ? <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.5, fontSize: 13.5 }}><Bold text={r.answer} /></div> : <div className={styles.error}>No answer: {r.error || r.stopped}</div>}
              {r.trace?.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <button type="button" className={styles.btnSecondary} style={{ fontSize: 12, padding: "3px 8px" }} onClick={() => setOpen((o) => ({ ...o, [r.id]: !o[r.id] }))}>
                    {open[r.id] ? "Hide" : "Show"} the {r.trace.length} tool calls
                  </button>
                  {open[r.id] && (
                    <ol style={{ margin: "8px 0 0 18px", padding: 0, fontSize: 12.5 }}>
                      {r.trace.map((t, i) => (
                        <li key={i} style={{ marginBottom: 4 }}>
                          <code>{t.tool}</code> {JSON.stringify(t.args)} <span className={styles.muted}>· round {t.step} · {t.approxTokens} tokens · {t.ms} ms</span>
                          {t.error && <span style={{ color: "var(--red)" }}> · {t.error}</span>}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </div>
          ))}
        </main>
      </div>
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !canUseRcaLab(session)) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
