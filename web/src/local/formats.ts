import { clock } from "../format";
import type { Line } from "./lines";
import { zip } from "./zip";

/** Reads and writes the text of a video in the formats that other programs understand. */

export interface Written { title: string; language: string; lines: Line[]; names?: (string | null)[] }

const stamp = (seconds: number, mark: "," | ".") => {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${two(ms / 3600000)}:${two((ms / 60000) % 60)}:${two((ms / 1000) % 60)}${mark}${String(ms % 1000).padStart(3, "0")}`;
};
const xml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const spoken = ({ lines, names }: Written, i: number) => (names?.[i] ? `${names[i]}: ` : "") + lines[i]!.text;

/** Split a subtitle into two lines of about the same length. */
export function fold(text: string, width = 42): string {
  if (text.length <= width) return text;
  const middle = text.length / 2;
  const spaces = [...text.matchAll(/\s/g)].map((m) => m.index);
  const cut = spaces.reduce((best, at) => (Math.abs(at - middle) < Math.abs(best - middle) ? at : best), spaces[0] ?? -1);
  return cut < 0 ? text : `${text.slice(0, cut)}\n${text.slice(cut + 1)}`;
}

/** Sentences joined into paragraphs, with the time each begins at and who says it. */
function parts({ lines, names }: Written) {
  const found: { start: number; name: string | null; text: string }[] = [];
  let full = true;
  lines.forEach(({ start, text }, i) => {
    const name = names?.[i] ?? null;
    const last = found.at(-1);
    if (!last || full || last.name !== name) found.push({ start, name, text });
    else last.text += ` ${text}`;
    const length = found.at(-1)!.text.length;
    full = (length > 320 && /[.!?…。！？।]["'”’)]*$/.test(text)) || length > 800;
  });
  return found;
}

function docx(written: Written): Blob {
  const paragraph = (text: string, style = "", bold = false) =>
    `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`;
  const body = parts(written).map(({ start, name, text }) => paragraph(name ? `${name}, ${clock(start)}` : clock(start), "", true) + paragraph(text)).join("");
  const main = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return zip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${main}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="23"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style></w:styles>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${main}"><w:body>${paragraph(written.title, "Title")}${body}</w:body></w:document>`,
  }, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

const text = (content: string, type = "text/plain") => new Blob([content], { type: `${type};charset=utf-8` });
// A cell that begins like a formula would be run by a spreadsheet
const cell = (value: string) => `"${(/^[=+\-@\t]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

export const FORMATS: { id: string; name: string; about: string; write: (w: Written) => Blob }[] = [
  { id: "txt", name: "Text", about: "Plain text", write: (w) => text(parts(w).map((p) => (p.name ? `${p.name}: ` : "") + p.text).join("\n\n") + "\n") },
  { id: "docx", name: "Word", about: "Document with times and names", write: docx },
  { id: "srt", name: "Subtitles, SRT", about: "Works in most players and editors", write: (w) => text(w.lines.map((l, i) => `${i + 1}\n${stamp(l.start, ",")} --> ${stamp(l.end, ",")}\n${fold(spoken(w, i))}\n`).join("\n"), "application/x-subrip") },
  { id: "vtt", name: "Subtitles, VTT", about: "For websites", write: (w) => text(`WEBVTT\n\n${w.lines.map((l, i) => `${stamp(l.start, ".")} --> ${stamp(l.end, ".")}\n${fold(w.names?.[i] ? `<v ${xml(w.names[i]!)}>${xml(l.text)}` : xml(l.text))}\n`).join("\n")}`, "text/vtt") },
  { id: "md", name: "Markdown", about: "For notes, Notion and Obsidian", write: (w) => text(`# ${w.title}\n\n${parts(w).map((p) => `**${p.name ? `${p.name}, ` : ""}${clock(p.start)}** ${p.text}`).join("\n\n")}\n`, "text/markdown") },
  { id: "csv", name: "Spreadsheet, CSV", about: "One row for each line", write: (w) => text(`\ufeffstart,end,speaker,text\r\n${w.lines.map((l, i) => [l.start.toFixed(2), l.end.toFixed(2), cell(w.names?.[i] ?? ""), cell(l.text)].join(",")).join("\r\n")}\r\n`, "text/csv") },
  { id: "lrc", name: "Lyrics, LRC", about: "For music players", write: (w) => text(w.lines.map((l) => { const c = Math.round(l.start * 100); return `[${String(Math.floor(c / 6000)).padStart(2, "0")}:${String(Math.floor(c / 100) % 60).padStart(2, "0")}.${String(c % 100).padStart(2, "0")}]${l.text}`; }).join("\n") + "\n") },
  { id: "json", name: "Data, JSON", about: "Every word with its time", write: (w) => text(JSON.stringify({ title: w.title, language: w.language, text: w.lines.map((l) => l.text).join(" "), segments: w.lines.map((l, i) => ({ ...l, ...(w.names?.[i] && { speaker: w.names[i] }) })) }, null, 2), "application/json") },
];

const seconds = (time: string) => time.replace(",", ".").split(":").reduce((sum, part) => sum * 60 + Number(part), 0);

/** Read subtitles made by another program. Returns nothing when there are none in the file. */
export function readSubtitles(content: string): Line[] {
  const lines: Line[] = [];
  const time = /((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
  for (const block of content.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const rows = block.split("\n");
    const at = rows.findIndex((row) => time.test(row));
    if (at < 0) continue;
    const [, start, end] = time.exec(rows[at]!)!;
    const said = rows.slice(at + 1).join(" ").replace(/<[^>]*>|\{\\[^}]*\}/g, "").replace(/&(amp|lt|gt|quot|nbsp);/g, (_, n: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " })[n]!).replace(/\s+/g, " ").trim();
    if (said) lines.push({ start: seconds(start!), end: Math.max(seconds(end!), seconds(start!)), text: said });
  }
  return lines.sort((a, b) => a.start - b.start);
}
