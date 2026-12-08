/**
 * The cells of one markdown table row. A pipe written as \| stays inside its cell (ad set names are full of pipes: "ASC+ | Catalogue | June 26"), and a row
 * with MORE cells than the header has its extra pipes read as part of the first column, which is where the names are.
 */
export function splitCells(line, columns) {
  const raw = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const parts = [];
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && raw[i + 1] === "|") { cur += "|"; i += 1; }
    else if (ch === "|") { parts.push(cur); cur = ""; }
    else cur += ch;
  }
  parts.push(cur);
  let cells = parts.map((c) => c.trim());
  if (columns && cells.length > columns) { const extra = cells.length - columns + 1; cells = [cells.slice(0, extra).join(" | "), ...cells.slice(extra)]; }
  return cells;
}
