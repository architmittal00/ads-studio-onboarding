import { useEffect, useState } from "react";
import styles from "@/styles/Home.module.css";

// "8s", "1m 05s": how long something has been running (or took).
export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// Counts up from the moment it appears, so it shows how long the thing it sits beside has been loading. Starts at 0s
// when mounted (a loader is mounted when its load starts) and ticks every half second.
function Elapsed({ prefix = "" }) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return (
    <span style={{ fontVariantNumeric: "tabular-nums" }}>
      {prefix}
      {formatElapsed(now - start)}
    </span>
  );
}

// Small spinning-ring loader. `inline` renders spinner + label side by side
// (for a status line like "Refreshing…"); otherwise it's a centered block
// (for the full-page "Building the report…" state). `timer` adds a live
// "how long has this been loading" counter.
export default function Loader({ label, inline = false, timer = false }) {
  const spinner = <span className={inline ? `${styles.spinner} ${styles.spinnerSm}` : styles.spinner} />;

  if (inline) {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        {spinner}
        {label}
        {timer && <Elapsed prefix="· " />}
      </span>
    );
  }

  return (
    <div className={styles.loaderBox}>
      {spinner}
      {label && <p>{label}</p>}
      {timer && (
        <p style={{ marginTop: 4, opacity: 0.8 }}>
          <Elapsed prefix="Loading for " />
        </p>
      )}
    </div>
  );
}
