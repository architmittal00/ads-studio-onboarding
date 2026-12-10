'use client';
import { X } from 'lucide-react';
import { MAX_VERSIONS } from '@/launch-ad/lib/versions';

/** "Version 1 2 3 … +" with a cross on each version (not on the last one left). The same bar in the single-ad flow and Bulk Launch. */
export default function VersionTabs({ count, active, onSelect, onAdd, onRemove, disabled, note }: {
  count: number;
  active: number;
  onSelect: (n: number) => void;
  onAdd: () => void;
  onRemove: (n: number) => void;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <div className="bulk-versions" role="tablist" aria-label="Text versions">
      {Array.from({ length: count }, (_, n) => (
        <span key={n} className={`ver-tab ${active === n ? 'on' : ''}`}>
          <button type="button" role="tab" aria-selected={active === n} className={active === n ? 'on' : ''} onClick={() => onSelect(n)}>Version {n + 1}</button>
          {count > 1 ? <button type="button" className="ver-x" aria-label={`Remove version ${n + 1}`} title={`Remove version ${n + 1}`} disabled={disabled} onClick={() => onRemove(n)}><X size={11} /></button> : null}
        </span>
      ))}
      {count < MAX_VERSIONS ? <button type="button" className="add" disabled={disabled} onClick={onAdd}>+ Add version</button> : null}
      {note ? <span className="hint bulk-ver-note">{note}</span> : null}
    </div>
  );
}

/** The "versions per ad" choice: how many the AI writes by default. */
export function VersionsSetting({ value, onChange, label = 'Versions per ad' }: { value: number; onChange: (n: number) => void; label?: string }) {
  return (
    <label className="ver-setting" title="How many text versions the AI writes for each ad (1 to 5). Meta tests the versions against each other.">
      {label}
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label}>
        {Array.from({ length: MAX_VERSIONS }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
      </select>
    </label>
  );
}
