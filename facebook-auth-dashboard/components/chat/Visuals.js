import { memo } from "react";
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
        {(markers || []).map((m) => (idx.has(m.date) ? <line key={m.date} x1={X(idx.get(m.date))} x2={X(idx.get(m.date))} y1={0} y2={H} className={styles.lineMark} vectorEffect="non-scaling-stroke" /> : null))}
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
      <div className={styles.axis}><span>{short(xs[0])}</span>{(v.markers || []).map((m) => <span key={m.date} className={styles.markTag}>┆ {short(m.date)} {m.label}</span>)}<span>{short(xs[xs.length - 1])}</span></div>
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

function Visual({ v }) {
  const body = v.type === "kpis" ? <Kpis v={v} /> : v.type === "bars" ? <Bars v={v} /> : v.type === "trend" ? <Trend v={v} /> : v.type === "funnel" ? <Funnel v={v} /> : v.type === "table" ? <Table v={v} /> : v.type === "screenshots" ? <Screenshots v={v} /> : null;
  if (!body) return null;
  return (
    <figure className={styles.visual}>
      <figcaption className={styles.visualTitle}>{v.title}{v.type === "kpis" && v.labels ? <span className={styles.visualSub}> · now = {v.labels[0]}</span> : null}</figcaption>
      {body}
      {v.note && <p className={styles.visualNote}>{v.note}</p>}
    </figure>
  );
}

export default memo(Visual);
