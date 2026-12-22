import { useEffect, useRef, useState } from "react";
import styles from "@/styles/Home.module.css";

// Ads Manager-style filters: `AddFilterMenu` ("+ Add filter" with a list of filter kinds) and `FilterPill` (one active filter: its name and picked values on a
// button that opens a checkbox list with counts, a search box when the list is long, and Clear / Done). Used by the Copy Ads picker.

function useDismiss(open, setOpen, ref) {
  useEffect(() => {
    if (!open) return;
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps
}

/** options: [{ id, label }] the filter kinds not added yet. */
export function AddFilterMenu({ options, onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, setOpen, ref);
  if (!options.length) return null;
  return (
    <span className={styles.fmWrap} ref={ref}>
      <button type="button" className={styles.fmTrigger} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>+ Add filter <span className={styles.fmCaret}>▼</span></button>
      {open && (
        <div className={styles.fmPop} role="menu" style={{ minWidth: 200 }}>
          <div className={styles.fmList}>
            {options.map((o) => <button key={o.id} type="button" role="menuitem" className={styles.fmRow} onClick={() => { setOpen(false); onPick(o.id); }}><span className={styles.fmLabel}>{o.label}</span></button>)}
          </div>
        </div>
      )}
    </span>
  );
}

/** One active filter. options: [{ key, label, count }]; selected: keys. */
export function FilterPill({ label, options, selected, onToggle, onClear, onRemove, autoOpen, emptyText = "No ads to choose from" }) {
  const [open, setOpen] = useState(!!autoOpen);
  const [q, setQ] = useState("");
  const ref = useRef(null);
  useDismiss(open, setOpen, ref);
  const picked = options.filter((o) => selected.includes(o.key));
  const summary = picked.length === 0 ? "Any" : picked.length <= 2 ? picked.map((o) => o.label).join(", ") : `${picked[0].label} +${picked.length - 1}`;
  const shown = q.trim() ? options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase())) : options;
  return (
    <span className={styles.fmWrap} ref={ref}>
      <span className={`${styles.fmTrigger} ${picked.length ? styles.fmTriggerOn : ""}`} style={{ paddingRight: 8 }}>
        <button type="button" className={styles.fmTriggerText} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{ border: "none", background: "none", color: "inherit", font: "inherit", cursor: "pointer", padding: 0 }}>
          {label}: <span style={{ fontWeight: 600 }}>{summary}</span> <span className={styles.fmCaret}>▼</span>
        </button>
        <button type="button" className={styles.fmX} aria-label={`Remove the ${label} filter`} onClick={onRemove}>×</button>
      </span>
      {open && (
        <div className={styles.fmPop} role="listbox" aria-label={label}>
          {options.length > 8 && <input className={styles.fmSearch} autoFocus placeholder={`Search ${label.toLowerCase()}…`} value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className={styles.fmList}>
            {shown.length === 0 && <div className={styles.fmEmpty}>{options.length ? "Nothing matches" : emptyText}</div>}
            {shown.map((o) => {
              const on = selected.includes(o.key);
              return (
                <button key={o.key} type="button" role="option" aria-selected={on} className={styles.fmRow} onClick={() => onToggle(o.key)}>
                  <span className={`${styles.fmBox} ${on ? styles.fmBoxOn : ""}`}>{on ? "✓" : ""}</span>
                  <span className={styles.fmLabel} title={o.label}>{o.label}</span>
                  <span className={styles.fmCount}>{o.count}</span>
                </button>
              );
            })}
          </div>
          <div className={styles.fmFoot}>
            <button type="button" className={styles.fmLink} disabled={!selected.length} onClick={onClear}>Clear</button>
            <button type="button" className={styles.fmLink} onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </span>
  );
}

/**
 * One metric condition ("Spend ≥ 500"): the pill opens an editor with the metric, the comparison and the number. Apply commits the draft (the table only changes then);
 * a pill with a dashed border has a change that is not applied yet.
 */
export function MetricPill({ condition, metrics, operators, bases, onChange, onApply, onRemove, pending, autoOpen }) {
  const [open, setOpen] = useState(!!autoOpen);
  useEffect(() => { if (autoOpen) setOpen(true); }, [autoOpen]);   // a filter just added opens its editor even though the pill mounted a moment earlier
  const ref = useRef(null);
  useDismiss(open, setOpen, ref);
  const metric = metrics.find((m) => m.key === condition.metricKey);
  const op = operators.find((o) => o.value === condition.operator);
  const value = condition.value === "" || condition.value == null ? "…" : condition.value;
  const apply = () => { onApply(); setOpen(false); };
  return (
    <span className={styles.fmWrap} ref={ref}>
      <span className={`${styles.fmTrigger} ${styles.fmTriggerOn} ${pending ? styles.fmTriggerPending : ""}`} style={{ paddingRight: 8 }} title={pending ? "Not applied yet: press Apply" : undefined}>
        <button type="button" className={styles.fmTriggerText} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{ border: "none", background: "none", color: "inherit", font: "inherit", cursor: "pointer", padding: 0 }}>
          {metric?.label || condition.metricKey}{condition.basis === "change" ? " (% change)" : ""} {op?.label} <span style={{ fontWeight: 600 }}>{value}{condition.basis === "change" && value !== "…" ? "%" : ""}</span> <span className={styles.fmCaret}>▼</span>
        </button>
        <button type="button" className={styles.fmX} aria-label="Remove this metric filter" onClick={onRemove}>×</button>
      </span>
      {open && (
        <div className={styles.fmPop} role="dialog" aria-label="Metric filter" style={{ minWidth: 280 }}>
          <label className={styles.fmField}>Metric
            <select className={styles.select} value={condition.metricKey} onChange={(e) => onChange({ metricKey: e.target.value })}>
              {metrics.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
          </label>
          {bases && (
            <div className={styles.fmField}>Compare
              <div className={styles.fmOps} role="radiogroup" aria-label="Compare the">
                {bases.map((b) => <button key={b.value} type="button" role="radio" aria-checked={(condition.basis || "value") === b.value} className={`${styles.fmOp} ${(condition.basis || "value") === b.value ? styles.fmOpOn : ""}`} onClick={() => onChange({ basis: b.value })}>{b.label}</button>)}
              </div>
            </div>
          )}
          <div className={styles.fmField}>Is
            <div className={styles.fmOps} role="radiogroup" aria-label="Comparison">
              {operators.map((o) => <button key={o.value} type="button" role="radio" aria-checked={condition.operator === o.value} className={`${styles.fmOp} ${condition.operator === o.value ? styles.fmOpOn : ""}`} onClick={() => onChange({ operator: o.value })}>{o.label}</button>)}
            </div>
          </div>
          <label className={styles.fmField}>Value
            <input type="number" className={styles.select} autoFocus value={condition.value} onChange={(e) => onChange({ value: e.target.value === "" ? "" : Number(e.target.value) })} onKeyDown={(e) => e.key === "Enter" && apply()} />
          </label>
          <div className={styles.fmFoot} style={{ marginTop: 12 }}>
            <button type="button" className={styles.fmLink} onClick={() => { setOpen(false); onRemove(); }}>Remove</button>
            <button type="button" className={styles.fmLink} onClick={apply}>Apply</button>
          </div>
        </div>
      )}
    </span>
  );
}
