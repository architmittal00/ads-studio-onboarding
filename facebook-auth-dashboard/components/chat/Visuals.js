import { memo, useState } from "react";
import { Creatives, Fatigue, Heatmap, Scorecard, WhatIf } from "./MoreVisuals";
import styles from "@/styles/Chat.module.css";

// Renders the visuals the server builds from tool data (lib/chat/visuals.js). Plain SVG/HTML, tokens only, no chart library.

function Kpis({ v }) {
  return (
    <div className={styles.kpiGrid}>
      {v.items.map((k) => (
        <div key={k.label} className={styles.kpi}>
          <span className={styles.kpiLabel}>{k.label}</span>
          <span className={styles.kpiValue}>{k.value}</span>
          <span className={styles.kpiFoot}>
            {k.delta_pct !== null && k.delta_pct !== undefined && (
              <span className={`${styles.delta} ${k.good === true ? styles.deltaGood : k.good === false ? styles.deltaBad : ""}`}>{k.delta_pct > 0 ? "▲" : k.delta_pct < 0 ? "▼" : ""} {Math.abs(k.delta_pct)}%</span>
            )}
            <span className={styles.kpiPrev}>was {k.prev}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function Bars({ v }) {
  const max = Math.max(...v.items.map((i) => Math.abs(Number(i.value) || 0)), 1e-9);
  if (v.diverging) {
    return (
      <div className={styles.divList}>
        {v.items.map((i) => {
          const w = (Math.abs(i.value) / max) * 100;
          const neg = i.value < 0;
          return (
            <div key={i.label} className={styles.divRow}>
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
    <div className={styles.barList}>
      {v.items.map((i) => (
        <div key={i.label} className={styles.barRow}>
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
  return (
    <div className={styles.lineBox}>
      <div className={styles.lineHead}><span className={styles.lineName}>{s.name}</span><span className={styles.lineLast}>{label(last.y, s.fmt)} <em>latest</em></span><span className={styles.lineRange}>{label(lo, s.fmt)} – {label(hi, s.fmt)}</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.lineSvg} preserveAspectRatio="none" role="img" aria-label={`${s.name} over time`}>
        <path d={area} className={styles.lineArea} />
        <path d={path} className={styles.linePath} vectorEffect="non-scaling-stroke" />
        {(markers || []).map((m) => (idx.has(m.date) ? <line key={m.date} x1={X(idx.get(m.date))} x2={X(idx.get(m.date))} y1={0} y2={H} className={m.kind === "break" ? styles.lineBreak : styles.lineMark} vectorEffect="non-scaling-stroke" /> : null))}
      </svg>
    </div>
  );
}

// Several segments on one chart (iPhone vs Android): shared scale, one colour per line, a legend with each line's latest value.
function MultiLine({ title, lines, xs }) {
  const W = 640; const H = 120; const P = 8;
  const all = lines.flatMap((l) => l.points.map((p) => p.y).filter((y) => y !== null && y !== undefined));
  if (all.length < 2) return null;
  const lo = Math.min(...all); const hi = Math.max(...all); const span = hi - lo || 1;
  const X = (i) => P + (i / Math.max(xs.length - 1, 1)) * (W - P * 2);
  const Y = (y) => H - P - ((y - lo) / span) * (H - P * 2);
  const idx = new Map(xs.map((x, i) => [x, i]));
  return (
    <div className={styles.lineBox}>
      <div className={styles.lineHead}><span className={styles.lineName}>{title}</span><span className={styles.lineRange}>{label(lo, lines[0].fmt)} – {label(hi, lines[0].fmt)}</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.lineSvg} style={{ height: 110 }} preserveAspectRatio="none" role="img" aria-label={title}>
        {lines.map((l, k) => {
          const d = l.points.filter((p) => p.y !== null && p.y !== undefined).map((p, i) => `${i === 0 ? "M" : "L"}${X(idx.get(p.x)).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ");
          return <path key={l.name} d={d} className={`${styles.multiPath} ${styles[`lc${k % 3}`]}`} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
      <div className={styles.legend}>
        {lines.map((l, k) => { const pts = l.points.filter((p) => p.y !== null && p.y !== undefined); const last = pts[pts.length - 1]; const first = pts[0]; return (
          <span key={l.name} className={styles.legendItem}><i className={`${styles.swatch} ${styles[`sw${k % 3}`]}`} />{l.name}<b>{label(first?.y, l.fmt)} → {label(last?.y, l.fmt)}</b></span>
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

function Funnel({ v }) {
  const vals = v.stages.map((s) => Math.max(s.value, 1));
  const top = Math.log10(vals[0]); const bottom = Math.log10(Math.min(...vals));
  const width = (x) => 100 - (top === bottom ? 0 : ((top - Math.log10(Math.max(x, 1))) / (top - bottom)) * 72);
  return (
    <div className={styles.funnel}>
      {v.stages.map((s) => (
        <div key={s.label} className={styles.fRow}>
          <span className={styles.fLabel}>{s.label}</span>
          <span className={styles.fTrack}><span className={`${styles.fBar} ${s.status === "problem" ? styles.fBad : s.status === "acceptable" ? styles.fWarn : ""}`} style={{ width: `${width(s.value)}%` }}><b>{s.text}</b></span></span>
          <span className={styles.fRate}>
            {s.rate && <span className={`${styles.chipStat} ${s.status === "problem" ? styles.chipBad : s.status === "acceptable" ? styles.chipWarn : s.status === "healthy" ? styles.chipGood : ""}`}>{s.rate}</span>}
            {s.benchmark && <em>target {s.benchmark}</em>}
          </span>
        </div>
      ))}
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
  const W = 640; const H = 170; const PL = 8; const PB = 42; const PT = 14;
  const bars = [{ label: v.start.label, from: 0, to: v.start.value, kind: "total" }];
  let run = v.start.value;
  for (const s of v.steps) { bars.push({ label: s.label, from: run, to: run + s.delta, kind: s.delta >= 0 ? "up" : "down", delta: s.delta }); run += s.delta; }
  bars.push({ label: v.end.label, from: 0, to: v.end.value, kind: "total" });
  const hi = Math.max(...bars.flatMap((b) => [b.from, b.to])) * 1.08; const lo = Math.min(0, ...bars.flatMap((b) => [b.from, b.to]));
  const Y = (x) => PT + (1 - (x - lo) / ((hi - lo) || 1)) * (H - PT - PB);
  const bw = (W - PL * 2) / bars.length;
  return (
    <div className={styles.svgScroll}><svg viewBox={`0 0 ${W} ${H}`} className={styles.wfSvg} role="img" aria-label={v.title}>
      {bars.map((b, i) => {
        const x = PL + i * bw + bw * 0.18; const w = bw * 0.64; const y1 = Y(Math.max(b.from, b.to)); const y2 = Y(Math.min(b.from, b.to));
        return (
          <g key={b.label + i}>
            <rect x={x} y={y1} width={w} height={Math.max(y2 - y1, 2)} rx="4" className={b.kind === "total" ? styles.wfTotal : b.kind === "up" ? styles.wfUp : styles.wfDown} />
            <text x={x + w / 2} y={y1 - 4} textAnchor="middle" className={styles.wfVal}>{b.kind === "total" ? `${b.to}${v.unit}` : `${b.delta > 0 ? "+" : ""}${b.delta}`}</text>
            <foreignObject x={PL + i * bw} y={H - PB + 6} width={bw} height={PB - 6}><div className={styles.wfLabel}>{b.label}</div></foreignObject>
          </g>
        );
      })}
    </svg></div>
  );
}

const QUAD = { scale: ["Scale", "scale"], protect: ["Protect", "protect"], fix: ["Fix", "fix"], cut: ["Test or cut", "cut"] };
function Quadrant({ v }) {
  const W = 640; const H = 260; const P = 30;
  const maxX = Math.max(...v.points.map((p) => p.x)) * 1.05; const maxY = Math.max(...v.points.map((p) => p.y), v.avgRoas * 1.2) * 1.08;
  const X = (x) => P + (x / maxX) * (W - P * 1.5); const Y = (y) => H - P - (y / maxY) * (H - P * 1.6);
  const top = [...v.points].sort((a, b) => b.x - a.x).slice(0, 4);
  return (
    <div>
      <div className={styles.svgScroll}><svg viewBox={`0 0 ${W} ${H}`} className={styles.quadSvg} role="img" aria-label={v.title}>
        <line x1={P} x2={W - 8} y1={Y(v.avgRoas)} y2={Y(v.avgRoas)} className={styles.quadLine} />
        <line x1={X(v.midX)} x2={X(v.midX)} y1={8} y2={H - P} className={styles.quadLine} />
        <text x={P + 4} y={Y(v.avgRoas) + 12} className={styles.quadTxt}>account average ROAS {v.avgRoas}x</text>
        <text x={P + 4} y={20} className={styles.quadZone}>Scale</text><text x={W - 10} y={20} textAnchor="end" className={styles.quadZone}>Protect</text>
        <text x={P + 4} y={H - P - 6} className={styles.quadZone}>Test or cut</text><text x={W - 10} y={H - P - 6} textAnchor="end" className={styles.quadZone}>Fix</text>
        {v.points.map((p) => <circle key={p.name} cx={X(p.x)} cy={Y(p.y)} r="6" className={`${styles.dot} ${styles[`dot_${p.quad}`]}`}><title>{`${p.name}: spend ${p.xText}, ROAS ${p.yText}`}</title></circle>)}
        {top.map((p) => <text key={`t${p.name}`} x={X(p.x) + 9} y={Y(p.y) + 4} className={styles.quadTxt}>{p.name.length > 22 ? `${p.name.slice(0, 21)}…` : p.name}</text>)}
        <text x={W / 2} y={H - 4} textAnchor="middle" className={styles.quadAxis}>spend →</text>
        <text x={10} y={H / 2} className={styles.quadAxis} transform={`rotate(-90 10 ${H / 2})`} textAnchor="middle">ROAS →</text>
      </svg></div>
      <div className={styles.legend}>{Object.entries(QUAD).map(([k, [name]]) => <span key={k} className={styles.legendItem}><i className={`${styles.swatch} ${styles[`dotbg_${k}`]}`} />{name} ({v.points.filter((p) => p.quad === k).length})</span>)}</div>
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
  const body = v.type === "kpis" ? <Kpis v={v} /> : v.type === "bars" ? <Bars v={v} /> : v.type === "trend" ? <Trend v={v} /> : v.type === "funnel" ? <Funnel v={v} /> : v.type === "table" ? <Table v={v} /> : v.type === "screenshots" ? <Screenshots v={v} /> : v.type === "waterfall" ? <Waterfall v={v} /> : v.type === "quadrant" ? <Quadrant v={v} /> : v.type === "movers" ? <Movers v={v} /> : v.type === "cards" ? <Cards v={v} /> : v.type === "heatmap" ? <Heatmap v={v} /> : v.type === "scorecard" ? <Scorecard v={v} /> : v.type === "fatigue" ? <Fatigue v={v} /> : v.type === "creatives" ? <Creatives v={v} /> : v.type === "whatif" ? <WhatIf v={v} /> : null;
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
