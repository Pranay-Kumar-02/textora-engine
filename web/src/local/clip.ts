import type { Line } from "./lines";
import type { Word } from "./speech.worker";
import { after, cutLines, HIDDEN, hideLines, isIn, mark, TICK, wordsIn, type Loudness, type Part } from "./words";

/** A short clip from a recording: which part, how it looks, and how one picture of it is drawn. The preview and the saved video draw with the same code. */

export const SHAPES = {
  tall: { name: "Tall, 9:16", width: 1080, height: 1920 },
  portrait: { name: "Portrait, 4:5", width: 1080, height: 1350 },
  square: { name: "Square, 1:1", width: 1080, height: 1080 },
  wide: { name: "Wide, 16:9", width: 1920, height: 1080 },
} as const;
export const COLORS = { Yellow: "#ffd451", Green: "#8be59a", Blue: "#7fcdff", White: "#ffffff" } as const;

export interface Look {
  shape: keyof typeof SHAPES;
  /** Fill the shape and lose the sides, or show the whole picture in front of a soft copy of itself. */
  fill: boolean;
  /** Which part of the picture stays when it is filled, from 0 to 1. */
  at: number;
  captions: "words" | "plain" | "none";
  place: "low" | "middle" | "high";
  color: string;
  title: string;
}

/** A few words that are shown together. */
export interface Caption { start: number; end: number; words: Word[] }

const FULL = 28;
const WIDE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
const weigh = (words: Word[]) => words.reduce((n, w) => n + w.text.length * (WIDE.test(w.text) ? 2 : 1), 0);

/** Divide the text into captions that can be read at a glance. */
export function captionsOf(lines: Line[]): Caption[] {
  const groups: Word[][] = [];
  for (const line of lines) {
    let open: Word[] = [];
    const words = wordsIn(line);
    words.forEach((word, i) => {
      const before = open.at(-1);
      if (before && (weigh([...open, word]) > FULL || word.start - before.end > 0.7 || /[.!?…。！？।]["”’)]*$/.test(before.text)
        // A comma is a good place to break, except just before the last word
        || (/[,;:，、]$/.test(before.text) && weigh(open) > FULL / 2 && i < words.length - 1))) { groups.push(open); open = []; }
      open.push(word);
    });
    if (open.length) groups.push(open);
  }
  return groups.map((words, i) => ({
    words, start: words[0]!.start,
    end: Math.max(words[0]!.start + 0.1, Math.min(words.at(-1)!.end + 0.5, groups[i + 1]?.[0]!.start ?? Infinity)),
  }));
}

/** What happens in a clip. outside is everything that is not in it: before, after, and what is cut out between. */
export interface Plan { outside: Part[]; length: number; captions: Caption[] }

export function plan(lines: Line[], [from, to]: Part, cuts: Part[], hidden: Part[]): Plan {
  let outside = cuts.reduce(mark, [] as Part[]);
  if (from > 0) outside = mark(outside, [0, from]);
  const length = after(outside, to);
  outside = mark(outside, [to, Infinity]);
  return { outside, length, captions: captionsOf(cutLines(hideLines(lines, hidden), outside).lines) };
}

/** The moment of the recording that is shown at a time of the clip. */
export const before = (outside: Part[], time: number) => outside.reduce((t, [a, b]) => (a <= t + 1e-9 && b < Infinity ? t + b - a : t), time);

const ENDS = /[.!?…。！？।]["”’')\]]*$/;
/** The word to stop at for a clip of about that many seconds. The end of a sentence close by is better than the exact length. */
export function upTo(words: Word[], from: number, seconds: number, cuts: Part[] = []): number {
  const begin = after(cuts, words[from]!.start);
  const long = (i: number) => after(cuts, words[i]!.end) - begin;
  let best = from;
  let sentence = -1;
  for (let i = from; i < words.length && long(i) <= seconds * 1.35; i++) {
    if (Math.abs(long(i) - seconds) < Math.abs(long(best) - seconds)) best = i;
    if (ENDS.test(words[i]!.text) && long(i) >= seconds * 0.6 && !isIn(cuts, words[i]!) && (sentence < 0 || Math.abs(long(i) - seconds) < Math.abs(long(sentence) - seconds))) sentence = i;
  }
  return sentence < 0 ? best : sentence;
}
/** The end of the sentence before or after a word. */
export function sentenceEnd(words: Word[], from: number, to: number, by: 1 | -1): number {
  for (let i = to + by; i >= from && i < words.length; i += by) if (ENDS.test(words[i]!.text)) return i;
  return by > 0 ? words.length - 1 : to;
}

/** How loud a clip is, as bars from 0 to 1, for recordings without a picture. */
export function barsOf(loudness: Loudness, { outside, length }: Plan, count = 48): number[] {
  const bars = Array.from({ length: count }, (_, i) => {
    const [a, b] = [before(outside, (length * i) / count), before(outside, (length * (i + 1)) / count)];
    let top = 0;
    for (let k = Math.floor(a / TICK); k <= Math.min(b / TICK, loudness.length - 1); k++) top = Math.max(top, loudness[k]!);
    return top;
  });
  const most = Math.max(...bars, 1e-6);
  return bars.map((bar) => Math.sqrt(bar / most));
}

type Pen = CanvasRenderingContext2D;
/** Not an OffscreenCanvas, because older browsers don't have it. */
export const canvasOf = (width: number, height: number) => Object.assign(document.createElement("canvas"), { width, height });

let plain: boolean | null = null;
/** To draw the pictures of a video. Safari can't always read what the graphics chip has drawn, and then the processor has to draw. */
export function filmPen(width: number, height: number): Pen {
  plain ??= (() => {
    const canvas = canvasOf(256, 256);
    canvas.getContext("2d", { alpha: false })!.fillRect(0, 0, 256, 256);
    try { new VideoFrame(canvas, { timestamp: 0 }).close(); return false; } catch { return true; }
  })();
  return canvasOf(width, height).getContext("2d", { alpha: false, willReadFrequently: plain })!;
}
/** One picture of the recording, wherever it comes from. */
export interface Frame { width: number; height: number; draw: (pen: Pen, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => void }
export interface Moment { frame: Frame | null; time: number; plan: Plan; bars: number[] | null }

const FONT = '"Archivo Variable", system-ui, sans-serif';
export const loadFont = () => document.fonts.load(`700 40px ${FONT}`);

const small = new Map<string, Pen>();
/** Chrome draws canvases smaller than this with the processor, and fetching each picture from the graphics chip for that is slow. */
const ROOMY = 256;
const smallPen = (name: string) => {
  const pen = small.get(name) ?? canvasOf(ROOMY, ROOMY).getContext("2d", { alpha: false })!;
  small.set(name, pen);
  pen.imageSmoothingQuality = "high";
  return pen;
};

/** The part of a picture that fills a shape without changing its proportions. */
export function crop(width: number, height: number, W: number, H: number, at: number): [number, number, number, number] {
  const scale = Math.max(W / width, H / height);
  const [w, h] = [W / scale, H / scale];
  return [(width - w) * at, (height - h) * at, w, h];
}

export function drawClip(pen: Pen, look: Look, { frame, time, plan: { captions, length }, bars }: Moment): void {
  const { width: W, height: H } = pen.canvas;
  pen.imageSmoothingQuality = "high";
  pen.fillStyle = "#14191b";
  pen.fillRect(0, 0, W, H);
  if (frame?.width && frame.height) {
    const { width, height } = frame;
    if (look.fill) frame.draw(pen, ...crop(width, height, W, H, look.at), 0, 0, W, H);
    else {
      const scale = Math.min(W / width, H / height);
      const [w, h] = [width * scale, height * scale];
      if (w < W - 2 || h < H - 2) {
        // Safari can't blur on a canvas. Making the picture tiny and large again in steps looks the same
        const [a, b] = [[Math.round(W / 60), Math.round(H / 60)], [Math.round(W / 12), Math.round(H / 12)]] as const;
        const tiny = smallPen("tiny");
        frame.draw(tiny, ...crop(width, height, W, H, 0.5), 0, 0, a[0], a[1]);
        const middle = smallPen("middle");
        middle.drawImage(tiny.canvas, 0, 0, a[0], a[1], 0, 0, b[0], b[1]);
        pen.drawImage(middle.canvas, 0, 0, b[0], b[1], 0, 0, W, H);
        pen.fillStyle = "rgb(12 16 18 / 55%)";
        pen.fillRect(0, 0, W, H);
      }
      frame.draw(pen, 0, 0, width, height, (W - w) / 2, (H - h) / 2, w, h);
    }
  } else if (bars) {
    const [left, wide, tall] = [W * 0.1, W * 0.8, Math.min(H * 0.22, W * 0.4)];
    const step = wide / bars.length;
    bars.forEach((bar, i) => {
      const h = Math.max(step * 0.55, bar * tall);
      pen.fillStyle = (i + 0.5) / bars.length <= time / length ? look.color : "#465156";
      pen.beginPath();
      pen.roundRect(left + i * step + step * 0.225, H * 0.44 - h / 2, step * 0.55, h, step * 0.275);
      pen.fill();
    });
  }
  const size = Math.min(W * 0.075, H * 0.062);
  const title = look.title.trim();
  if (title) {
    const words = title.split(/\s+/).map((text, i) => ({ text: i ? ` ${text}` : text, start: 0, end: 0 }));
    text(pen, words, W, H * (H > W * 1.5 ? 0.13 : 0.1), size * 0.8, () => "#fff");
  }
  const caption = look.captions === "none" ? undefined : captions.findLast((c) => c.start <= time);
  if (!caption || time > caption.end) return;
  const now = caption.words.findLastIndex((w) => w.start <= time);
  // Apps put their buttons and the description over the lowest part of a tall video
  const y = look.place === "middle" ? 0.5 : look.place === "high" ? (title ? 0.27 : 0.18) : H > W * 1.5 ? 0.72 : 0.86;
  text(pen, caption.words, W, H * y, size, (i) => (look.captions === "words" && i === now ? look.color : "#fff"));
}

/** Words in one or two rows around a height. Each is drawn alone, so that it can have its own color. */
function text(pen: Pen, words: Word[], W: number, y: number, size: number, color: (i: number) => string): void {
  const font = () => { pen.font = `700 ${size}px ${FONT}`; };
  font();
  const pieces = words.map((w) => w.text.trim());
  const gaps = words.map((w, i) => (i && /^\s/.test(w.text) ? pen.measureText(" ").width : 0));
  const wide = pieces.map((p) => pen.measureText(p).width);
  const row = (a: number, b: number) => wide.slice(a, b).reduce((n, w, i) => n + w + (i ? gaps[a + i]! : 0), 0);
  let rows: [number, number][] = [[0, pieces.length]];
  const most = W * 0.86;
  if (row(0, pieces.length) > most && pieces.length > 1) {
    const longest = (k: number) => Math.max(row(0, k), row(k, pieces.length));
    let best = 1;
    for (let k = 2; k < pieces.length; k++) if (longest(k) < longest(best)) best = k;
    rows = [[0, best], [best, pieces.length]];
  }
  const shrink = Math.min(1, most / Math.max(...rows.map(([a, b]) => row(a, b))));
  if (shrink < 1) { size *= shrink; font(); }
  const rtl = /[\p{sc=Arabic}\p{sc=Hebrew}]/u.test(pieces.join(""));
  pen.textAlign = "left";
  pen.textBaseline = "middle";
  pen.lineJoin = "round";
  pen.lineWidth = size * 0.2;
  pen.strokeStyle = "rgb(0 0 0 / 88%)";
  pen.direction = rtl ? "rtl" : "ltr";
  const places = rows.flatMap(([a, b], r) => {
    let x = (W - row(a, b) * shrink) / 2;
    return Array.from({ length: b - a }, (_, i) => {
      x += (i ? gaps[a + i]! : 0) * shrink;
      const left = x;
      x += wide[a + i]! * shrink;
      return [rtl ? W - left - wide[a + i]! * shrink : left, y + (r - (rows.length - 1) / 2) * size * 1.2] as const;
    });
  });
  // All outlines first, or one would lie over the word before it
  places.forEach(([x, top], i) => { pen.shadowColor = "rgb(0 0 0 / 45%)"; pen.shadowBlur = size * 0.25; pen.strokeText(pieces[i]!, x, top); });
  pen.shadowColor = "transparent";
  pen.textAlign = "left";
  places.forEach(([x, top], i) => { pen.fillStyle = pieces[i]!.includes(HIDDEN) ? "#000" : color(i); pen.fillText(pieces[i]!, x, top); });
}
