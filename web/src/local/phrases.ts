import type { Word } from "./speech.worker";

/**
 * Names and special words that somebody expects in a recording. While the model writes, a token that goes on with one of them gets
 * a head start, so that "Textora" wins from "text aura" when both sound possible.
 */
export interface Phrases {
  /** Change the scores of the next token. */
  help: (scores: Float32Array, nothing: number) => void;
  /** Tell which token was written. */
  wrote: (token: number) => void;
}

/** How much a token gets that begins one of the phrases, and one that goes on with it. */
export const HELP = { begin: 1, go: 3.5, most: 8 };

const MOST = 200;
/** What was typed, one after another. */
export const phrasesIn = (typed: string): string[] => [...new Set(typed.split(/[\n,;]+/).map((p) => p.trim().replace(/\s+/g, " ")).filter((p) => p.length > 1 && p.length <= 60))].slice(0, MOST);

export function phrasesFor(list: string[], vocabulary: string[], help = HELP): Phrases {
  const tokens = new Map<string, number>();
  let longest = 0;
  vocabulary.forEach((text, i) => {
    if (text.startsWith("<")) return;
    const plain = text.replaceAll("▁", " ");
    tokens.set(plain, i);
    longest = Math.max(longest, plain.length);
  });
  const wanted = list.map((p) => ` ${p}`);
  // How far each phrase is written: [which, letters]
  let open: [number, number][] = [];
  const look = (better: Map<number, number>, nothing: number, phrase: string, from: number, bonus: number) => {
    for (let to = from + 1; to <= Math.min(phrase.length, from + longest); to++) {
      const piece = phrase.slice(from, to);
      for (const spelled of new Set([piece, piece.toLowerCase()])) {
        const token = tokens.get(spelled);
        // A longer piece says more, so a single letter gets less
        if (token !== undefined && token < nothing) better.set(token, Math.max(better.get(token) ?? 0, bonus * Math.min(1, (to - from) / 3 + 0.34)));
      }
    }
  };
  let begins: Map<number, number> | null = null;
  const textOf = (token: number) => vocabulary[token]!.replaceAll("▁", " ");
  return {
    help(scores, nothing) {
      if (!begins) {
        begins = new Map();
        for (const phrase of wanted) look(begins, nothing, phrase, 0, help.begin);
      }
      const better = open.length ? new Map(begins) : begins;
      for (const [which, at] of open) look(better, nothing, wanted[which]!, at, Math.min(help.most, help.go * Math.min(2, 0.6 + at / 6)));
      for (const [token, bonus] of better) scores[token]! += bonus;
    },
    wrote(token) {
      const text = textOf(token).toLowerCase();
      const next: [number, number][] = [];
      const go = (which: number, at: number) => {
        const phrase = wanted[which]!.toLowerCase();
        if (phrase.startsWith(text, at) && at + text.length < phrase.length) next.push([which, at + text.length]);
      };
      for (const [which, at] of open) go(which, at);
      if (text.startsWith(" ") && text.length > 1) wanted.forEach((_, which) => go(which, 0));
      open = next;
    },
  };
}

const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Roughly how letters sound, so that "Aurubis" is close to "Arubis" and "Philippe" to "Filip". */
const sound = (text: string) => bare(text).normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ph", "f").replaceAll("ck", "k").replace(/[cq]/g, "k").replaceAll("z", "s").replaceAll("y", "i").replaceAll("w", "v").replaceAll("au", "a").replace(/(.)\1+/gu, "$1");

/** How alike two texts are, from 0 to 1. */
function alike(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length, 1);
}

/** From when a word that the model wasn't sure of counts as one of the phrases. Blind is for models that don't say how sure they are. */
export const LIKE = { alike: 0.79, sure: 0.85, letters: 5, blind: 0.86 };

/** Write the phrases the way they were typed: "open ai" and "Openai" become "OpenAI". */
export function spell(words: Word[], list: string[], like = LIKE): Word[] {
  const wanted = new Map(list.map((p) => [bare(p), p] as const).filter(([b]) => b.length > 1));
  if (!wanted.size) return words;
  const longest = Math.max(...[...wanted.keys()].map((b) => b.length));
  const sounds = list.filter((p) => bare(p).length >= like.letters).map((phrase) => ({ phrase, said: sound(phrase), size: phrase.split(" ").length }));
  /** The phrase that sounds most like the words from here on, where the model wasn't sure. */
  const close = (i: number): { phrase: string; to: number } | null => {
    let best = like.alike;
    let found: { phrase: string; to: number } | null = null;
    const heard = new Map<number, string>();
    const soundOf = (from: number, to: number) => {
      const key = (from - i) * 100 + to - i;
      let text = heard.get(key);
      if (text === undefined) heard.set(key, text = sound(words.slice(from, to + 1).map((w) => w.text).join("")));
      return text;
    };
    for (const { phrase, said, size } of sounds) {
      for (let to = Math.max(i, i + size - 2); to <= Math.min(words.length - 1, i + size); to++) {
        const part = words.slice(i, to + 1);
        if (Math.min(...part.map((w) => w.sure ?? 0)) > like.sure) continue;
        // "Europe and" is not "European" if both are wanted
        if (part.length > 1 && wanted.has(bare(part[0]!.text))) continue;
        // Not over the end of a sentence
        if (part.slice(0, -1).some((w) => /[.!?]$/.test(w.text.trim()))) continue;
        const all = soundOf(i, to);
        // So different in length that it can't be
        if (Math.min(all.length, said.length) <= best * Math.max(all.length, said.length)) continue;
        const score = alike(all, said);
        // A short name in more words than it has must sound the same, as "cast tool" and "Castool"
        if (part.length > size && said.length < 8 && score < 0.92) continue;
        // A small word before a name is not a part of it
        if (score > best && (score >= like.blind || part.every((w) => w.sure !== undefined)) && !(part.length > 1 && alike(soundOf(i + 1, to), said) >= (part.length > size ? score - 0.15 : score))) { best = score; found = { phrase, to }; }
      }
    }
    return found;
  };
  const out: Word[] = [];
  for (let i = 0; i < words.length;) {
    let found: { phrase: string; to: number } | null = null;
    for (let to = i, text = ""; to < Math.min(words.length, i + 6); to++) {
      text += bare(words[to]!.text);
      const own = text.length > 2 && /['’]s\P{L}*$/u.test(words[to]!.text) ? wanted.get(text.slice(0, -1)) : undefined;
      if (own) found = { phrase: own, to };
      if (text.length > longest) break;
      const phrase = wanted.get(text);
      if (phrase) found = { phrase, to };
    }
    found ??= close(i);
    if (!found) { out.push(words[i++]!); continue; }
    const part = words.slice(i, found.to + 1);
    const [head] = /^\s*[^\p{L}\p{N}]*/u.exec(part[0]!.text)!;
    // With the end of "Textora's", unless that was typed
    const [tail] = (/['’]s\p{P}*$/u.test(found.phrase) ? /\p{P}*$/u : /(?:['’]s)?[^\p{L}\p{N}]*$/u).exec(part.at(-1)!.text)!;
    const pieces = found.phrase.split(" ");
    // As many words as were typed, each with its share of the time
    const { start } = part[0]!;
    const { end } = part.at(-1)!;
    const same = pieces.length === part.length;
    const sure = part.every((w) => w.sure !== undefined) ? Math.min(...part.map((w) => w.sure!)) : undefined;
    pieces.forEach((piece, k) => out.push({
      ...part[0]!, ...(sure !== undefined && { sure }),
      text: `${k ? " " : head}${piece}${k === pieces.length - 1 ? tail : ""}`,
      start: same ? part[k]!.start : start + ((end - start) * k) / pieces.length, end: same ? part[k]!.end : start + ((end - start) * (k + 1)) / pieces.length,
    }));
    i = found.to + 1;
  }
  return out;
}
