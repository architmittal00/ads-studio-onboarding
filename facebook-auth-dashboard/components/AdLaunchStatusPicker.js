import styles from "@/styles/Home.module.css";

// "Create the duplicate paused or live?" — paused is the default and the safe
// choice (review in Ads Manager first); active starts delivery as soon as Meta
// approves the ad, so it can begin spending immediately. Used by both ad
// duplication flows (single: DuplicateEntityModal, bulk: BulkDuplicateAdsModal).
export const AD_LAUNCH_STATUSES = [
  { value: "PAUSED", label: "Paused", hint: "Review in Ads Manager before it can spend" },
  { value: "ACTIVE", label: "Active", hint: "Goes live right away and can start spending" },
];

// "As is" (single ad set duplicate only): each copy keeps the status of what it was copied from. `asIsHint` says what that means
// here (how many ads are active), since only the caller knows.
const AS_IS_OPTION = { value: "AS_IS", label: "As is", hint: "Each one keeps the status it has now" };

export default function AdLaunchStatusPicker({ value, onChange, plural = false, disabled = false, allowAsIs = false, asIsHint = null, asIsWarn = false }) {
  const options = allowAsIs ? [AS_IS_OPTION, ...AD_LAUNCH_STATUSES] : AD_LAUNCH_STATUSES;
  return (
    <div style={{ marginTop: 14 }}>
      <p className={styles.sub} style={{ marginBottom: 6 }}>
        Launch as
      </p>
      <div className={styles.tabGroup} role="radiogroup" aria-label="Launch status">
        {options.map((s) => (
          <button
            key={s.value}
            type="button"
            role="radio"
            aria-checked={value === s.value}
            disabled={disabled}
            className={value === s.value ? `${styles.tab} ${styles.tabActive}` : styles.tab}
            onClick={() => onChange(s.value)}
          >
            {s.label}
          </button>
        ))}
      </div>
      <p className={styles.muted} style={{ marginTop: 6, fontSize: 12, color: value === "ACTIVE" || (value === "AS_IS" && asIsWarn) ? "var(--amber)" : undefined }}>
        {value === "ACTIVE"
          ? `${plural ? "These ads go" : "This ad goes"} live as soon as Meta approves ${plural ? "them" : "it"} and can start spending right away. An ad in a paused ad set or campaign still won't deliver until that is turned on.`
          : value === "AS_IS"
          ? asIsHint || AS_IS_OPTION.hint + "."
          : AD_LAUNCH_STATUSES[0].hint + "."}
      </p>
    </div>
  );
}
