import type { Line } from "./lines";

/** Translates whole sentences, and spreads each over the lines it came from, so that subtitles keep their times. */

const ENDS = /[.!?…。！？।؟]["'”’)\]」』]*$/u;
const LONGEST = 380;
const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

export interface Sentence { first: number; last: number; text: string }

/** Lines that belong together: until a sentence ends, or somebody else speaks. */
export function sentencesOf(lines: Line[], says: (number | null)[]): Sentence[] {
  const found: Sentence[] = [];
  let open = false;
  lines.forEach(({ text, start }, i) => {
    const last = found.at(-1);
    const joins = open && last && says[i - 1] === says[i] && last.text.length + text.length < LONGEST && start - lines[i - 1]!.end < 2;
    if (joins) {
      last.text += UNSPACED.test(last.text.at(-1)!) ? text : ` ${text}`;
      last.last = i;
    } else found.push({ first: i, last: i, text });
    open = !ENDS.test(text);
  });
  return found;
}

/** The small models sometimes begin with a dash, or end with a row of dots, that nobody said. */
export function cleaned(text: string, original: string): string {
  if (!/^\s*[-–—]/.test(original)) text = text.replace(/^\s*[-–—]\s*(?=\p{L})/u, "");
  if (!/(\.\.|…)\s*$/.test(original)) text = text.replace(/([.!?…。！？])[.\s]+$/u, "$1");
  return text.trim() || original;
}

/** Cut a translation into parts, in the same proportions as the lines of the original. */
export function spreadOver(text: string, lengths: number[]): string[] {
  if (lengths.length === 1) return [text];
  const pieces = UNSPACED.test(text) ? [...text] : text.split(/(?<=\s)/);
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  const parts: string[] = lengths.map(() => "");
  let done = 0;
  let line = 0;
  let until = (lengths[0]! / total) * text.length;
  pieces.forEach((piece, i) => {
    // Every line gets something while there are pieces left, and a piece goes where most of it falls
    const left = pieces.length - i;
    while (line < lengths.length - 1 && parts[line] && (done + piece.length / 2 > until || left <= lengths.length - 1 - line)) until += (lengths[++line]! / total) * text.length;
    parts[line] += piece;
    done += piece.length;
  });
  return parts.map((p) => p.trim());
}

/** Put the translations in place of the text. A line that gets no words is joined to the one before. from says which line of the original each one was. */
export function translated(lines: Line[], sentences: Sentence[], texts: string[]): { lines: Line[]; from: number[] } {
  const result: { lines: Line[]; from: number[] } = { lines: [], from: [] };
  sentences.forEach(({ first, last }, s) => {
    const own = lines.slice(first, last + 1);
    spreadOver(texts[s]!, own.map((l) => l.text.length)).forEach((text, i) => {
      const { start, end } = own[i]!;
      if (text) { result.lines.push({ start, end, text }); result.from.push(first + i); }
      else if (i) result.lines.at(-1)!.end = end;
    });
  });
  return result;
}
