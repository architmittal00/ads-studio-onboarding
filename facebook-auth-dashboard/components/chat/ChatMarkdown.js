import { memo } from "react";
import styles from "@/styles/Chat.module.css";

// The small slice of markdown the model is told to use: headings, "-" and "1." lists, **bold**, `code`, pipe tables.
// Everything is rendered as React nodes (no HTML injection).
function inline(text, key) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={`${key}-${i}`}>{part.slice(1, -1)}</code>;
    return part;
  });
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

function ChatMarkdown({ text }) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    if (line.includes("|") && isTableSep(lines[i + 1] || "")) {
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(cells(lines[i])); i += 1; }
      out.push(
        <div key={out.length} className={styles.mdTableWrap}>
          <table className={styles.mdTable}>
            <thead><tr>{head.map((c, k) => <th key={k}>{inline(c, k)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, k) => <td key={k}>{inline(c, k)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) { out.push(<p key={out.length} className={heading[1].length === 1 ? styles.mdH1 : styles.mdHeading}>{inline(heading[2], out.length)}</p>); i += 1; continue; }
    if (/^>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^>\s?/, "")); i += 1; }
      out.push(<blockquote key={out.length} className={styles.mdQuote}>{inline(quote.join(" "), out.length)}</blockquote>);
      continue;
    }
    if (/^---+$/.test(line.trim())) { out.push(<hr key={out.length} className={styles.mdRule} />); i += 1; continue; }
    const bullet = /^\s*[-*•]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const re = ordered ? numbered : bullet;
      const items = [];
      while (i < lines.length && re.test(lines[i])) { items.push(lines[i].replace(re, "")); i += 1; }
      const Tag = ordered ? "ol" : "ul";
      out.push(<Tag key={out.length} className={styles.mdList}>{items.map((it, k) => <li key={k}>{inline(it, k)}</li>)}</Tag>);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^#{1,4}\s/.test(lines[i]) && !/^>\s?/.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i]) && !(lines[i].includes("|") && isTableSep(lines[i + 1] || ""))) { para.push(lines[i]); i += 1; }
    out.push(<p key={out.length} className={styles.mdPara}>{inline(para.join(" "), out.length)}</p>);
  }
  return <div className={styles.md}>{out}</div>;
}

export default memo(ChatMarkdown);
