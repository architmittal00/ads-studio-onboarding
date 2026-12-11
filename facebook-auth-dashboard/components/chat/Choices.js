import { useState } from "react";
import CreativeLightbox from "../CreativeLightbox";
import styles from "@/styles/Chat.module.css";

// Tappable answers for the questions the assistant asks.
// Short answers (Sales / Traffic, ABO / CBO) are pills. Rows that carry a preview or figures (ranked ads, ad sets, campaigns) are a list with a tick box, a thumbnail and aligned numbers.
// One single-pick question: a tap sends it. Otherwise pick, then send the picks together. `onSend` is missing once the conversation moved on, so an old card stays readable but is not clickable.
const Check = ({ multi, on }) => (
  <span className={`${styles.cbox} ${multi ? styles.cboxSq : ""} ${on ? styles.cboxOn : ""}`} aria-hidden="true">
    {on && (multi ? <svg viewBox="0 0 12 12" width="10" height="10"><path d="M2.2 6.3l2.4 2.4 5-5.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg> : <i />)}
  </span>
);

export default function Choices({ groups, onSend }) {
  const [picked, setPicked] = useState({});
  const [look, setLook] = useState(null);
  const list = (groups || []).filter((g) => g?.options?.length);
  if (!list.length) return null;
  const single = list.length === 1 && !list[0].multi;
  const has = (g, o) => !!picked[g.id]?.includes(o.send);
  const total = list.reduce((n, g) => n + (picked[g.id]?.length || 0), 0);
  const pick = (g, o) => {
    if (!onSend) return;
    if (single) { onSend(o.send); return; }
    setPicked((p) => {
      const cur = p[g.id] || [];
      if (!g.multi) return { ...p, [g.id]: cur[0] === o.send ? [] : [o.send] };
      return { ...p, [g.id]: cur.includes(o.send) ? cur.filter((x) => x !== o.send) : [...cur, o.send] };
    });
  };
  const send = () => onSend(list.filter((g) => picked[g.id]?.length).map((g) => picked[g.id].join(g.multi ? " and " : "; ")).join("; "));
  return (
    <div className={styles.choices}>
      {list.map((g) => {
        const rich = g.options.some((o) => o.thumb || o.stats);
        const n = picked[g.id]?.length || 0;
        return (
          <div key={g.id} className={styles.choiceGroup}>
            <div className={styles.choiceTitle}>
              <span>{g.title}</span>
              {g.multi && <span className={styles.choiceMulti}>{n ? `${n} selected` : "pick one or more"}</span>}
            </div>
            {rich ? (
              <div className={styles.choiceList} role={g.multi ? "group" : "radiogroup"}>
                {g.options.map((o) => (
                  <div key={o.send} className={`${styles.crow} ${has(g, o) ? styles.crowOn : ""}`}>
                    <button type="button" className={styles.crowMain} disabled={!onSend} aria-pressed={has(g, o)} onClick={() => pick(g, o)}>
                      <Check multi={g.multi} on={has(g, o)} />
                      <span className={styles.crowText}>
                        <span className={styles.crowName}>{o.label}</span>
                        {o.parent && <span className={styles.crowParent}>{o.parent}</span>}
                      </span>
                      {o.stats && <span className={styles.crowStats}>{o.stats.map((x) => <span key={x.k} className={styles.stat}><b>{x.v}</b><em>{x.k}</em></span>)}</span>}
                    </button>
                    {o.thumb && (
                      <button type="button" className={styles.crowThumb} title="Preview this ad" aria-label={`Preview ${o.label}`} onClick={() => setLook({ id: o.adId, name: o.label, thumbnailUrl: o.thumb, level: "ad" })}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={o.thumb} alt="" loading="lazy" />
                        <span className={styles.crowZoom}>Preview</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className={styles.choiceRow}>
                {g.options.map((o) => (
                  <button key={o.send} type="button" className={`${styles.pill} ${has(g, o) ? styles.pillOn : ""}`} disabled={!onSend} aria-pressed={has(g, o)} onClick={() => pick(g, o)}>{o.label}</button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {onSend && (single
        ? <div className={styles.choiceHint}>or type your own answer below</div>
        : (
          <div className={styles.choiceFoot}>
            <button type="button" className={styles.choiceGo} disabled={!total} onClick={send}>{total ? `Continue with ${total} selected` : "Select an option"}</button>
            <span className={styles.choiceHint}>or type your own answer below</span>
          </div>
        ))}
      <CreativeLightbox item={look} onClose={() => setLook(null)} />
    </div>
  );
}
