import type { Transcript } from "../api";
import type { Word } from "./speech.worker";

export type Line = Transcript["segments"][number] & { words?: Word[] };

const SENTENCE_END = /[.!?…。！？।][”"’')\]]*$/;
const LONGEST = 84;
const PAUSE = 0.9;

/** Join words into the lines of a transcript: a sentence, or a part of one that fits in a subtitle. */
export function linesOf(words: Word[]): Line[] {
  const lines: Line[] = [];
  let open: Word[] = [];
  const close = () => {
    const text = open.map((w) => w.text).join("").trim();
    if (text) lines.push({ start: open[0]!.start, end: Math.max(open.at(-1)!.end, open[0]!.start + 0.1), text, words: open });
    open = [];
  };
  for (const word of words) {
    const before = open.at(-1);
    const length = open.reduce((n, w) => n + w.text.length, 0);
    if (before && (word.start - before.end > PAUSE || length + word.text.length > LONGEST)) {
      // A long sentence is better cut after a comma than in the middle of a phrase
      const comma = length + word.text.length > LONGEST ? open.findLastIndex((w) => /[,;:，、]$/.test(w.text)) : -1;
      if (comma > open.length / 3 && comma < open.length - 1) {
        const rest = open.splice(comma + 1);
        close();
        open = rest;
      } else close();
    }
    open.push(word);
    if (SENTENCE_END.test(word.text)) close();
  }
  close();
  return lines;
}
