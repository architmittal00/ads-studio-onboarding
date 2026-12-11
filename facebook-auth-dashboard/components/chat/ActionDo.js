import { useEffect, useState } from "react";
import styles from "@/styles/Chat.module.css";

// The "do it" button of an action card: preview the exact change, Confirm, then Done with Undo. Nothing changes in the account before Confirm.
const LABEL = { campaign: "campaign", adset: "ad set", ad: "ad" };
const cta = (d) => (d.kind === "batch" ? `Review and make these ${d.steps?.length || ""} changes` : d.kind === "app_action" ? "Review and make this change" : d.kind === "adset_copy" ? "Review and duplicate this ad set (paused)" : d.kind === "adset_audience" ? "Review and change this ad set's audiences" : d.kind === "launch" ? (d.plan?.campaign?.existing_campaign_id ? "Review and add the ad set (paused)" : "Review and create this campaign (paused)") : d.kind === "pause" ? `Pause this ${LABEL[d.level]}` : d.kind === "resume" ? `Turn this ${LABEL[d.level]} back on` : `${d.pct > 0 ? "Raise" : "Cut"} budget ${d.pct > 0 ? "+" : ""}${d.pct}%`);

const history = new Map(); // account -> Promise of what was already done there
const loadHistory = (accountId, force) => {
  if (force || !history.has(accountId)) history.set(accountId, fetch(`/api/chat/act?account=${encodeURIComponent(accountId)}`).then((r) => (r.ok ? r.json() : { actions: [] })).then((j) => j.actions || []).catch(() => []));
  return history.get(accountId);
};
const post = (body) => fetch("/api/chat/act", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()).catch(() => ({ ok: false, error: "Could not reach the server: nothing was changed." }));

const WORKING = {
  launch: ["Creating it in your Meta ad account", "Setting up the ad sets and audiences", "Checking what Meta accepted", "Almost done"],
  batch: ["Making the changes one after the other", "Checking each one with Meta", "Almost done"],
  adset_copy: ["Copying the ad set in Meta", "Applying the name and audiences", "Almost done"],
  app_action: ["Sending the change to Meta", "Checking it went through"],
};
// A running action: spinner, what is happening now (moves on as time passes), seconds elapsed, and a sliding bar, so it never looks stuck.
function Progress({ kind, checking }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => { const t = setInterval(() => setSecs((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  const steps = checking ? ["Checking the current state in Meta"] : WORKING[kind] || ["Making the change in Meta"];
  const label = steps[Math.min(steps.length - 1, Math.floor(secs / 4))];
  return (
    <div className={styles.prog} role="status" aria-live="polite">
      <div className={styles.progTop}><i className={styles.progSpin} /><span className={styles.progLabel}>{label}…</span><span className={styles.progTime}>{secs}s</span></div>
      <div className={styles.progBar}><i /></div>
      {!checking && <div className={styles.progNote}>Keep this page open until it says Done. Nothing is switched on.</div>}
    </div>
  );
}

export default function ActionDo({ d, accountId, auto }) {
  const [state, setState] = useState(auto ? "loading" : "idle"); // idle | loading | preview | running | done | undone | error
  const [pv, setPv] = useState(null);
  const [msg, setMsg] = useState("");
  const [actionId, setActionId] = useState(null);

  useEffect(() => {
    let live = true;
    if (!accountId) return undefined;
    loadHistory(accountId).then((list) => {
      const hit = list.find((x) => x.kind === d.kind && x.entityId === d.id && !x.undone);
      if (live && hit) { setState("done"); setActionId(hit.id); setMsg(`Done earlier: ${hit.text}`); }
    });
    return () => { live = false; };
  }, [accountId, d.kind, d.id]);

  const showPreview = (r) => {
    if (!r.ok) { setState("error"); setMsg(r.error || "This cannot be done."); return; }
    setPv(r); setState("preview");
  };
  const open = () => { setState("loading"); setMsg(""); post({ op: "preview", accountId, do: d }).then(showPreview); };
  useEffect(() => {
    // a change asked for in the chat opens its confirmation right away
    if (auto && accountId) post({ op: "preview", accountId, do: d }).then(showPreview);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    setState("running");
    const r = await post({ op: "run", accountId, do: d });
    if (!r.ok) { setState("error"); setMsg(r.error || "It did not go through."); return; }
    setActionId(r.actionId); setMsg(r.done); setState("done");
    loadHistory(accountId, true);
  };
  const undo = async () => {
    setState("running");
    const r = await post({ op: "undo", actionId });
    setMsg(r.ok ? r.done : r.error || "Could not undo."); setState(r.ok ? "undone" : "done");
    loadHistory(accountId, true);
  };

  if (!accountId) return null;
  return (
    <div className={styles.doBox}>
      {(state === "idle" || state === "error") && <button type="button" className={styles.doBtn} onClick={open}>{cta(d)}</button>}
      {state === "loading" && <Progress kind={d.kind} checking />}
      {state === "preview" && pv && (
        <div className={styles.doPanel} role="group" aria-label="Confirm the change">
          <div className={styles.doTitle}>{pv.entity.name}</div>
          <div className={styles.doText} style={{ whiteSpace: "pre-line" }}>{pv.change.text}</div>
          {pv.change.fromText && <div className={styles.doDiff}><s>{pv.change.fromText}</s> → <b>{pv.change.toText}</b></div>}
          <div className={styles.doRow}>
            <button type="button" className={styles.doBtn} onClick={run}>Confirm</button>
            <button type="button" className={styles.actionBtn} onClick={() => setState("idle")}>Cancel</button>
          </div>
          <div className={styles.doNote}>{d.kind === "batch" ? "Makes all of these changes in your Meta ad account now, one after the other." : d.kind === "app_action" ? "Makes this change in your Meta ad account now." : d.kind === "adset_copy" ? "Creates paused copies in your Meta ad account. Nothing spends until you turn them on." : d.kind === "adset_audience" ? "Changes this ad set's audiences in your Meta ad account now." : d.kind === "launch" ? "Creates this in your Meta ad account, paused. Nothing spends until you turn it on." : `Changes this ${LABEL[d.level]} in your Meta ad account now. You can undo it afterwards.`}</div>
        </div>
      )}
      {state === "running" && <Progress kind={d.kind} />}
      {state === "done" && <div className={styles.doDone}><span style={{ flex: "1 1 100%" }}>✓ {msg}</span>{actionId && <button type="button" className={styles.actionBtn} onClick={undo}>Undo</button>}</div>}
      {state === "undone" && <div className={styles.doDone}><span>{msg}</span></div>}
      {state === "error" && msg && <div className={styles.doError}>{msg}</div>}
    </div>
  );
}
