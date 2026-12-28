import type { Phrases } from "./phrases";
import type { Word } from "./speech.worker";

/** The words of Parakeet TDT: at each moment the model says one token, and how many moments to go on. */

export const MOMENT = 0.08;
const MOST_TOKENS = 10;

/** One step of the model. It keeps what was said so far, and forgets the last token unless told to keep it. */
export type Step = (moment: number, last: number) => Promise<{ scores: Float32Array; keep: () => void }>;

const rounded = (x: number) => Math.round(x * 100) / 100;

export interface Heard { words: Word[]; sure: number; tokens: number }

function highest(scores: Float32Array, from: number, to: number): number {
  let best = from;
  for (let i = from + 1; i < to; i++) if (scores[i]! > scores[best]!) best = i;
  return best;
}

/** How likely the model finds its choice, from 0 to 1. */
function chance(scores: Float32Array, choice: number, to: number): number {
  let sum = 0;
  for (let i = 0; i < to; i++) sum += Math.exp(scores[i]! - scores[choice]!);
  return 1 / sum;
}

export async function wordsOf(moments: number, vocabulary: string[], step: Step, from = 0, phrases: Phrases | null = null): Promise<Heard> {
  const nothing = vocabulary.length - 1;
  const words: Word[] = [];
  let last = nothing;
  let here = 0;
  let sure = 0;
  let tokens = 0;
  for (let at = 0; at < moments;) {
    const { scores, keep } = await step(at, last);
    let token = highest(scores, 0, nothing + 1);
    if (phrases && token !== nothing) {
      phrases.help(scores, nothing);
      token = highest(scores, 0, nothing + 1);
    }
    let skip = highest(scores, nothing + 1, scores.length) - nothing - 1;
    if (token !== nothing) {
      keep();
      phrases?.wrote(token);
      last = token;
      here++;
      tokens++;
      const likely = chance(scores, token, nothing + 1);
      sure += likely;
      const text = vocabulary[token]!.replaceAll("▁", " ");
      const start = from + at * MOMENT;
      const end = Math.min(from + moments * MOMENT, start + MOMENT * Math.max(1, skip));
      const word = words.at(-1);
      if (!word || text.startsWith(" ")) words.push({ text, start, end, sure: rounded(likely) });
      // A word is as sure as its weakest part
      else { word.text += text; word.end = end; word.sure = Math.min(word.sure!, rounded(likely)); }
    }
    if (skip === 0 && (token === nothing || here >= MOST_TOKENS)) skip = 1;
    if (skip) here = 0;
    at += skip;
  }
  return { words, sure: tokens ? sure / tokens : 0, tokens };
}
