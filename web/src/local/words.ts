import type { Line } from "./lines";
import type { Word } from "./speech.worker";

/** The single words of a text with their times, and what is marked in the recording: parts to cut out, and parts to hide. */

/** From and to, in seconds of the recording. A list of them is in order, and none overlap. */
export type Part = [from: number, to: number];

// Scripts without spaces are divided into characters
const PIECES = /\s*(?:[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]\p{M}*|[^\s\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]+)/gu;

/** Spread text over a time, longer words get more of it. */
function spread(text: string, start: number, end: number): Word[] {
  const pieces = text.match(PIECES) ?? [];
  const length = pieces.reduce((n, p) => n + p.length, 0);
  let done = 0;
  return pieces.map((piece) => {
    const from = start + (end - start) * (done / length);
    done += piece.length;
    return { text: piece, start: from, end: start + (end - start) * (done / length) };
  });
}

const whole = (words: Word[]) => words.map((w) => w.text).join("");

/** The words of a line. Their times are a guess when nobody listened to them, for example in subtitles from a file. */
export const wordsIn = (line: Line): Word[] => (line.words && whole(line.words).trim() === line.text.trim() ? line.words : spread(line.text, line.start, line.end));

/** Give a line another text. The words that stay keep their times, and the new ones get the time between them. */
export function fit(line: Line, text: string): Line {
  const old = wordsIn(line);
  const next = text.trim();
  // A word stays when it is still there as a whole. Between characters of scripts without spaces there is no gap to look for
  let left = 0;
  let kept = 0;
  for (let k = 0; k < old.length; k++) {
    const head = whole(old.slice(0, k + 1)).trimStart();
    if (!next.startsWith(head)) break;
    if (head.length === next.length || /\s/.test(next[head.length]!) || (old[k + 1] && !/^\s/.test(old[k + 1]!.text))) { left = k + 1; kept = head.length; }
  }
  let right = old.length;
  let tail = 0;
  for (let k = old.length - 1; k >= left; k--) {
    const end = whole(old.slice(k)).trimEnd();
    if (end.length > next.length - kept || !next.endsWith(end)) break;
    const before = next[next.length - end.length - 1];
    if (/^\s/.test(end) || !before || /\s/.test(before) || k > 0) { right = k; tail = end.length; }
  }
  const [head, gone, rest] = [old.slice(0, left), old.slice(left, right), old.slice(right)];
  const middle = next.slice(kept, next.length - tail);
  const start = gone[0]?.start ?? head.at(-1)?.end ?? line.start;
  const end = Math.max(start + 0.05, gone.at(-1)?.end ?? rest[0]?.start ?? line.end);
  return { start: line.start, end: line.end, text, words: [...head, ...(middle.trim() ? spread(middle, start, end) : []), ...rest] };
}

const middleOf = ({ start, end }: Word) => (start + end) / 2;
/** The first place in a sorted list where something becomes true. */
function first<T>(list: T[], is: (item: T) => boolean): number {
  let [low, high] = [0, list.length];
  while (low < high) { const middle = (low + high) >> 1; if (is(list[middle]!)) high = middle; else low = middle + 1; }
  return low;
}
export function isIn(parts: Part[], word: Word): boolean {
  const m = middleOf(word);
  const part = parts[first(parts, ([, end]) => end > m)];
  return !!part && m >= part[0];
}

export function mark(parts: Part[], [from, to]: Part): Part[] {
  const a = first(parts, ([, end]) => end >= from);
  const b = first(parts, ([start]) => start > to);
  const joined: Part = a < b ? [Math.min(from, parts[a]![0]), Math.max(to, parts[b - 1]![1])] : [from, to];
  return [...parts.slice(0, a), joined, ...parts.slice(b)];
}
/** Take a mark away. What is left of it has to have a word in it, or it was only the edge. */
export function unmark(parts: Part[], [from, to]: Part, words: Word[]): Part[] {
  return parts.flatMap(([a, b]): Part[] => {
    if (b <= from || a >= to) return [[a, b]];
    return ([[a, from], [to, b]] as Part[]).filter(([x, y]) => y - x > 0.3 || (y > x && words.some((w) => isIn([[x, y]], w))));
  });
}

const EDGE = 0.04;
/** The time that some words take, up to the next word when that comes soon. */
export function partOf(words: Word[], from: number, to: number, loudness?: Loudness): Part {
  const [first, last, before, after] = [words[from]!, words[to]!, words[from - 1], words[to + 1]];
  let start = Math.max(0, before?.end ?? 0, first.start - EDGE);
  start = Math.min(start, first.start);
  let end = after && after.start - last.end < 0.6 ? Math.max(last.end, after.start - EDGE) : last.end + 0.1;
  if (loudness) {
    // At the quietest moment close by, a cut can't be heard. Never beyond the middle of a word
    start = quietest(loudness, Math.max(start - 0.07, before ? middleOf(before) + 0.01 : 0), Math.min(start + 0.05, middleOf(first)));
    end = quietest(loudness, Math.max(end - 0.05, middleOf(last) + 0.01), Math.min(end + 0.05, after ? middleOf(after) : Infinity));
  }
  return [start, Math.max(end, start + 0.05)];
}

/** How loud the recording is, for each hundredth of a second. */
export type Loudness = Float32Array;
export const TICK = 0.01;
export function loudnessOf(sound: Int16Array, rate: number): Loudness {
  const size = Math.round(rate * TICK);
  return Float32Array.from({ length: Math.floor(sound.length / size) }, (_, i) => {
    let sum = 0;
    for (let k = i * size; k < (i + 1) * size; k++) sum += sound[k]! * sound[k]!;
    return Math.sqrt(sum / size) / 32768;
  });
}
function quietest(loudness: Loudness, from: number, to: number): number {
  let best = Math.round(from / TICK);
  for (let i = best; i <= Math.min(loudness.length - 1, to / TICK); i++) if (loudness[i]! < loudness[best]!) best = i;
  return best * TICK;
}

const ROOM = 0.15;
/** The models don't place words more exactly than this. */
const LATE = 0.5;
/** Pauses in which nothing can be heard, except for a short rest that sounds natural. */
export function pauses(loudness: Loudness, longerThan: number, words: Word[]): Part[] {
  if (!loudness.length) return [];
  const sorted = loudness.toSorted();
  const [low, high] = [sorted[Math.floor(sorted.length * 0.05)]!, sorted[Math.floor(sorted.length * 0.9)]!];
  const limit = Math.min(Math.max(low * 2.5, high * 0.05, 0.0005), high * 0.15);
  const found: Part[] = [];
  let from = -1;
  let loud = 0;
  const close = (to: number) => {
    const [a, b] = [from * TICK, to * TICK];
    if (from >= 0 && b - a >= longerThan) {
      let [start, end] = [from === 0 ? 0 : a + ROOM, to >= loudness.length ? b : b - ROOM];
      // A word at the edge was said just before or after the pause. One further inside was whispered, and stays
      const inside = words.filter((w) => isIn([[a, b]], w));
      for (const w of inside) {
        if (middleOf(w) - a < LATE) start = Math.max(start, w.end);
        else if (b - middleOf(w) < LATE) end = Math.min(end, w.start);
        else end = start;
      }
      if (end - start > 0.1) found.push([start, end]);
    }
    from = -1;
  };
  for (let i = 0; i < loudness.length; i++) {
    if (loudness[i]! < limit) { if (from < 0) from = i; loud = 0; }
    // A click is not speech
    else if (from >= 0 && ++loud > 5) close(i - loud + 1);
  }
  close(loudness.length);
  return found;
}

/** The time of a moment after the cuts. A moment that is cut out becomes the moment of the cut. */
export const after = (cuts: Part[], time: number) => cuts.reduce((t, [a, b]) => t - Math.max(0, Math.min(time, b) - a), time);
export const cutTime = (cuts: Part[], length: number) => length - after(cuts, length);

/** The text of a recording in which parts are cut out. from says which line each one was. */
export function cutLines(lines: Line[], cuts: Part[]): { lines: Line[]; from: number[] } {
  const from: number[] = [];
  const left = lines.flatMap((line, i): Line[] => {
    const all = wordsIn(line);
    const words = all.filter((w) => !isIn(cuts, w)).map((w) => ({ ...w, start: after(cuts, w.start), end: after(cuts, w.end) }));
    if (!words.length) return [];
    from.push(i);
    const start = after(cuts, line.start);
    let text = words.length === all.length ? line.text : whole(words).trim();
    if (words.length !== all.length && /^\p{Lu}/u.test(line.text)) text = text.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
    return [{ start, end: Math.max(start + 0.1, after(cuts, line.end)), text, ...(text === whole(words).trim() && { words }) }];
  });
  return { lines: left, from };
}

export const HIDDEN = "█████";
/** The text without what is hidden. The words themselves are gone from it, not only covered. */
export function hideLines(lines: Line[], hidden: Part[]): Line[] {
  if (!hidden.length) return lines;
  return lines.map((line) => {
    const all = wordsIn(line);
    if (!all.some((w) => isIn(hidden, w))) return line;
    const words: Word[] = [];
    let open: Word | null = null;
    for (const word of all) {
      if (!isIn(hidden, word)) { open = null; words.push(word); continue; }
      const end = /[.,!?;:…。？！।]+$/.exec(word.text)?.[0] ?? "";
      if (open) { open.end = word.end; open.text = open.text.replace(/█+.*$/, HIDDEN + end); }
      else words.push(open = { text: (/^\s*/.exec(word.text)![0]) + HIDDEN + end, start: word.start, end: word.end });
    }
    return { ...line, text: whole(words).trim(), words };
  });
}
