import { useState } from "react";
import styles from "@/styles/Chat.module.css";

// Second batch of answer widgets (lib/chat/widgets.js builds the data): heatmap, scorecard, fatigue meters, creative grid, what-if slider.

const money = (n, cur) => { try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur || "INR", maximumFractionDigits: 0 }).format(n); } catch { return `${Math.round(n).toLocaleString("en-IN")}`; } };

export function Heatmap({ v }) {
  const [pick, setPick] = useState(null);
  const vals = v.cells.filter((c) => c.v !== null).map((c) => c.v);
  const lo = Math.min(...vals); const hi = Math.max(...vals);
  const at = new Map(v.cells.map((c) => [`${c.r}|${c.c}`, c]));
  const showNums = v.cols.length <= 8;
  const shade = (c) => {
    if (!c || c.v === null) return undefined;
    let t = hi === lo ? 0.5 : (c.v - lo) / (hi - lo);
    if (v.lowerBetter) t = 1 - t;
    const a = Math.min(Math.abs(t - 0.5) * 1.7 + 0.06, 0.9);
    return { background: `rgba(var(${t >= 0.5 ? "--green-rgb" : "--red-rgb"}), ${a.toFixed(2)})` };
  };
  const sel = pick ? at.get(pick) : null;
  return (
    <div className={styles.hmWrap}>
      <div className={styles.hmScroll}>
        <div className={styles.hmGrid} style={{ gridTemplateColumns: `auto repeat(${v.cols.length}, minmax(${showNums ? 44 : 20}px, 1fr))` }}>
          <span className={styles.hmCorner}>{v.rowTitle}</span>
          {v.cols.map((c, i) => <span key={c} className={styles.hmColHead}>{showNums || i % 3 === 0 ? c : ""}</span>)}
          {v.rows.map((r, ri) => (
            <HmRow key={r} label={r} ri={ri} v={v} at={at} shade={shade} showNums={showNums} pick={pick} setPick={setPick} />
          ))}
        </div>
      </div>
      <div className={styles.hmFoot}>
        <span className={styles.hmLegend}><i className={styles.hmBad} />worse<i className={styles.hmMid} /><i className={styles.hmGood} />better</span>
        <span className={styles.hmBest}>Best <b>{v.best.name}</b> ({v.best.text})</span>
        <span className={styles.hmWorst}>Weakest <b>{v.worst.name}</b> ({v.worst.text})</span>
      </div>
      {sel && <div className={styles.hmRead}>{v.rows[sel.r]} / {v.cols[sel.c]}: <b>{sel.text || "not enough data"}</b>{sel.n ? ` · ${sel.n.toLocaleString("en-IN")} impressions` : ""}</div>}
    </div>
  );
}

function HmRow({ label, ri, v, at, shade, showNums, pick, setPick }) {
  return (
    <>
      <span className={styles.hmRowHead}>{label}</span>
      {v.cols.map((col, ci) => {
        const key = `${ri}|${ci}`; const c = at.get(key);
        return (
          <button type="button" key={col} className={`${styles.hmCell} ${pick === key ? styles.hmPicked : ""}`} style={shade(c)} title={c?.text ? `${label} / ${col}: ${c.text}` : "not enough data"} onClick={() => setPick(pick === key ? null : key)}>
            {showNums && c?.text ? c.text : ""}
          </button>
        );
      })}
    </>
  );
}

export function Scorecard({ v }) {
  return (
    <div className={styles.scWrap}>
      <div className={`${styles.scOverall} ${styles[`grade_${v.overall.grade}`]}`}>
        <span className={styles.scGrade}>{v.overall.grade}</span>
        <span className={styles.scScore}>{v.overall.score}<em>/100</em></span>
        <span className={styles.scLabel}>Overall</span>
      </div>
      <div className={styles.scItems}>
        {v.items.map((it) => (
          <div key={it.label} className={styles.scItem}>
            <div className={styles.scHead}><b>{it.label}</b><span className={`${styles.scBadge} ${styles[`grade_${it.grade}`]}`}>{it.grade}</span></div>
            <div className={styles.scTrack}><i className={styles[`gradeBg_${it.grade}`]} style={{ width: `${it.score}%` }} /></div>
            <p className={styles.scReason}>{it.reason}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

const LEVEL = { high: "Tiring", watch: "Watch", ok: "Fresh" };
export function Fatigue({ v }) {
  return (
    <div className={styles.ftList}>
      {v.items.map((it) => (
        <div key={it.name} className={styles.ftRow}>
          <div className={styles.ftHead}>
            <span className={styles.ftName}>{it.name}</span>
            <span className={styles.ftSpend}>{it.spendText}</span>
            <span className={`${styles.ftBadge} ${styles[`ft_${it.level}`]}`}>{LEVEL[it.level]}</span>
          </div>
          <div className={styles.ftMeters}>
            {it.meters.map((m) => (
              <div key={m.key} className={styles.ftMeter}>
                <span className={styles.ftLabel}>{m.label}</span>
                <span className={styles.ftTrack}><i className={m.bad ? styles.ftBarBad : styles.ftBarOk} style={{ width: `${m.change === null ? 0 : Math.min(Math.abs(m.change), 60) / 60 * 100}%` }} /></span>
                <span className={`${styles.ftChange} ${m.bad ? styles.negText : ""}`}>{m.change === null ? "n/a" : `${m.change > 0 ? "+" : ""}${m.change}%`}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Creatives({ v }) {
  return (
    <div className={styles.crGrid}>
      {v.items.map((c) => (
        <div key={c.id} className={styles.crCard}>
          <div className={styles.crPic}>
            {c.thumb
              // eslint-disable-next-line @next/next/no-img-element -- ad thumbnails come from Meta's CDN and expire, so they are not optimised
              ? <img src={c.thumb} alt={c.name} loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = "none"; }} />
              : <span className={styles.crNone}>No picture</span>}
            {c.tag && <span className={`${styles.crTag} ${c.tag === "Strong" ? styles.crStrong : styles.crWeak}`}>{c.tag}</span>}
            {c.kind && <span className={styles.crKind}>{c.kind}</span>}
          </div>
          <div className={styles.crName} title={c.name}>{c.name}</div>
          <div className={styles.crStats}>{c.stats.map((s) => <span key={s.label}><em>{s.label}</em><b>{s.text}</b></span>)}</div>
        </div>
      ))}
    </div>
  );
}

export function WhatIf({ v }) {
  const [pct, setPct] = useState(v.pct);
  const [keep, setKeep] = useState(v.retainedPct);
  const moved = (v.from.spend * pct) / 100;
  const lost = moved * v.from.roas;
  const gained = moved * v.to.roas * (keep / 100);
  const net = gained - lost;
  const lostP = v.from.cpa ? moved / v.from.cpa : null;
  const gainP = v.to.cpa ? (moved / v.to.cpa) * (keep / 100) : null;
  const dP = lostP !== null && gainP !== null ? gainP - lostP : null;
  const sign = (n) => (n >= 0 ? "+" : "−");
  return (
    <div className={styles.wiWrap}>
      <div className={styles.wiSliders}>
        <label className={styles.wiSlider}>
          <span>Move <b>{pct}%</b> of {v.from.name}&apos;s budget <em>({money(moved, v.currency)} over {v.days} days)</em></span>
          <input type="range" min="1" max="100" value={pct} onChange={(e) => setPct(Number(e.target.value))} />
        </label>
        <label className={styles.wiSlider}>
          <span>{v.to.name} keeps <b>{keep}%</b> of its ROAS at the higher spend</span>
          <input type="range" min="40" max="100" step="5" value={keep} onChange={(e) => setKeep(Number(e.target.value))} />
        </label>
      </div>
      <div className={styles.wiResult}>
        <div className={`${styles.wiNet} ${net >= 0 ? styles.posText : styles.negText}`}>
          <span>Net revenue</span><b>{sign(net)}{money(Math.abs(net), v.currency)}</b>
        </div>
        <div className={styles.wiRows}>
          <span><em>Lost at {v.from.name}</em><b>−{money(lost, v.currency)}</b></span>
          <span><em>Gained at {v.to.name}</em><b>+{money(gained, v.currency)}</b></span>
          <span><em>{v.from.name} budget</em><b>{money(v.from.spend, v.currency)} → {money(v.from.spend - moved, v.currency)}</b></span>
          <span><em>{v.to.name} budget</em><b>{money(v.to.spend, v.currency)} → {money(v.to.spend + moved, v.currency)}</b></span>
          {dP !== null && <span><em>Purchases</em><b className={dP >= 0 ? styles.posText : styles.negText}>{sign(dP)}{Math.abs(dP) < 10 ? Math.abs(dP).toFixed(1) : Math.abs(Math.round(dP))}</b></span>}
        </div>
      </div>
      {(pct !== v.pct || keep !== v.retainedPct) && <button type="button" className={styles.wiReset} onClick={() => { setPct(v.pct); setKeep(v.retainedPct); }}>Reset</button>}
    </div>
  );
}
