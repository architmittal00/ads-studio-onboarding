import { useState } from "react";
import styles from "@/styles/Chat.module.css";

// Tappable answers for the questions the assistant asks. One question: a tap sends it. Several: pick one in each, then send them together.
// `onSend` is missing once the conversation moved on, so an old card stays readable but is no longer clickable.
export default function Choices({ groups, onSend }) {
  const [picked, setPicked] = useState({});
  const list = (groups || []).filter((g) => g?.options?.length);
  if (!list.length) return null;
  const single = list.length === 1 && !list[0].multi;
  const ready = list.filter((g) => picked[g.id]?.length);
  const has = (g, o) => !!picked[g.id]?.includes(o.send);
  const total = ready.reduce((n, g) => n + picked[g.id].length, 0);
  const pick = (g, o) => {
    if (!onSend) return;
    if (single) { onSend(o.send); return; }
    setPicked((p) => {
      if (!g.multi) return { ...p, [g.id]: p[g.id]?.[0] === o.send ? [] : [o.send] };
      const cur = p[g.id] || [];
      return { ...p, [g.id]: cur.includes(o.send) ? cur.filter((x) => x !== o.send) : [...cur, o.send] };
    });
  };
  return (
    <div className={styles.choices}>
      {list.map((g) => (
        <div key={g.id} className={styles.choiceGroup}>
          <div className={styles.choiceTitle}>{g.title}{g.multi ? " · pick one or more" : ""}</div>
          <div className={styles.choiceRow}>
            {g.options.map((o) => (
              <button key={o.send} type="button" className={`${styles.choice} ${has(g, o) ? styles.choiceOn : ""}`} disabled={!onSend} aria-pressed={has(g, o)} onClick={() => pick(g, o)}><span className={styles.choiceName}>{o.label}</span>{o.note && <span className={styles.choiceNote}>{o.note}</span>}</button>
            ))}
          </div>
        </div>
      ))}
      {!single && onSend && (
        <div className={styles.choiceFoot}>
          <button type="button" className={styles.choiceGo} disabled={!ready.length} onClick={() => onSend(ready.map((g) => picked[g.id].join(g.multi ? " and " : "; ")).join("; "))}>{total ? `Send ${total} selected` : "Pick an option"}</button>
          <span className={styles.choiceHint}>or type your own answer below</span>
        </div>
      )}
      {single && onSend && <div className={styles.choiceHint}>or type your own answer below</div>}
    </div>
  );
}
