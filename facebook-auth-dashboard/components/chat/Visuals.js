import { memo, useRef, useState } from "react";
import { Creatives, Fatigue, Heatmap, Scorecard, WhatIf } from "./MoreVisuals";
import styles from "@/styles/Chat.module.css";

// Renders the visuals the server builds from tool data (lib/chat/visuals.js). Plain SVG/HTML, tokens only, no chart library.

// Hover (or keyboard focus, or a tap) on anything in a chart shows its exact figures in a floating card; clicking an item puts it in the question box ("About \"X\": ").
function useTip() {
  const ref = useRef(null);
  const [tip, setTip] = useState(null);
  const place = (cx, cy, lines) => { const r = ref.current?.getBoundingClientRect(); if (r) setTip({ x: cx - r.left, y: cy - r.top, vy: cy, w: r.width, lines }); };
  return {
    ref, tip,
    move: (e, lines) => place(e.clientX, e.clientY, lines),
    focus: (e, lines) => { const b = e.currentTarget.getBoundingClientRect(); place(b.left + b.width / 2, b.top, lines); },
    hide: () => setTip(null),
  };
}
function TipBox({ tip }) {
  if (!tip) return null;
  const flip = tip.x > tip.w * 0.6;
  return (
    <div className={styles.tip} style={{ left: tip.x, top: tip.y, transform: `translate(${flip ? "calc(-100% - 12px)" : "12px"}, ${tip.vy < 260 ? "16px" : "-110%"})` }} role="status">
      {tip.lines.map((l, i) => <span key={i} className={i === 0 ? styles.tipHead : styles.tipLine}>{l}</span>)}
    </div>
  );
}
const keyAsk = (fn) => (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); } };

function Kpis({ v, onAsk }) {
  const t = useTip();
  return (
    <div className={`${styles.kpiGrid} ${styles.hoverWrap}`} ref={t.ref}>
      <TipBox tip={t.tip} />
      {v.items.map((k) => {
        const better = k.good === true ? "better" : k.good === false ? "worse" : "";
        const lines = [k.label, `Now: ${k.value}`, `Before: ${k.prev}`, ...(k.delta_pct !== null && k.delta_pct !== undefined ? [`Change: ${k.delta_pct > 0 ? "+" : ""}${k.delta_pct}%${better ? ` (${better})` : ""}`] : []), ...(onAsk ? ["Click to ask about it"] : [])];
        return (
          <div key={k.label} className={`${styles.kpi} ${styles.hoverable}`} tabIndex={0} role="button" aria-label={`${k.label}: ${k.value}, before ${k.prev}`}
            onMouseMove={(e) => t.move(e, lines)} onMouseLeave={t.hide} onFocus={(e) => t.focus(e, lines)} onBlur={t.hide}
            onClick={() => onAsk?.(k.label)} onKeyDown={keyAsk(() => onAsk?.(k.label))}>
            <span className={styles.kpiLabel}>{k.label}</span>
            <span className={styles.kpiValue}>{k.value}</span>
            <span className={styles.kpiFoot}>
              {k.delta_pct !== null && k.delta_pct !== undefined && (
                <span className={`${styles.delta} ${k.good === true ? styles.deltaGood : k.good === false ? styles.deltaBad : ""}`}>{k.delta_pct > 0 ? "▲" : k.delta_pct < 0 ? "▼" : ""} {Math.abs(k.delta_pct)}%</span>
              )}
              <span className={styles.kpiPrev}>was {k.prev}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Bars({ v, onAsk }) {
  const t = useTip();
  const max = Math.max(...v.items.map((i) => Math.abs(Number(i.value) || 0)), 1e-9);
  const total = v.items.reduce((a, i) => a + Math.abs(Number(i.value) || 0), 0);
  const tipFor = (i) => [i.label, `${i.text}${v.unit ? ` ${v.unit}` : ""}`, ...(total > 0 && !v.diverging ? [`${Math.round((Math.abs(Number(i.value) || 0) / total) * 1000) / 10}% of the list`] : []), ...(onAsk ? ["Click to ask about it"] : [])];
  const bind = (i) => ({ tabIndex: 0, role: "button", "aria-label": `${i.label}: ${i.text}`, onMouseMove: (e) => t.move(e, tipFor(i)), onMouseLeave: t.hide, onFocus: (e) => t.focus(e, tipFor(i)), onBlur: t.hide, onClick: () => onAsk?.(i.label), onKeyDown: keyAsk(() => onAsk?.(i.label)) });
  if (v.diverging) {
    return (
      <div className={`${styles.divList} ${styles.hoverWrap}`} ref={t.ref}>
        <TipBox tip={t.tip} />
        {v.items.map((i) => {
          const w = (Math.abs(i.value) / max) * 100;
          const neg = i.value < 0;
          return (
            <div key={i.label} className={`${styles.divRow} ${styles.hoverable}`} {...bind(i)}>
              <span className={styles.barLabel}>{i.label}</span>
              <span className={styles.divTrack}>
                <span className={styles.divHalf}>{neg && <span className={`${styles.divBar} ${styles.divNeg}`} style={{ width: `${w}%` }} />}</span>
                <span className={styles.divHalf}>{!neg && <span className={`${styles.divBar} ${styles.divPos}`} style={{ width: `${w}%` }} />}</span>
              </span>
              <span className={`${styles.barVal} ${neg ? styles.negText : styles.posText}`}>{i.text} {v.unit}</span>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className={`${styles.barList} ${styles.hoverWrap}`} ref={t.ref}>
      <TipBox tip={t.tip} />
      {v.items.map((i) => (
        <div key={i.label} className={`${styles.barRow} ${styles.hoverable}`} {...bind(i)}>
          <span className={styles.barLabel} title={i.label}>{i.label}</span>
          <span className={styles.barTrack}><span className={styles.barFill} style={{ width: `${Math.max((Math.abs(i.value) / max) * 100, 1.5)}%` }} /></span>
          <span className={styles.barVal}>{i.text}</span>
        </div>
      ))}
    </div>
  );
}

const short = (iso) => { try { return new Date(`${iso}T00:00:00`).toLocaleDateString([], { day: "numeric", month: "short" }); } catch { return iso; } };
const label = (n, kind) => (n === null || n === undefined ? "–" : kind === "money" ? (n >= 1000 ? `${Math.round(n).toLocaleString("en-IN")}` : String(n)) : kind === "x" ? `${n}x` : String(n));

function Line({ s, markers, xs }) {
  const t = useTip();
  const [cur, setCur] = useState(null);
  const W = 640; const H = 96; const P = 6;
  const pts = s.points.filter((p) => p.y !== null);
  if (pts.length < 2) return null;
  const ys = pts.map((p) => p.y);
  const lo = Math.min(...ys); const hi = Math.max(...ys);
  const span = hi - lo || 1;
  const X = (i) => P + (i / Math.max(xs.length - 1, 1)) * (W - P * 2);
  const Y = (y) => H - P - ((y - lo) / span) * (H - P * 2);
  const idx = new Map(xs.map((x, i) => [x, i]));
  const path = s.points.map((p, i) => (p.y === null ? null : `${i === 0 || s.points[i - 1].y === null ? "M" : "L"}${X(idx.get(p.x)).toFixed(1)},${Y(p.y).toFixed(1)}`)).filter(Boolean).join(" ");
  const area = `${path} L${X(xs.length - 1).toFixed(1)},${H - P} L${X(0).toFixed(1)},${H - P} Z`;
  const last = pts[pts.length - 1];
  const nearest = (e) => { const r = e.currentTarget.getBoundingClientRect(); const x = ((e.clientX - r.left) / Math.max(r.width, 1)) * W; let best = 0; let d = Infinity; pts.forEach((p, k) => { const dx = Math.abs(X(idx.get(p.x)) - x); if (dx < d) { d = dx; best = k; } }); return best; };
  const onMove = (e) => { const k = nearest(e); setCur(k); const p = pts[k]; t.move(e, [short(p.x), `${s.name}: ${label(p.y, s.fmt)}`, ...(k > 0 && pts[k - 1].y ? [`${p.y >= pts[k - 1].y ? "+" : ""}${Math.round(((p.y - pts[k - 1].y) / Math.abs(pts[k - 1].y)) * 1000) / 10}% vs the day before`] : [])]); };
  const onLeave = () => { setCur(null); t.hide(); };
  return (
    <div className={styles.lineBox}>
      <div className={styles.lineHead}><span className={styles.lineName}>{s.name}</span><span className={styles.lineLast}>{label(last.y, s.fmt)} <em>latest</em></span><span className={styles.lineRange}>{label(lo, s.fmt)} – {label(hi, s.fmt)}</span></div>
      <div className={styles.hoverWrap} ref={t.ref} onMouseMove={onMove} onMouseLeave={onLeave}>
      <TipBox tip={t.tip} />
      {cur !== null && <><span className={styles.lineCursor} style={{ left: `${(X(idx.get(pts[cur].x)) / W) * 100}%` }} /><span className={styles.lineDot} style={{ left: `${(X(idx.get(pts[cur].x)) / W) * 100}%`, top: `${(Y(pts[cur].y) / H) * 100}%` }} /></>}
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.lineSvg} preserveAspectRatio="none" role="img" aria-label={`${s.name} over time`}>
        <path d={area} className={styles.lineArea} />
        <path d={path} className={styles.linePath} vectorEffect="non-scaling-stroke" />
        {(markers || []).map((m) => (idx.has(m.date) ? <line key={m.date} x1={X(idx.get(m.date))} x2={X(idx.get(m.date))} y1={0} y2={H} className={m.kind === "break" ? styles.lineBreak : styles.lineMark} vectorEffect="non-scaling-stroke" /> : null))}
      </svg>
      </div>
    </div>
  );
}

// Several segments on one chart (iPhone vs Android): shared scale, one colour per line, a legend with each line's latest value.
function MultiLine({ title, lines, xs }) {
  const t = useTip();
  const [on, setOn] = useState(null);
  const W = 640; const H = 120; const P = 8;
  const all = lines.flatMap((l) => l.points.map((p) => p.y).filter((y) => y !== null && y !== undefined));
  if (all.length < 2) return null;
  const lo = Math.min(...all); const hi = Math.max(...all); const span = hi - lo || 1;
  const X = (i) => P + (i / Math.max(xs.length - 1, 1)) * (W - P * 2);
  const Y = (y) => H - P - ((y - lo) / span) * (H - P * 2);
  const idx = new Map(xs.map((x, i) => [x, i]));
  const onMove = (e) => { const r = e.currentTarget.getBoundingClientRect(); const k = Math.max(0, Math.min(xs.length - 1, Math.round(((e.clientX - r.left) / Math.max(r.width, 1)) * (xs.length - 1)))); const x = xs[k]; t.move(e, [short(x), ...lines.map((l) => `${l.name}: ${label(l.points.find((p) => p.x === x)?.y ?? null, l.fmt)}`)]); };
  return (
    <div className={styles.lineBox}>
      <div className={styles.lineHead}><span className={styles.lineName}>{title}</span><span className={styles.lineRange}>{label(lo, lines[0].fmt)} – {label(hi, lines[0].fmt)}</span></div>
      <div className={styles.hoverWrap} ref={t.ref} onMouseMove={onMove} onMouseLeave={t.hide}>
      <TipBox tip={t.tip} />
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.lineSvg} style={{ height: 110 }} preserveAspectRatio="none" role="img" aria-label={title}>
        {lines.map((l, k) => {
          const d = l.points.filter((p) => p.y !== null && p.y !== undefined).map((p, i) => `${i === 0 ? "M" : "L"}${X(idx.get(p.x)).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ");
          return <path key={l.name} d={d} className={`${styles.multiPath} ${styles[`lc${k % 3}`]}`} style={{ opacity: on === null || on === k ? 1 : 0.18 }} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
      </div>
      <div className={styles.legend}>
        {lines.map((l, k) => { const pts = l.points.filter((p) => p.y !== null && p.y !== undefined); const last = pts[pts.length - 1]; const first = pts[0]; return (
          <span key={l.name} className={`${styles.legendItem} ${styles.hoverable}`} onMouseEnter={() => setOn(k)} onMouseLeave={() => setOn(null)} onFocus={() => setOn(k)} onBlur={() => setOn(null)} tabIndex={0}><i className={`${styles.swatch} ${styles[`sw${k % 3}`]}`} />{l.name}<b>{label(first?.y, l.fmt)} → {label(last?.y, l.fmt)}</b></span>
        ); })}
      </div>
    </div>
  );
}

function Trend({ v }) {
  const xs = [...new Set(v.series.flatMap((s) => s.points.map((p) => p.x)))].sort();
  const groups = new Map();
  const singles = [];
  for (const s of v.series) { if (s.group) groups.set(s.group, [...(groups.get(s.group) || []), s]); else singles.push(s); }
  return (
    <div>
      <div className={styles.lines}>
        {[...groups.entries()].map(([g, lines]) => <MultiLine key={g} title={g} lines={lines} xs={xs} />)}
        {singles.map((s) => <Line key={s.name} s={s} markers={v.markers} xs={xs} />)}
      </div>
      <div className={styles.axis}><span>{short(xs[0])}</span>{(v.markers || []).map((m) => <span key={m.date + m.label} className={m.kind === "break" ? styles.breakTag : styles.markTag}>┆ {short(m.date)} {m.label}</span>)}<span>{short(xs[xs.length - 1])}</span></div>
    </div>
  );
}

function Funnel({ v, onAsk }) {
  const t = useTip();
  const vals = v.stages.map((s) => Math.max(s.value, 1));
  const top = Math.log10(vals[0]); const bottom = Math.log10(Math.min(...vals));
  const width = (x) => 100 - (top === bottom ? 0 : ((top - Math.log10(Math.max(x, 1))) / (top - bottom)) * 72);
  return (
    <div className={`${styles.funnel} ${styles.hoverWrap}`} ref={t.ref}>
      <TipBox tip={t.tip} />
      {v.stages.map((s, i) => {
        const prev = i > 0 ? v.stages[i - 1] : null;
        const lines = [s.label, `${s.text}${s.rate ? ` · ${s.rate}` : ""}`, ...(prev && prev.value > 0 ? [`${Math.round((1 - s.value / prev.value) * 1000) / 10}% lost since ${prev.label}`] : []), ...(s.benchmark ? [`Target ${s.benchmark}`] : []), ...(s.status === "problem" ? ["Below target: the weak step"] : []), ...(onAsk ? ["Click to ask about it"] : [])];
        return (
          <div key={s.label} className={`${styles.fRow} ${styles.hoverable}`} tabIndex={0} role="button" aria-label={`${s.label}: ${s.text}`}
            onMouseMove={(e) => t.move(e, lines)} onMouseLeave={t.hide} onFocus={(e) => t.focus(e, lines)} onBlur={t.hide} onClick={() => onAsk?.(s.label)} onKeyDown={keyAsk(() => onAsk?.(s.label))}>
            <span className={styles.fLabel}>{s.label}</span>
            <span className={styles.fTrack}><span className={`${styles.fBar} ${s.status === "problem" ? styles.fBad : s.status === "acceptable" ? styles.fWarn : ""}`} style={{ width: `${width(s.value)}%` }}><b>{s.text}</b></span></span>
            <span className={styles.fRate}>
              {s.rate && <span className={`${styles.chipStat} ${s.status === "problem" ? styles.chipBad : s.status === "acceptable" ? styles.chipWarn : s.status === "healthy" ? styles.chipGood : ""}`}>{s.rate}</span>}
              {s.benchmark && <em>target {s.benchmark}</em>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// A cell is always text: an object slipping in from a tool would crash the whole page (React error 31).
const cell = (x) => (x === null || x === undefined ? "" : typeof x === "object" ? (x.text ?? JSON.stringify(x)) : String(x));

function Table({ v }) {
  return (
    <div className={styles.tblWrap}>
      <table className={styles.tbl}>
        <thead><tr>{v.columns.map((c) => <th key={c.key} style={{ textAlign: c.align || "left" }}>{c.label}</th>)}</tr></thead>
        <tbody>{v.rows.map((r, i) => <tr key={i}>{v.columns.map((c) => <td key={c.key} style={{ textAlign: c.align || "left" }}>{cell(r[c.key])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

// ── widgets: the glance layer ──────────────────────────────────────────────────────────────────────────────────────────────────────
function Delta({ delta, text, good, lowerIsGood }) {
  if ((delta === null || delta === undefined) && !text) return null;
  const up = delta > 0; const flat = delta === 0 || Math.abs(delta) < 0.05;
  const tone = good === null || good === undefined ? "" : good ? styles.deltaGood : styles.deltaBad;
  return <span className={`${styles.delta} ${tone}`}>{text || `${flat ? "" : up ? "▲" : "▼"} ${Math.abs(delta)}%`}</span>;
}

const CONF = { high: ["High", "Every check ran and the data is solid."], medium: ["Medium", "One check could not run: see below."], low: ["Low", "Several checks could not run or there was little data."] };

export function VerdictCard({ v }) {
  const c = CONF[v.confidence?.level] || CONF.high;
  return (
    <div className={styles.verdict}>
      <div className={styles.verdictMain}>
        <p className={styles.verdictHead}>{v.headline}</p>
        <div className={styles.chipsRow}>
          {(v.chips || []).map((ch, i) => <span key={i} className={`${styles.chipFact} ${ch.icon === "gap" ? styles.chipGap : ""}`}>{ch.text}</span>)}
          <span className={`${styles.conf} ${styles[`conf_${v.confidence?.level || "high"}`]}`} title={`${c[1]}${v.confidence?.notes?.length ? ` ${v.confidence.notes.join(" · ")}` : ""}`}>Confidence: {c[0]}</span>
        </div>
      </div>
      {v.stat && (
        <div className={styles.verdictStat}>
          <span className={styles.statLabel}>{v.stat.label}</span>
          <span className={styles.statValue}>{v.stat.value}</span>
          <span className={styles.statFoot}><Delta delta={v.stat.delta} text={v.stat.deltaText} good={v.stat.good} />{v.stat.sub && <span className={styles.kpiPrev}>{v.stat.sub}</span>}</span>
          {v.small?.length > 0 && <div className={styles.statSmall}>{v.small.map((s) => <span key={s.label}><em>{s.label}</em> <b>{s.value}</b> <Delta delta={s.delta} good={s.good} /></span>)}</div>}
        </div>
      )}
    </div>
  );
}

function Waterfall({ v }) {
  const t = useTip();
  const W = 640; const H = 170; const PL = 8; const PB = 42; const PT = 14;
  const bars = [{ label: v.start.label, from: 0, to: v.start.value, kind: "total" }];
  let run = v.start.value;
  for (const s of v.steps) { bars.push({ label: s.label, from: run, to: run + s.delta, kind: s.delta >= 0 ? "up" : "down", delta: s.delta }); run += s.delta; }
  bars.push({ label: v.end.label, from: 0, to: v.end.value, kind: "total" });
  const hi = Math.max(...bars.flatMap((b) => [b.from, b.to])) * 1.08; const lo = Math.min(0, ...bars.flatMap((b) => [b.from, b.to]));
  const Y = (x) => PT + (1 - (x - lo) / ((hi - lo) || 1)) * (H - PT - PB);
  const bw = (W - PL * 2) / bars.length;
  return (
    <div className={styles.hoverWrap} ref={t.ref}><TipBox tip={t.tip} /><div className={styles.svgScroll}><svg viewBox={`0 0 ${W} ${H}`} className={styles.wfSvg} role="img" aria-label={v.title}>
      {bars.map((b, i) => {
        const x = PL + i * bw + bw * 0.18; const w = bw * 0.64; const y1 = Y(Math.max(b.from, b.to)); const y2 = Y(Math.min(b.from, b.to));
        return (
          <g key={b.label + i} className={styles.hoverable} tabIndex={0} onMouseMove={(e) => t.move(e, [b.label, b.kind === "total" ? `${b.to}${v.unit}` : `${b.delta > 0 ? "+" : ""}${b.delta}${v.unit}`, ...(b.kind === "total" ? [] : [b.delta >= 0 ? "Pushed the total up" : "Pulled the total down"])])} onMouseLeave={t.hide} onFocus={(e) => t.focus(e, [b.label, b.kind === "total" ? `${b.to}${v.unit}` : `${b.delta}${v.unit}`])} onBlur={t.hide}>
            <rect x={x} y={y1} width={w} height={Math.max(y2 - y1, 2)} rx="4" className={b.kind === "total" ? styles.wfTotal : b.kind === "up" ? styles.wfUp : styles.wfDown} />
            <text x={x + w / 2} y={y1 - 4} textAnchor="middle" className={styles.wfVal}>{b.kind === "total" ? `${b.to}${v.unit}` : `${b.delta > 0 ? "+" : ""}${b.delta}`}</text>
            <foreignObject x={PL + i * bw} y={H - PB + 6} width={bw} height={PB - 6}><div className={styles.wfLabel}>{b.label}</div></foreignObject>
          </g>
        );
      })}
    </svg></div></div>
  );
}

const QUAD = { scale: ["Scale", "scale"], protect: ["Protect", "protect"], fix: ["Fix", "fix"], cut: ["Test or cut", "cut"] };
const QUAD_HINT = { scale: "Above the account's ROAS on little spend: room to raise the budget", protect: "Above the account's ROAS on big spend: keep it as it is", fix: "Big spend, below the account's ROAS: the money at stake", cut: "Small spend, below the account's ROAS: test or switch off" };
function Quadrant({ v, onAsk }) {
  const t = useTip();
  const [only, setOnly] = useState(null); // a zone picked in the legend: the other dots fade
  const [hot, setHot] = useState(null); // the dot under the pointer
  const W = 640; const H = 260; const P = 30;
  const maxX = Math.max(...v.points.map((p) => p.x)) * 1.05; const maxY = Math.max(...v.points.map((p) => p.y), v.avgRoas * 1.2) * 1.08;
  const X = (x) => P + (x / maxX) * (W - P * 1.5); const Y = (y) => H - P - (y / maxY) * (H - P * 1.6);
  const top = [...v.points].sort((a, b) => b.x - a.x).slice(0, 2);
  const tipFor = (p) => [p.name, `Spend ${p.xText} · ROAS ${p.yText}`, `${QUAD[p.quad]?.[0] || ""}: ${QUAD_HINT[p.quad] || ""}`, ...(v.avgRoas ? [`${p.y >= v.avgRoas ? "+" : ""}${Math.round(((p.y - v.avgRoas) / v.avgRoas) * 1000) / 10}% vs the account's ${v.avgRoas}x`] : []), ...(onAsk ? ["Click to ask about it"] : [])];
  const shown = (p) => only === null || p.quad === only;
  const named = (p) => hot === p.name || (only !== null ? p.quad === only && top.includes(p) : top.includes(p));
  return (
    <div>
      <div className={styles.hoverWrap} ref={t.ref}>
        <TipBox tip={t.tip} />
        <div className={styles.svgScroll}>
        <svg viewBox={`0 0 ${W} ${H}`} className={styles.quadSvg} role="img" aria-label={v.title}>
          <line x1={P} x2={W - 8} y1={Y(v.avgRoas)} y2={Y(v.avgRoas)} className={styles.quadLine} />
          <line x1={X(v.midX)} x2={X(v.midX)} y1={8} y2={H - P} className={styles.quadLine} />
          <text x={P + 4} y={Y(v.avgRoas) + 12} className={styles.quadTxt}>account average ROAS {v.avgRoas}x</text>
          <text x={P + 4} y={20} className={styles.quadZone}>Scale</text><text x={W - 10} y={20} textAnchor="end" className={styles.quadZone}>Protect</text>
          <text x={P + 4} y={H - P - 6} className={styles.quadZone}>Test or cut</text><text x={W - 10} y={H - P - 6} textAnchor="end" className={styles.quadZone}>Fix</text>
          {v.points.map((p) => (
            <circle key={p.name} cx={X(p.x)} cy={Y(p.y)} r={hot === p.name ? 9 : 6} tabIndex={0} role="button" aria-label={`${p.name}: spend ${p.xText}, ROAS ${p.yText}`}
              className={`${styles.dot} ${styles[`dot_${p.quad}`]} ${styles.dotLive}`} style={{ opacity: shown(p) ? (hot && hot !== p.name ? 0.55 : 0.95) : 0.12 }}
              onMouseMove={(e) => { setHot(p.name); t.move(e, tipFor(p)); }} onMouseLeave={() => { setHot(null); t.hide(); }}
              onFocus={(e) => { setHot(p.name); t.focus(e, tipFor(p)); }} onBlur={() => { setHot(null); t.hide(); }}
              onClick={() => onAsk?.(p.name)} onKeyDown={keyAsk(() => onAsk?.(p.name))} />
          ))}
          {v.points.filter(named).map((p) => <text key={`t${p.name}`} x={X(p.x) + 11} y={Y(p.y) + 4} className={`${styles.quadTxt} ${styles.quadName}`} style={{ opacity: shown(p) ? 1 : 0.15 }}>{p.name.length > 22 ? `${p.name.slice(0, 21)}…` : p.name}</text>)}
          <text x={W / 2} y={H - 4} textAnchor="middle" className={styles.quadAxis}>spend →</text>
          <text x={10} y={H / 2} className={styles.quadAxis} transform={`rotate(-90 10 ${H / 2})`} textAnchor="middle">ROAS →</text>
        </svg>
        </div>
      </div>
      <div className={styles.legend}>{Object.entries(QUAD).map(([k, [name]]) => (
        <button key={k} type="button" className={`${styles.legendItem} ${styles.legendBtn} ${only === k ? styles.legendOn : ""}`} aria-pressed={only === k} title={QUAD_HINT[k]} onClick={() => setOnly(only === k ? null : k)}>
          <i className={`${styles.swatch} ${styles[`dotbg_${k}`]}`} />{name} ({v.points.filter((p) => p.quad === k).length})
        </button>
      ))}{only !== null && <button type="button" className={`${styles.legendItem} ${styles.legendBtn}`} onClick={() => setOnly(null)}>Show all</button>}</div>
    </div>
  );
}

function Movers({ v }) {
  const cell = (c, key) => {
    if (!c) return <td key={key} />;
    const d = c.delta; const better = d === null || d === undefined ? null : c.good === "lower" ? d < 0 : d > 0;
    const w = d === null || d === undefined ? 0 : Math.min(Math.abs(d), 100);
    return (
      <td key={key} className={styles.mvCell}>
        <span className={styles.mvNow}>{c.nowText}</span>
        <span className={styles.mvBefore}>was {c.beforeText}</span>
        {d !== null && d !== undefined && <span className={styles.mvBarWrap}><span className={`${styles.mvBar} ${better === null || Math.abs(d) < 1 ? "" : better ? styles.mvGood : styles.mvBad}`} style={{ width: `${Math.max(w, 3)}%` }} /><b className={better === null || Math.abs(d) < 1 ? "" : better ? styles.posText : styles.negText}>{d > 0 ? "+" : ""}{d}%</b></span>}
      </td>
    );
  };
  return (
    <div className={styles.tblWrap}>
      <table className={styles.tbl}>
        <thead><tr><th>Name</th>{v.columns.map((c) => <th key={c.key} style={{ textAlign: "left" }}>{c.label}</th>)}</tr></thead>
        <tbody>{v.rows.map((r, i) => <tr key={i}><td className={styles.mvName} title={r.name}>{r.name}</td>{v.columns.map((c) => cell(r.values[c.key], c.key))}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Cards({ v }) {
  return (
    <div className={styles.cardsGrid}>
      {v.items.map((it) => (
        <div key={it.title} className={styles.segCard}>
          <div className={styles.segTitle}>{it.title}</div>
          {it.sub && <div className={styles.segSub}>{it.sub}</div>}
          {it.metrics.map((m) => {
            const d = m.delta; const better = d === null || d === undefined ? null : m.good === "lower" ? d < 0 : d > 0;
            return (
              <div key={m.label} className={styles.segRow}>
                <span className={styles.segLabel}>{m.label}</span>
                <span className={styles.segVal}>{m.value}</span>
                <span className={`${styles.delta} ${better === null || Math.abs(d) < 0.5 ? "" : better ? styles.deltaGood : styles.deltaBad}`}>{d === null || d === undefined ? "–" : `${d > 0 ? "▲" : d < 0 ? "▼" : ""} ${Math.abs(d)}%`}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const SEV = { high: "High", medium: "Medium", low: "Low" };

function Screenshots({ v }) {
  const order = ["mobile", "desktop"];
  const shots = [...v.shots].sort((a, b) => order.indexOf(a.device) - order.indexOf(b.device));
  return (
    <div className={styles.shotsWrap}>
      <div className={styles.shots}>
        {shots.map((s) => (
          <a key={s.imageId} href={`/api/chat/image?id=${s.imageId}`} target="_blank" rel="noreferrer" className={`${styles.shot} ${s.device === "mobile" ? styles.shotMobile : styles.shotDesktop}`}>
            <span className={styles.shotTag}>{s.device === "mobile" ? "Phone" : "Desktop"}{s.truncated ? " · first screens" : ""}</span>
            {/* eslint-disable-next-line @next/next/no-img-element -- private screenshot served by our own API */}
            <img src={`/api/chat/image?id=${s.imageId}`} alt={`${s.device} screenshot of the page`} loading="lazy" />
          </a>
        ))}
      </div>
      {v.findings?.length > 0 && (
        <ol className={styles.findings}>
          {v.findings.map((f, i) => (
            <li key={i} className={styles[`find_${f.severity}`]}>
              <span className={styles.findHead}><b>{f.area}</b><em>{SEV[f.severity]} · {f.device === "both" ? "phone + desktop" : f.device}</em></span>
              <span>{f.what}</span>
              {f.fix && <span className={styles.findFix}>Test: {f.fix}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const PERIODS = [7, 14, 30, 60];

function Visual({ v: given, onAsk, onPin, pinned, accountId }) {
  const [over, setOver] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const v = over || given;
  async function switchTo(days) {
    if (busy || !accountId || !given.refresh) return;
    setBusy(true); setProblem("");
    try {
      const r = await fetch("/api/chat/widget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId, refresh: given.refresh, days }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.visual) throw new Error(j.error || "Could not refresh");
      setOver({ ...j.visual, id: given.id });
    } catch (e) { setProblem(String(e.message || "Could not refresh this chart")); }
    setBusy(false);
  }
  const body = v.type === "kpis" ? <Kpis v={v} onAsk={onAsk} /> : v.type === "bars" ? <Bars v={v} onAsk={onAsk} /> : v.type === "trend" ? <Trend v={v} /> : v.type === "funnel" ? <Funnel v={v} onAsk={onAsk} /> : v.type === "table" ? <Table v={v} /> : v.type === "screenshots" ? <Screenshots v={v} /> : v.type === "waterfall" ? <Waterfall v={v} /> : v.type === "quadrant" ? <Quadrant v={v} onAsk={onAsk} /> : v.type === "movers" ? <Movers v={v} /> : v.type === "cards" ? <Cards v={v} /> : v.type === "heatmap" ? <Heatmap v={v} /> : v.type === "scorecard" ? <Scorecard v={v} /> : v.type === "fatigue" ? <Fatigue v={v} /> : v.type === "creatives" ? <Creatives v={v} /> : v.type === "whatif" ? <WhatIf v={v} /> : null;
  if (!body) return null;
  const canPin = onPin && v.type !== "screenshots";
  const canSwitch = accountId && given.refresh;
  return (
    <figure className={`${styles.visual} ${busy ? styles.visualBusy : ""}`}>
      <figcaption className={styles.visualTitle}>
        <span className={styles.visualTitleText}>{v.title}</span>
        {v.type === "kpis" && v.labels ? <span className={styles.visualSub}> · now = {v.labels[0]}</span> : null}
        <span className={styles.visualActions}>
          {onAsk && <button type="button" className={styles.askBtn} onClick={() => onAsk(v.title)}>Ask about this</button>}
          {canPin && <button type="button" className={`${styles.askBtn} ${styles.pinBtn} ${pinned ? styles.pinOn : ""}`} aria-pressed={!!pinned} onClick={() => onPin(v)}>{pinned ? "Pinned" : "Pin"}</button>}
        </span>
      </figcaption>
      {canSwitch && (
        <div className={styles.periodRow} role="group" aria-label="Period">
          {PERIODS.map((d) => <button key={d} type="button" disabled={busy} className={`${styles.periodChip} ${(over ? over.refresh?.days : given.refresh.days) === d ? styles.periodOn : ""}`} onClick={() => switchTo(d)}>{d}d</button>)}
          {busy && <span className={styles.periodBusy}>Updating…</span>}
          {problem && <span className={styles.periodErr}>{problem}</span>}
        </div>
      )}
      {body}
      {v.note && <p className={styles.visualNote}>{v.note}</p>}
    </figure>
  );
}

export default memo(Visual);
