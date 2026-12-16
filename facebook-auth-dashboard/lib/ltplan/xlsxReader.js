// Reads an uploaded .xlsx (or .csv) into plain rows, with no dependencies: an .xlsx is a zip of XML files. Works in the browser and in
// Node 18+ (both have DecompressionStream). A formula cell gives the value Excel saved with it (the number you see), not the formula.
//   readSheets(file: File) -> [{ name, rows: any[][] }]          rows[r][c]: number | string | boolean | null  (0-based)
//   readXlsx(bytes) / parseCsv(text)  are the two readers underneath

const decoder = new TextDecoder("utf-8");

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Entries of a zip: { name -> () => Promise<Uint8Array> }. Reads the central directory, so it works for any zip Excel writes. */
function zipEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("This is not an .xlsx file (it is not a zip). Save the sheet as .xlsx or .csv and try again.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    out.set(name, async () => {
      const lnLen = dv.getUint16(local + 26, true), lxLen = dv.getUint16(local + 28, true);
      const start = local + 30 + lnLen + lxLen;
      const data = bytes.subarray(start, start + compSize);
      return method === 0 ? data : inflateRaw(data);
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const unescapeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, "&");
const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join("");
const colIndex = (letters) => letters.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export async function readXlsx(bytes) {
  const zip = zipEntries(bytes);
  const read = async (name) => (zip.has(name) ? decoder.decode(await zip.get(name)()) : null);
  const workbook = await read("xl/workbook.xml");
  if (!workbook) throw new Error("This does not look like an Excel workbook.");
  const rels = (await read("xl/_rels/workbook.xml.rels")) || "";
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]+)"/.exec(m[0])?.[1], /\bTarget="([^"]+)"/.exec(m[0])?.[1]]));
  const shared = [...((await read("xl/sharedStrings.xml")) || "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const sheets = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescapeXml(/\bname="([^"]*)"/.exec(m[0])?.[1] || "");
    const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1];
    let path = target.get(rid) || "";
    path = path.startsWith("/") ? path.slice(1) : `xl/${path}`;
    const xml = await read(path);
    if (xml == null) continue;
    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowNo = Number(/\br="(\d+)"/.exec(rm[0])?.[1]);
      for (const cm of (rm[1] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1]; const inner = cm[2] || "";
        const ref = /\br="([A-Z]+)(\d+)"/.exec(attrs);
        if (!ref) continue;
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let value = null;
        if (type === "inlineStr") value = textOf(inner);
        else if (v !== undefined) {
          if (type === "s") value = shared[Number(v)] ?? null;
          else if (type === "str") value = unescapeXml(v);
          else if (type === "b") value = v === "1";
          else if (type === "e") value = null;
          else { const num = Number(v); value = Number.isFinite(num) ? num : null; }
        }
        if (value === null || value === "") continue;
        const r = (rowNo || Number(ref[2])) - 1;
        (rows[r] ||= [])[colIndex(ref[1])] = value;
      }
    }
    for (let i = 0; i < rows.length; i++) rows[i] ||= [];
    sheets.push({ name, rows });
  }
  return sheets;
}

/** CSV text -> rows of strings (quotes, doubled quotes, commas / semicolons / tabs, CRLF). */
export function parseCsv(text) {
  const s = String(text || "").replace(/^﻿/, "");
  const first = s.split(/\r?\n/, 1)[0] || "";
  const delim = [",", ";", "\t"].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => (String(c).trim() === "" ? null : String(c).trim())));
}

/** A browser File -> sheets. A CSV is one sheet named after the file. */
export async function readSheets(file) {
  const name = String(file?.name || "");
  if (/\.xls$/i.test(name)) throw new Error("Old .xls files cannot be read. In Excel use Save As and choose .xlsx (or .csv), then upload that.");
  if (/\.csv$/i.test(name) || /^text\//.test(file?.type || "")) return [{ name: name.replace(/\.[^.]+$/, ""), rows: parseCsv(await file.text()) }];
  return readXlsx(new Uint8Array(await file.arrayBuffer()));
}
