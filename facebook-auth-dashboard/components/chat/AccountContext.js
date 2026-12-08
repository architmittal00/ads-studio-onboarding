import { useCallback, useEffect, useState } from "react";
import { CloseIcon, PlusIcon } from "@/components/icons";
import styles from "@/styles/Chat.module.css";

// The shared context for one ad account: what the team has told Sentinel (website, what you sell, offers, site changes…). Everyone who
// uses the account sees and can fix it; the analyst reads it before answering and stops asking things that are already here.
export default function AccountContext({ accountId, accountName, initial, onClose, onChange }) {
  const [facts, setFacts] = useState(initial?.facts || null);
  const [keys, setKeys] = useState(initial?.keys || []);
  const [error, setError] = useState("");
  const [key, setKey] = useState("website");
  const [value, setValue] = useState("");
  const [date, setDate] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/chat/context?account=${encodeURIComponent(accountId)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Could not load the account context");
      setFacts(j.facts); setKeys(j.keys); onChange?.(j.facts.length);
    } catch (e) { setError(e.message); setFacts([]); }
  }, [accountId, onChange]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load once when the panel opens
    load();
  }, [load]);

  const spec = keys.find((k) => k.key === key) || {};
  const label = (k) => keys.find((x) => x.key === k)?.label || k;

  async function add(e) {
    e.preventDefault();
    if (saving || value.trim().length < 2) return;
    setSaving(true); setError("");
    try {
      const r = await fetch("/api/chat/context", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account: accountId, key, value, eventDate: spec.dated ? date : undefined }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Could not save");
      setValue(""); setDate(""); await load();
    } catch (err) { setError(err.message); }
    setSaving(false);
  }

  async function remove(id) {
    setError("");
    await fetch(`/api/chat/context?account=${encodeURIComponent(accountId)}&id=${id}`, { method: "DELETE" }).catch(() => {});
    load();
  }

  return (
    <div className={styles.modalScrim} role="dialog" aria-modal="true" aria-label="Account context" onClick={onClose}>
      <div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
        <div className={styles.modalHead}>
          <div>
            <div className={styles.modalTitle}>What Sentinel knows about {accountName || "this account"}</div>
            <p className={styles.modalSub}>Shared with everyone who uses this ad account, so nobody is asked twice. Business details only: no personal information. The analyst asks when something is missing instead of guessing.</p>
          </div>
          <button type="button" className={styles.footBtn} aria-label="Close" onClick={onClose}><CloseIcon size={14} /></button>
        </div>

        {facts === null && <p className={styles.modalSub}>Loading…</p>}
        {facts && facts.length === 0 && !error && <p className={styles.modalSub}>Nothing saved yet. Add your website and what you sell, or just tell Sentinel in the chat and it will remember.</p>}
        {facts && facts.length > 0 && (
          <ul className={styles.factList}>
            {facts.map((f) => (
              <li key={f.id} className={styles.fact}>
                <span className={styles.factKey}>{label(f.key)}{f.eventDate ? ` · ${f.eventDate}` : ""}</span>
                <span className={styles.factVal}>{f.value}</span>
                <span className={styles.factWho}>{f.mine ? "You" : "A teammate"}</span>
                <button type="button" className={styles.footBtn} aria-label="Remove" onClick={() => remove(f.id)}><CloseIcon size={12} /></button>
              </li>
            ))}
          </ul>
        )}

        <form className={styles.factForm} onSubmit={add}>
          <select className={styles.factSelect} value={key} onChange={(e) => setKey(e.target.value)}>{keys.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select>
          <input className={styles.factInput} value={value} maxLength={400} placeholder={spec.hint || ""} onChange={(e) => setValue(e.target.value)} />
          {spec.dated && <input className={styles.factDate} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
          <button type="submit" className={styles.factAdd} disabled={saving || value.trim().length < 2}><PlusIcon size={13} /> {spec.single ? "Save" : "Add"}</button>
        </form>
        {spec.single && facts?.some((f) => f.key === key) && <p className={styles.modalSub}>Saving replaces the current {spec.label?.toLowerCase()}.</p>}
        {error && <div className={styles.err}>{error}</div>}
      </div>
    </div>
  );
}
