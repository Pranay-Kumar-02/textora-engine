import type { Word } from "./speech.worker";

/** Looks for details that people may not want to share. It only suggests: somebody has to look at each one. */

export interface Found { from: number; to: number; kind: "Number" | "Card number" | "Email" | "Link" | "Name"; text: string }

// How digits are said, in the languages that speech models tend to spell out
const DIGITS = new Set(("zero oh one two three four five six seven eight nine double triple "
  + "null eins zwei zwo drei vier fünf sechs sieben acht neun zéro un deux trois quatre cinq sept huit neuf "
  + "cero uno dos tres cuatro cinco seis siete ocho nueve um dois três quatro sete oito nove due tre quattro sei otto "
  + "शून्य एक दो तीन चार पांच पाँच छह छः सात आठ नौ डबल సున్నా ఒకటి రెండు మూడు నాలుగు ఐదు ఆరు ఏడు ఎనిమిది తొమ్మిది డబుల్").split(" "));
const TENS = new Set("ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety".split(" "));
/** Shorter than this it is a year, a price or a time more often than a phone number. */
const FEWEST = 6;
const DOMAINS = "com|org|net|edu|gov|io|co|in|de|fr|es|it|uk|us|ai|app|dev|info|me";

const bare = (text: string) => text.toLowerCase().normalize("NFKC").replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
const plain = (text: string) => bare(text).normalize("NFD").replace(/\p{sc=Latin}\p{M}+/gu, (c) => c[0]!).normalize("NFC").replace(/['’]s$/, "");

/** How many digits a word stands for. 0 when it is not a part of a long number. */
function digits(text: string): number {
  const word = bare(text);
  if (DIGITS.has(word)) return 1;
  if (TENS.has(word) || /^(?:twen|thir|for|fif|six|seven|eigh|nine)ty-\p{L}+$/u.test(word)) return 2;
  // Money, amounts, dates and times are written with other signs
  if (/[$€£₹%]/.test(text) || /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(word) || /\d[:/]\d/.test(word)) return 0;
  return /^[\d\s().+-]+$/.test(word) ? word.replace(/\D/g, "").length : 0;
}

/** The check digit that every card number has. */
export function isCard(number: string): boolean {
  if (!/^\d{13,19}$/.test(number)) return false;
  return [...number].reverse().reduce((sum, d, i) => { const n = Number(d) * (i % 2 ? 2 : 1); return sum + (n > 9 ? n - 9 : n); }, 0) % 10 === 0;
}

/** How many letters have to change to make one word the other. Stops counting after the limit. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let k = 1; k <= b.length; k++) next[k] = Math.min(row[k]! + 1, next[k - 1]! + 1, row[k - 1]! + (a[i - 1] === b[k - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
/** Speech models often write a name a little differently each time. */
const alike = (said: string, name: string) => { const most = name.length >= 8 ? 2 : name.length >= 5 ? 1 : 0; return said === name || (most > 0 && distance(said, name, most) <= most); };

export function findPrivate(words: Word[], names: string[]): Found[] {
  const found: Found[] = [];
  const taken = new Set<number>();
  const add = (from: number, to: number, kind: Found["kind"]) => {
    for (let i = from; i <= to; i++) if (taken.has(i)) return;
    for (let i = from; i <= to; i++) taken.add(i);
    found.push({ from, to, kind, text: words.slice(from, to + 1).map((w) => w.text).join("").trim() });
  };

  words.forEach(({ text }, i) => {
    const word = text.trim();
    if (/[^\s@]+@[^\s@]+\.\p{L}{2,}/u.test(word)) add(i, i, "Email");
    else if (/^(?:https?:\/\/|www\.)\S+/i.test(word)) add(i, i, "Link");
    // "john dot smith at gmail dot com"
    const [at, dot, end] = [bare(word), bare(words[i + 2]?.text ?? ""), bare(words[i + 3]?.text ?? "")];
    const together = at === "at" && new RegExp(`^[\\p{L}\\p{N}-]+\\.(?:${DOMAINS})$`, "u").test(bare(words[i + 1]?.text ?? ""));
    // "john at gmail. com"
    const apart = at === "at" && /[\p{L}\p{N}]\.$/u.test(words[i + 1]?.text ?? "") && new RegExp(`^(?:${DOMAINS})$`).test(dot) && !/^(?:in|it|me|us|co|is|de|es)$/.test(dot);
    if (i > 0 && (together || apart || (at === "at" && dot === "dot" && new RegExp(`^(?:${DOMAINS})$`).test(end)))) {
      let from = i - 1;
      while (from >= 2 && /^(?:dot|underscore|dash|hyphen)$/.test(bare(words[from - 1]!.text))) from -= 2;
      let to = together ? i + 1 : apart ? i + 2 : i + 3;
      while (!together && !apart && bare(words[to + 1]?.text ?? "") === "dot" && words[to + 2]) to += 2;
      add(from, to, "Email");
    }
  });

  for (let i = 0; i < words.length; i++) {
    let count = digits(words[i]!.text);
    if (!count || /^(?:un|um|one|uno|due|sei|oh|एक|दो)$/.test(bare(words[i]!.text)) && !digits(words[i + 1]?.text ?? "")) continue;
    let to = i;
    // A sentence that ends ends the number too
    while (to + 1 < words.length && digits(words[to + 1]!.text) && !/[.!?।]$/.test(words[to]!.text)) count += digits(words[++to]!.text);
    const number = words.slice(i, to + 1).map((w) => w.text).join("").replace(/\D/g, "");
    if (count >= FEWEST) add(i, to, isCard(number) ? "Card number" : "Number");
    i = to;
  }

  for (const name of names.map((n) => n.split(/\s+/).map(plain).filter(Boolean)).filter((n) => n.length))
    for (let i = 0; i + name.length <= words.length; i++) if (name.every((part, k) => alike(plain(words[i + k]!.text), part))) add(i, i + name.length - 1, "Name");
  return found.sort((a, b) => a.from - b.from);
}

const COMMON = new Set(("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december english i i'm i'll i've i'd ok "
  + "a an the this that these those you he she it we they my your his her our their and but or so if then because when where what who why how yes no not okay well now there here in on at to for with of as by from "
  + "do did does can could would will should have has had is are was were let please thank thanks hello hi good").split(" "));
/** Words with a capital letter inside sentences are mostly names. In German every noun has one. */
export function maybeNames(words: Word[], language: string): string[] {
  if (language === "de") return [];
  const count = new Map<string, number>();
  const small = new Set(words.map((w) => w.text.trim()).filter((w) => /^\p{Ll}/u.test(w)).map((w) => bare(w)));
  words.forEach(({ text, start }, i) => {
    const before = words[i - 1]?.text;
    // After a rest a new sentence may begin, also when the model wrote no full stop
    if (before && start - words[i - 1]!.end > 0.6) return;
    const word = text.trim().replace(/^[^\p{L}]+|[^\p{L}\p{M}]+$/gu, "").replace(/['’]s$/, "");
    if (!before || /[.!?…:"”]$/.test(before) || !/^\p{Lu}[\p{L}\p{M}'’-]+$/u.test(word) || COMMON.has(word.toLowerCase().replace("’", "'")) || small.has(word.toLowerCase())) return;
    count.set(word, (count.get(word) ?? 0) + 1);
  });
  return [...count].sort((a, b) => b[1] - a[1]).map(([word]) => word).slice(0, 12);
}
