import type { Moment, SearchResult, Snippet } from "../api";
import type { Saved } from "./store";

/** Finds words in all texts. The same rules as src/textora_engine/search/text.py. */

interface Word { text: string; from: number; to: number; line: number }
interface Phrase { words: string[]; prefix: boolean }

const fold = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f\u00ad\u200b-\u200d]/g, "").toLowerCase();
// Scripts written without spaces between words. Each character counts as a word
const WORD = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|(?:(?![\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])[\p{L}\p{M}\p{N}\u200c\u200d])+/gu;
/** All words of the query have to be said within about this many words. */
const CLOSE = 60;

const wordsIn = (text: string, line = 0): Word[] =>
  [...text.matchAll(WORD)].map((m) => ({ text: fold(m[0]), from: m.index, to: m.index + m[0].length, line }));

function phrasesOf(query: string): Phrase[] {
  return query.split(/["“”„«»]/).flatMap((part, i) => {
    const quoted = i % 2 === 1;
    return (quoted ? [part] : part.split(/\s+/)).map((piece) => {
      const words = wordsIn(piece).map((w) => w.text);
      return { words, prefix: !quoted && (words.at(-1)?.length ?? 0) >= 4 };
    });
  }).filter((p) => p.words.length);
}

const matches = ({ words, prefix }: Phrase, said: Word[], at: number) =>
  words.every((word, i) => {
    const text = said[at + i]?.text;
    return text === word || (prefix && i === words.length - 1 && !!text?.startsWith(word));
  });

/** Whether all words of the query are in a text. */
export function says(text: string, query: string): boolean {
  const said = wordsIn(text);
  return phrasesOf(query).every((phrase) => said.some((_, i) => matches(phrase, said, i)));
}

// Splitting a long text into words takes time, and it only changes when it is edited
const read = new WeakMap<Saved, Word[]>();

function momentsIn(saved: Saved, phrases: Phrase[]): Moment[] {
  let said = read.get(saved);
  if (!said) read.set(saved, (said = saved.lines.flatMap((line, i) => wordsIn(line.text, i))));
  const places = phrases.map((phrase) => said.flatMap((_, i) => (matches(phrase, said, i) ? [i] : [])));
  if (places.some((p) => !p.length)) return [];
  // From the rarest word, look for the others around it
  const rarest = places.reduce((a, b) => (b.length < a.length ? b : a));
  const lines = new Map<number, Set<number>>();
  for (const at of rarest) {
    const near = places.map((p) => p.reduce((best, x) => (Math.abs(x - at) < Math.abs(best - at) ? x : best), Infinity));
    if (near.some((x) => Math.abs(x - at) > CLOSE)) continue;
    const first = said[Math.min(...near)]!.line;
    const marked = lines.get(first) ?? new Set();
    near.forEach((x, i) => { for (let k = 0; k < phrases[i]!.words.length; k++) marked.add(x + k); });
    lines.set(first, marked);
  }
  return [...lines].map(([line, marked]) => {
    const last = Math.min(saved.lines.length - 1, line + 1);
    const snippet: Snippet = [];
    for (let i = line; i <= last; i++) {
      let at = 0;
      const text = saved.lines[i]!.text;
      for (const index of [...marked].sort((a, b) => a - b)) {
        const word = said[index]!;
        if (word.line !== i) continue;
        snippet.push({ text: text.slice(at, word.from), match: false }, { text: text.slice(word.from, word.to), match: true });
        at = word.to;
      }
      snippet.push({ text: text.slice(at) + (i < last ? " " : ""), match: false });
    }
    return { start: saved.lines[line]!.start, snippet: snippet.filter((s) => s.text) };
  }).sort((a, b) => a.start - b.start);
}

export function search(texts: Saved[], query: string, { limit = 20, offset = 0, job_id }: { limit?: number; offset?: number; job_id?: string }): SearchResult {
  const phrases = phrasesOf(query);
  const videos = !phrases.length ? [] : texts.filter((t) => t.lines.length && (!job_id || t.job.id === job_id))
    .map((t) => ({ job: t.job, duration: t.duration, found: momentsIn(t, phrases) }))
    .filter((v) => v.found.length).sort((a, b) => b.found.length - a.found.length);
  return {
    query, truncated: false, video_count: videos.length, moment_count: videos.reduce((n, v) => n + v.found.length, 0),
    videos: videos.slice(offset, offset + limit).map(({ job, duration, found }) => ({
      job, duration, moment_count: found.length, starts: found.map((m) => m.start), moments: job_id ? found : found.slice(0, 3),
    })),
  };
}
