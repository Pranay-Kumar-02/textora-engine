import type { Line } from "./lines";

/**
 * Cuts a text into pieces that can be compared by meaning, and finds where its topic changes. The pieces follow the same
 * rules as in the installed version (src/textora_engine/search/text.py).
 */

const PASSAGE = 280;
const LONGEST_PASSAGE = 420;
const SENTENCE_END = /[.!?…।؟]+["'”’)\]]*(?=\s|$)|[。！？]+[”’」』）]*/gu;
// Captions often have no punctuation. Their text is then cut after a line, once it is this long
const UNPUNCTUATED = 140;
const LONGEST_STATEMENT = 400;
const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;

export interface Passage { start: number; text: string }

/** Join spoken lines into passages of a few sentences. */
export function passagesOf(lines: Line[]): Passage[] {
  const passages: Passage[] = [];
  let open = false;
  for (const line of lines) {
    const text = line.text.trim().replace(/\s+/g, " ");
    if (!text) continue;
    if (open) passages.at(-1)!.text += ` ${text}`;
    else passages.push({ start: line.start, text });
    const { length } = passages.at(-1)!.text;
    open = !((/[.!?…。！？।]["'”’)]?$/u.test(text) && length >= PASSAGE) || length >= LONGEST_PASSAGE);
  }
  return passages;
}

export interface Statement { start: number; end: number; text: string }

/** Split the lines into the sentences that are worth comparing. */
export function statementsOf(lines: Line[], duration: number): Statement[] {
  const all = lines.map((l) => l.text).join(" ");
  const limit = (all.match(SENTENCE_END)?.length ?? 0) * LONGEST_STATEMENT >= all.length ? LONGEST_STATEMENT : UNPUNCTUATED;
  const found: Statement[] = [];
  let parts: string[] = [];
  let begin = 0;
  const close = (end: number) => {
    const text = parts.join(" ");
    // "Thank you very much." is said everywhere and says nothing
    if (text.split(/\s+/).length >= 6 || (text.match(UNSPACED)?.length ?? 0) >= 12) found.push({ start: begin, end: Math.max(begin, end), text });
    parts = [];
  };
  lines.forEach(({ start, text }, i) => {
    const following = lines[i + 1]?.start ?? Math.max(duration, start);
    const time = (at: number) => start + ((following - start) * at) / text.length;
    const cuts = [...text.matchAll(SENTENCE_END)].map((m) => m.index + m[0].length);
    let from = 0;
    for (const to of [...cuts, text.length]) {
      const piece = text.slice(from, to).trim();
      if (piece) {
        // Most sentences begin somewhere inside a line
        if (!parts.length) begin = time(from);
        parts.push(piece);
        if (cuts.includes(to)) close(time(to));
      }
      from = to;
    }
    if (parts.length && parts.reduce((sum, p) => sum + p.length, 0) >= limit) close(following);
  });
  if (parts.length) close(duration);
  return found;
}

// Each chapter has to make the text clearer by this much, and has to last this many seconds. Chosen on lectures whose
// chapters are known, and tested on other courses
const COST = 2;
const SHORTEST = 60;
/** Statements in one chapter at most, so that a very long recording doesn't take minutes. */
const MOST = 1500;

export interface Chapter { start: number; title: string }

/** Where new chapters begin: the split in which the statements of each part are most alike. */
export function cutChapters(starts: number[], end: number, vectors: Float32Array[]): number[] {
  const count = vectors.length;
  if (!count) return [];
  const width = vectors[0]!.length;
  // What all statements have in common says nothing about the topic
  const mean = new Float64Array(width);
  for (const v of vectors) for (let k = 0; k < width; k++) mean[k]! += v[k]! / count;
  const sums = [new Float64Array(width)];
  for (const v of vectors) {
    const own = Float64Array.from(v, (x, k) => x - mean[k]!);
    const length = Math.sqrt(own.reduce((sum, x) => sum + x * x, 0)) || 1;
    const last = sums.at(-1)!;
    sums.push(own.map((x, k) => last[k]! + x / length));
  }
  const times = [...starts, end];
  const best = new Float64Array(count + 1).fill(-Infinity);
  const from = new Int32Array(count + 1);
  best[0] = 0;
  for (let j = 1; j <= count; j++) {
    for (let i = Math.max(0, j - MOST); i < j && times[j]! - times[i]! >= SHORTEST; i++) {
      if (best[i] === -Infinity) continue;
      let square = 0;
      for (let k = 0; k < width; k++) square += (sums[j]![k]! - sums[i]![k]!) ** 2;
      const value = square / (j - i) + best[i]! - COST;
      if (value > best[j]!) [best[j], from[j]] = [value, i];
    }
  }
  if (best[count] === -Infinity) return [];
  const cuts: number[] = [];
  for (let j = count; j > 0; j = from[j]!) cuts.unshift(from[j]!);
  return cuts;
}

const TITLE = 90;
// Words that only tie a sentence to the one before
const OPENING = /^(?:(?:but|so|and|well|now|ok|okay|right|alright),?\s+)+/i;

/** Name each chapter with its own words: the sentence that is closest to everything said in it. */
export function chaptersOf(statements: Statement[], vectors: Float32Array[], duration: number): Chapter[] {
  const cuts = cutChapters(statements.map((s) => s.start), duration, vectors);
  return cuts.map((from, i) => {
    const to = cuts[i + 1] ?? statements.length;
    const center = new Float64Array(vectors[0]!.length);
    for (let s = from; s < to; s++) vectors[s]!.forEach((x, k) => { center[k]! += x; });
    let [closest, best] = [from, -Infinity];
    for (let s = from; s < to; s++) {
      const { length } = statements[s]!.text;
      // A sentence that fits says more than the beginning of a longer one
      const value = vectors[s]!.reduce((sum, x, k) => sum + x * center[k]!, 0) / (to - from) - (length > TITLE ? 0.03 : 0);
      if (value > best) [closest, best] = [s, value];
    }
    const said = statements[closest]!.text.replace(OPENING, "");
    const text = said.charAt(0).toUpperCase() + said.slice(1);
    const title = text.length <= TITLE ? text : `${text.slice(0, TITLE - 1).replace(/[\s,;:]+\S*$/, "")}…`;
    return { start: i ? statements[from]!.start : 0, title };
  });
}
