import type { Line } from "./lines";
import { fit, wordsIn, type Part } from "./words";

/** Changes to the lines of a text. Each gives new lines and leaves the old ones as they were, so that a change can be undone. */

export interface Draft {
  lines: Line[];
  says: (number | null)[];
  /** What is left out of the recording when it is saved. */
  cuts?: Part[];
  /** What nobody else should read or hear. */
  hidden?: Part[];
}

export function setText(draft: Draft, i: number, text: string): Draft {
  return { ...draft, lines: draft.lines.map((l, k) => (k === i ? fit(l, text) : l)) };
}

/** Correct one word, or say that it is right. Without a text it goes away. */
export function setWord(draft: Draft, i: number, k: number, text: string): Draft {
  const line = draft.lines[i]!;
  const words = wordsIn(line).flatMap((w, n) => {
    if (n !== k) return [w];
    const { sure: _, ...word } = w;
    return text.trim() ? [{ ...word, text: /^\s*/.exec(w.text)![0] + text.trim() }] : [];
  });
  if (!words.length) return drop(draft, i);
  return { ...draft, lines: draft.lines.map((l, n) => (n === i ? { ...l, words, text: words.map((w) => w.text).join("").trim() } : l)) };
}

export function setTime(draft: Draft, i: number, part: "start" | "end", seconds: number): Draft {
  const line = draft.lines[i]!;
  const next = { ...line, [part]: Math.max(0, seconds) };
  if (next.end <= next.start) return draft;
  return sorted({ ...draft, lines: draft.lines.map((l, k) => (k === i ? next : l)) });
}

const sorted = ({ lines, says, ...marks }: Draft): Draft => {
  const order = lines.map((_, i) => i).sort((a, b) => lines[a]!.start - lines[b]!.start || a - b);
  return { ...marks, lines: order.map((i) => lines[i]!), says: order.map((i) => says[i]!) };
};

export function split(draft: Draft, i: number, at: number): Draft {
  const line = draft.lines[i]!;
  const [left, right] = [line.text.slice(0, at).trim(), line.text.slice(at).trim()];
  if (!left || !right) return draft;
  // In the middle of a word, that word becomes two
  const words = wordsIn(line);
  let length = -(words.map((w) => w.text).join("").length - words.map((w) => w.text).join("").trimStart().length);
  let k = words.findIndex((w) => (length += w.text.length) > left.length);
  if (k < 0) k = words.length;
  const first = fit({ ...line, words: words.slice(0, k + 1), text: words.slice(0, k + 1).map((w) => w.text).join("").trim() }, left);
  const second = fit({ ...line, words: words.slice(k), text: words.slice(k).map((w) => w.text).join("").trim() }, right);
  const begins = second.words?.[0]?.start ?? line.start;
  const time = begins > line.start && begins < line.end ? begins : line.start + (line.end - line.start) * (at / line.text.length);
  const cut = (list: unknown[]) => [...list.slice(0, i), list[i], ...list.slice(i)];
  const lines = cut(draft.lines) as Line[];
  lines[i] = { ...first, end: time };
  lines[i + 1] = { ...second, start: time };
  return { ...draft, lines, says: cut(draft.says) as Draft["says"] };
}

export function join(draft: Draft, i: number): Draft {
  const [a, b] = [draft.lines[i - 1], draft.lines[i]];
  if (!a || !b) return draft;
  const lines = draft.lines.filter((_, k) => k !== i);
  const text = `${a.text} ${b.text}`.trim();
  const words = [...wordsIn(a), ...wordsIn(b).map((w, n) => (n ? w : { ...w, text: ` ${w.text.trimStart()}` }))];
  lines[i - 1] = { start: a.start, end: Math.max(a.end, b.end), text, words };
  return { ...draft, lines, says: draft.says.filter((_, k) => k !== i) };
}

export const drop = (draft: Draft, i: number): Draft => ({ ...draft, lines: draft.lines.filter((_, k) => k !== i), says: draft.says.filter((_, k) => k !== i) });

/** Change every line, and leave out those that end up empty. */
function each(draft: Draft, change: (text: string) => string): { draft: Draft; changed: number } {
  let changed = 0;
  const lines = draft.lines.map((l) => {
    const text = change(l.text);
    if (text === l.text) return l;
    changed++;
    return fit(l, text);
  });
  const keep = lines.map((l) => l.text.trim() !== "");
  return { changed, draft: { ...draft, lines: lines.filter((_, i) => keep[i]), says: draft.says.filter((_, i) => keep[i]) } };
}

export function replace(draft: Draft, find: string, by: string, wholeWords: boolean) {
  const words = find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(wholeWords ? `(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])` : words, "giu");
  return each(draft, (text) => text.replace(pattern, () => by));
}

// Only sounds that are not a word in any language, and "um" just in English: it is a word in German and Portuguese
const sounds = (english: boolean) => new RegExp(`(?:^|(?<=[\\s,.!?…]))(?:u+h+m*|${english ? "u+m+|" : ""}e+r+m+|h+m{2,}|m+h+m+|ä+h+m*|e+u+h+)(?![\\p{L}\\p{N}'’-])[,.…]*\\s*`, "giu");
/** Whether a word is only such a sound. */
export const isFiller = (word: string, language: string) => word.trim() !== "" && word.trim().replace(sounds(language === "en"), "") === "";
export const removeFillers = (draft: Draft, language: string) => each(draft, (text) => {
  const next = text.replace(sounds(language === "en"), "").replace(/[\s,]+([,.!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
  if (next === text) return text;
  if (!/[\p{L}\p{N}]/u.test(next)) return "";
  // The sentence may have begun with the filler
  return /^\p{Lu}/u.test(text) ? next.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : next;
});

const moved = (parts: Part[] | undefined, by: number) => parts?.map(([a, b]): Part => [Math.max(0, a + by), Math.max(0, b + by)]).filter(([a, b]) => b > a);
/** Move everything in time, for subtitles that are too early or too late. */
export const shift = (draft: Draft, by: number): Draft => ({
  ...draft, cuts: moved(draft.cuts, by), hidden: moved(draft.hidden, by),
  lines: draft.lines.map((l) => {
    const start = Math.max(0, l.start + by);
    return { ...l, start, end: Math.max(start + 0.1, l.end + by), ...(l.words && { words: l.words.map((w) => ({ ...w, start: Math.max(0, w.start + by), end: Math.max(0, w.end + by) })) }) };
  }),
});

/** Characters per second. Above about 20 most people can't read a subtitle in time. */
export const speed = ({ start, end, text }: Line) => text.length / Math.max(0.1, end - start);
export const TOO_FAST = 20;
