import { RATE } from "./known";
import type { Word } from "./speech.worker";

/** Captions while somebody speaks. The same piece of sound is heard again and again while it grows, until a pause ends it. */

const FRAME = RATE / 20;
/** A pause of so many frames ends a piece. */
const PAUSE = 12;
const SHORTEST = 1.2 * RATE;
/** Without a pause it is cut at the quietest place. */
const LONGEST = 12 * RATE;
/** Quieter than this nobody speaks, and next to a voice everything so much quieter is a pause. */
const SILENT = 0.002;
const QUIETER = 0.1;
/** So much new sound makes it worth to listen again. */
const NEWS = 0.4 * RATE;

export interface Captions {
  /** What stays as it is. */
  words: Word[];
  /** What was heard twice the same way, and will probably stay. */
  likely: Word[];
  /** The last words. The next moment can change them. */
  maybe: Word[];
}
/** Words with their times from the start of the piece, or null when more sound is needed first. */
export type Listen = (sound: Int16Array, last: boolean) => Promise<Word[] | null>;

export function loud(sound: Int16Array): number[] {
  return Array.from({ length: Math.floor(sound.length / FRAME) }, (_, i) => {
    let sum = 0;
    for (let k = i * FRAME; k < (i + 1) * FRAME; k++) sum += sound[k]! ** 2;
    return Math.sqrt(sum / FRAME) / 32768;
  });
}

/** Where to end the piece, and whether somebody spoke in it. No end means that it still grows. */
export function endOf(sound: Int16Array): { voice: boolean; end: number | null } {
  const frames = loud(sound);
  const loudest = frames.toSorted((a, b) => b - a)[Math.floor(frames.length / 20)] ?? 0;
  const quiet = Math.max(SILENT, loudest * QUIETER);
  const spoken = frames.map((x) => x > quiet);
  const last = spoken.lastIndexOf(true);
  if (last < 0) return { voice: false, end: null };
  // The first pause that is long enough. When there is a lot to catch up on it is the last one, because long pieces are heard faster
  const behind = sound.length >= LONGEST;
  let pause: number | null = null;
  let since = 0;
  for (let i = spoken.indexOf(true); i < frames.length && i * FRAME < LONGEST; i++) {
    since = spoken[i] ? 0 : since + 1;
    if (since !== PAUSE || i * FRAME < SHORTEST) continue;
    pause = (i - PAUSE / 2 + 1) * FRAME;
    if (!behind) break;
  }
  if (pause || !behind) return { voice: true, end: pause };
  let best = LONGEST / 2 / FRAME;
  for (let i = best; i < (LONGEST - RATE) / FRAME; i++) if (frames[i]! + frames[i + 1]! < frames[best]! + frames[best + 1]!) best = i;
  return { voice: true, end: (best + 1) * FRAME };
}

const plain = (word: Word) => word.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export class Live {
  private parts: Int16Array[] = [];
  private from = 0;
  private words: Word[] = [];
  private before: Word[] = [];
  private news = 0;
  private wake: () => void = () => undefined;
  private over = false;

  constructor(private listen: Listen, private show: (captions: Captions) => void) {}

  push(sound: Int16Array): void {
    this.parts.push(sound);
    this.news += sound.length;
    if (this.news >= NEWS) this.wake();
  }
  stop(): void {
    this.over = true;
    this.wake();
  }

  private all(): Int16Array {
    const all = new Int16Array(this.parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of this.parts) { all.set(part, at); at += part.length; }
    this.parts = [all];
    return all;
  }
  private drop(sound: Int16Array, count: number): void {
    this.parts = [sound.slice(count), ...this.parts.slice(1)];
    this.from += count;
    this.before = [];
  }

  async run(): Promise<void> {
    while (!this.over) {
      if (this.news < NEWS) await new Promise<void>((resolve) => { this.wake = resolve; });
      if (this.over) return;
      this.news = 0;
      const sound = this.all();
      const { voice, end } = endOf(sound);
      if (!voice) {
        // The start of a word can be quiet, so a little stays
        if (sound.length > RATE) this.drop(sound, sound.length - RATE / 2);
        continue;
      }
      const began = performance.now();
      // More than fits at once waits its turn
      const heard = await this.listen(sound.subarray(0, end ?? LONGEST), end !== null);
      if (this.over) return;
      if (!heard) continue;
      const at = this.from / RATE;
      const words = heard.map((w) => ({ ...w, start: w.start + at, end: w.end + at }));
      if (end !== null) {
        this.words = [...this.words, ...words];
        this.drop(sound, end);
        this.show({ words: this.words, likely: [], maybe: [] });
        // There may be more to do already
        this.news = Math.max(this.news, sound.length - end > RATE ? NEWS : 0);
        continue;
      }
      let same = 0;
      while (same < words.length && same < this.before.length && plain(words[same]!) === plain(this.before[same]!)) same++;
      this.before = words;
      this.show({ words: this.words, likely: words.slice(0, same), maybe: words.slice(same) });
      // A slow device rests a little, so that the page stays smooth
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000, (performance.now() - began) / 3)));
    }
  }
}
