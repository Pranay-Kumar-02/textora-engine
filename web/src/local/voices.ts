/**
 * Says who speaks when. The same method, models and numbers as in the installed version, where they are explained and
 * measured (src/textora_engine/diarization/voices.py): one model follows up to eight voices, a second one compares short
 * clips of each voice, and a voice that turns out to be several people is split.
 *
 * The memory of voices follows nemotron-diarization.cc of sherpa-onnx, Copyright (c) 2026 Xiaomi Corporation and
 * Pingfeng Luo, Apache License 2.0 (see LICENSE-sherpa-onnx.txt in that folder), rewritten in TypeScript.
 */

const RATE = 16000;
const HOP = 160;
export const STEPS = RATE / HOP;
export const VOICES = 8;
export const WIDTH = 512;
export const TONES = 128;
export const BANDS = 80;
const BLOCK = 8;
const KEPT = 340;
const AHEAD = 40;
const RECENT = 40;
const REMEMBERED = 264;
const FORGET_AT_ONCE = 300;
const FFT = 512;

const CLIP_SECONDS = 4;
const MIN_CLIP_SECONDS = 2;
const CLIP_EVERY_SECONDS = 8;
const MAX_CLIPS = 400;
const SAME_VOICE_DISTANCE = 0.45;
const MIN_CLIPS_OF_A_PERSON = 4;
const MIN_SHARE_OF_A_PERSON = 0.1;

/** The two models. Matrices are lists of rows in one array. */
export interface Models {
  turns(sound: { features: Float32Array; frames: number; context: Float32Array; heard: number }): Promise<{ logits: Float32Array; embeds: Float32Array; silence: Float32Array }>;
  voice(bands: Float32Array, frames: number): Promise<Float32Array>;
}

/** Which person speaks in each step of 10 ms: a column of zeros and ones for each. */
export type Speaking = Uint8Array[];

// From sound to spectrum

const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT));
const REVERSED = Uint16Array.from({ length: FFT }, (_, i) => {
  let reversed = 0;
  for (let bit = 1; bit < FFT; bit <<= 1) reversed = (reversed << 1) | (i & bit ? 1 : 0);
  return reversed;
});
const re = new Float64Array(FFT);
const im = new Float64Array(FFT);
const power = new Float64Array(FFT / 2 + 1);

/** Fill power with the strength of each tone in a frame of 512 samples. */
function spectrum(frame: Float64Array): void {
  for (let i = 0; i < FFT; i++) re[i] = frame[REVERSED[i]!]!;
  im.fill(0);
  for (let size = 2; size <= FFT; size *= 2) {
    const half = size / 2;
    const stride = FFT / size;
    for (let from = 0; from < FFT; from += size) {
      for (let k = 0; k < half; k++) {
        const a = from + k;
        const b = a + half;
        const c = COS[k * stride]!;
        const s = SIN[k * stride]!;
        const x = re[b]! * c - im[b]! * s;
        const y = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a]! += x;
        im[a]! += y;
      }
    }
  }
  for (let i = 0; i < power.length; i++) power[i] = re[i]! ** 2 + im[i]! ** 2;
}

interface Filter { from: number; weights: Float64Array }
/** Triangles over the tones, between the given edges. */
function triangles(edges: number[], tones: number[], height: (left: number, right: number) => number): Filter[] {
  return edges.slice(2).map((right, i) => {
    const [left, top] = [edges[i]!, edges[i + 1]!];
    const all = tones.map((t) => Math.max(0, Math.min((t - left) / (top - left), (right - t) / (right - top))) * height(left, right));
    const from = Math.max(0, all.findIndex((w) => w > 0));
    return { from, weights: Float64Array.from(all.slice(from, all.findLastIndex((w) => w > 0) + 1)) };
  });
}
const spread = (from: number, to: number, count: number) => Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
const HERTZ = Array.from({ length: FFT / 2 + 1 }, (_, i) => (i * RATE) / FFT);
const strength = ({ from, weights }: Filter) => weights.reduce((sum, w, i) => sum + w * power[from + i]!, 0);

// The scale of the first model: even steps up to 1000 Hz, then even ratios
const RATIO = Math.log(6.4) / 27;
const slaney = (hz: number) => (hz < 1000 ? (hz * 3) / 200 : 15 + Math.log(hz / 1000) / RATIO);
const TURN_FILTERS = triangles(spread(0, slaney(RATE / 2), TONES + 2).map((m) => (m < 15 ? (m * 200) / 3 : 1000 * Math.exp((m - 15) * RATIO))), HERTZ, (left, right) => 2 / (right - left));
const HANN = Float64Array.from({ length: 400 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399));

// The scale of the second model, as in Kaldi
const kaldi = (hz: number) => 1127 * Math.log(1 + hz / 700);
const VOICE_FILTERS = triangles(spread(kaldi(20), kaldi(RATE / 2), BANDS + 2), HERTZ.slice(0, -1).map(kaldi), () => 1);
const HAMMING = Float64Array.from({ length: 400 }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / 399));

/** What the first model hears, from a sample on. After the sound there is silence. */
function turnFeatures(sound: Int16Array, start: number, end: number, steps: number, frames: number): Float32Array {
  const features = new Float32Array(frames * TONES);
  const frame = new Float64Array(FFT);
  const at = (i: number) => (i < 0 || i >= end ? 0 : sound[i]! / 32768);
  for (let t = 0; t < steps; t++) {
    const first = start - FFT / 2 + t * HOP;
    frame.fill(0);
    for (let i = 0; i < 400; i++) {
      const sample = first + 56 + i;
      if (sample < end) frame[56 + i] = (at(sample) - 0.97 * at(sample - 1)) * HANN[i]!;
    }
    spectrum(frame);
    TURN_FILTERS.forEach((filter, i) => { features[t * TONES + i] = Math.log(strength(filter) + 2 ** -24); });
  }
  return features;
}

/** What the second model hears, without its average. */
function voiceBands(clip: Int16Array): { bands: Float32Array; frames: number } {
  const frames = Math.floor((clip.length - 400) / HOP) + 1;
  const bands = new Float32Array(frames * BANDS);
  const frame = new Float64Array(FFT);
  for (let t = 0; t < frames; t++) {
    const part = clip.subarray(t * HOP, t * HOP + 400);
    let mean = 0;
    for (const x of part) mean += x / 400;
    for (let i = 0; i < 400; i++) frame[i] = (i ? part[i]! - mean - 0.97 * (part[i - 1]! - mean) : (part[0]! - mean) * 0.03) * HAMMING[i]!;
    spectrum(frame);
    VOICE_FILTERS.forEach((filter, i) => { bands[t * BANDS + i] = Math.log(Math.max(strength(filter), 1.19e-7)); });
  }
  for (let i = 0; i < BANDS; i++) {
    let mean = 0;
    for (let t = 0; t < frames; t++) mean += bands[t * BANDS + i]! / frames;
    for (let t = 0; t < frames; t++) bands[t * BANDS + i]! -= mean;
  }
  return { bands, frames };
}

// Following the voices

const probability = (logit: number) => 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, logit))));
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
/** Places of the highest values first. Equal ones stay in order. */
const highest = (values: ArrayLike<number>) => range(values.length).sort((a, b) => (values[a] === values[b] ? a - b : values[b]! > values[a]! ? 1 : -1));

/** What the model has to remember, so that a voice keeps its number through the whole recording. */
class VoiceMemory {
  features = new Float32Array(0);
  private old = 0;
  private probabilities: Float64Array[] = [];

  add(features: Float32Array, logits: Float32Array, silence: Float32Array): void {
    const end = this.features.length / WIDTH + KEPT;
    const waiting = end - this.old;
    if (waiting <= RECENT) return void (this.features = features.slice(0, end * WIDTH));
    const candidates = this.old + Math.min(waiting, Math.max(FORGET_AT_ONCE, waiting - RECENT));
    if (candidates <= REMEMBERED) {
      this.features = features.slice(0, end * WIDTH);
      this.old = candidates;
      return;
    }
    const all = [...this.probabilities];
    for (let block = all.length; block < candidates; block++) {
      const row = new Float64Array(VOICES);
      for (let i = 0; i < BLOCK * VOICES; i++) row[i % VOICES]! += probability(logits[block * BLOCK * VOICES + i]!) / BLOCK;
      all.push(row);
    }
    const chosen = mostTelling(all);
    const next = new Float32Array((chosen.length + end - candidates) * WIDTH);
    chosen.forEach((at, i) => next.set(at === candidates ? silence : features.subarray(at * WIDTH, (at + 1) * WIDTH), i * WIDTH));
    next.set(features.subarray(candidates * WIDTH, end * WIDTH), chosen.length * WIDTH);
    this.features = next;
    this.probabilities = chosen.map((at) => all[at] ?? new Float64Array(VOICES));
    this.old = REMEMBERED;
  }
}

/** Choose the moments to remember: for each voice those where it is clearest and alone, and one of silence. */
function mostTelling(probabilities: Float64Array[]): number[] {
  const count = probabilities.length;
  const each = REMEMBERED / VOICES - 1;
  const quiet = probabilities.map((row) => Array.from(row, (p) => Math.log(Math.max(0.25, 1 - p))));
  const together = quiet.map((row) => row.reduce((a, b) => a + b, 0));
  // The last column stands for silence, and is always chosen
  const table = new Float64Array(VOICES * (count + 1)).fill(Infinity);
  for (let voice = 0; voice < VOICES; voice++) {
    const score = probabilities.map((row, t) => (row[voice]! > 0.5 ? Math.log(Math.max(row[voice]!, 1e-9)) - quiet[t]![voice]! + together[t]! + Math.LN2 : -Infinity));
    const few = score.filter((s) => s > 0).length < each / 2;
    for (let t = 0; t < count; t++) score[t] = !few && score[t]! <= 0 ? -Infinity : score[t]! + (t >= REMEMBERED ? 0.05 : 0);
    highest(score).slice(0, (each * 3) / 2).forEach((t, rank) => { score[t]! += Math.LN2 * (rank < (each * 3) / 4 ? 3 : 1); });
    table.set(score, voice * (count + 1));
  }
  const order = highest(table).slice(0, REMEMBERED).map((i) => (table[i] === -Infinity ? table.length : i)).sort((a, b) => a - b);
  return order.map((i) => (i === table.length ? count : i % (count + 1)));
}

async function follow(sound: Int16Array, models: Models, onProgress: (done: number) => void): Promise<Speaking> {
  const memory = new VoiceMemory();
  const speaking: Speaking = range(VOICES).map(() => new Uint8Array(Math.floor(sound.length / HOP)));
  const most = ((KEPT + AHEAD) * BLOCK - 1) * HOP + 200;
  for (let at = 0, done = 0; sound.length - at >= HOP;) {
    onProgress(at / sound.length);
    const heard = Math.min(sound.length - at, most);
    const steps = Math.floor(heard / HOP);
    const frames = Math.ceil(Math.min((KEPT + AHEAD) * BLOCK, steps + 1) / BLOCK) * BLOCK;
    const kept = Math.min(KEPT * BLOCK, steps);
    const { logits, embeds, silence } = await models.turns({ features: turnFeatures(sound, at, at + heard, steps, frames), frames, context: memory.features, heard: Math.ceil(steps / BLOCK) });
    const before = (memory.features.length / WIDTH) * BLOCK;
    for (let t = 0; t < kept; t++) for (let v = 0; v < VOICES; v++) if (logits[(before + t) * VOICES + v]! > 0) speaking[v]![done + t] = 1;
    done += kept;
    if (steps > kept) {
      const all = new Float32Array(memory.features.length + embeds.length);
      all.set(memory.features);
      all.set(embeds, memory.features.length);
      memory.add(all, logits, silence);
    }
    at += kept * HOP;
  }
  return speaking;
}

// Telling people apart

type Stretch = [first: number, after: number];
/** Where a column is one. Pauses up to a length don't end a stretch. */
function stretches(column: ArrayLike<number>, longestPause = 0): Stretch[] {
  const found: Stretch[] = [];
  for (let i = 0; i < column.length; i++) {
    if (!column[i]) continue;
    const last = found.at(-1);
    if (last && i - last[1] <= longestPause) last[1] = i + 1;
    else found.push([i, i + 1]);
  }
  return found;
}

/** Short clips in which only this voice speaks, in seconds. */
function clipsOf(speaking: Speaking, voice: number): [number, number][] {
  const alone = speaking[voice]!.map((on, t) => (on && speaking.every((column, v) => v === voice || !column[t]) ? 1 : 0));
  const clips: [number, number][] = [];
  for (const [first, after] of stretches(alone, 30)) {
    const end = after / STEPS;
    for (let start = first / STEPS; end - start >= MIN_CLIP_SECONDS; start += CLIP_EVERY_SECONDS) {
      if (!clips.length || start - clips.at(-1)![1] >= CLIP_EVERY_SECONDS) clips.push([start, Math.min(end, start + CLIP_SECONDS)]);
    }
  }
  return clips.length > MAX_CLIPS ? spread(0, clips.length - 1, MAX_CLIPS).map((i) => clips[Math.floor(i)]!) : clips;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!; return sum; };
const counts = (numbers: ArrayLike<number>) => { const found: number[] = []; for (let i = 0; i < numbers.length; i++) found[numbers[i]!] = (found[numbers[i]!] ?? 0) + 1; return found; };

/** A number for the person in each clip. One person, unless several clearly different voices speak a lot. */
export function groupVoices(prints: Float32Array[]): number[] {
  const one = prints.map(() => 0);
  if (prints.length < 2 * MIN_CLIPS_OF_A_PERSON) return one;
  const groups = joinClosest(prints.map((a) => Float64Array.from(prints, (b) => 1 - dot(a, b))));
  const least = Math.max(MIN_CLIPS_OF_A_PERSON, MIN_SHARE_OF_A_PERSON * prints.length);
  const people = counts(groups).flatMap((size, group) => (size >= least ? [group] : []));
  if (people.length < 2) return one;
  const centers = people.map((person) => {
    const center = new Float64Array(prints[0]!.length);
    prints.forEach((print, i) => { if (groups[i] === person) print.forEach((x, k) => { center[k]! += x; }); });
    const length = Math.sqrt(dot(center, center));
    return center.map((x) => x / length);
  });
  return prints.map((print) => highest(centers.map((center) => dot(print, center)))[0]!);
}

/** Join the two closest groups again and again, by their average distance, until all are too far apart. */
function joinClosest(distances: Float64Array[]): number[] {
  const count = distances.length;
  distances.forEach((row, i) => { row[i] = Infinity; });
  const groups = range(count);
  const sizes = groups.map(() => 1);
  for (;;) {
    let [a, b, closest] = [0, 0, Infinity];
    for (let i = 0; i < count; i++) for (let k = i + 1; k < count; k++) if (distances[i]![k]! < closest) [a, b, closest] = [i, k, distances[i]![k]!];
    if (closest > SAME_VOICE_DISTANCE) break;
    for (let i = 0; i < count; i++) {
      const joined = i === a ? Infinity : (distances[a]![i]! * sizes[a]! + distances[b]![i]! * sizes[b]!) / (sizes[a]! + sizes[b]!);
      distances[a]![i] = distances[i]![a] = joined;
    }
    for (let i = 0; i < count; i++) distances[b]![i] = distances[i]![b] = Infinity;
    sizes[a]! += sizes[b]!;
    groups.forEach((group, i) => { if (group === b) groups[i] = a; });
  }
  const names = [...new Set(groups)].sort((x, y) => x - y);
  return groups.map((group) => names.indexOf(group));
}

interface Print { voice: number; at: number; vector: Float32Array }

/** Give each person their own column. The prints of a voice are in order of time. */
export function splitMixedVoices(speaking: Speaking, prints: Print[]): Speaking {
  return speaking.flatMap((column, voice) => {
    const own = prints.filter((p) => p.voice === voice);
    const people = groupVoices(own.map((p) => p.vector));
    const count = Math.max(0, ...people) + 1;
    if (count === 1) return [column];
    // Each moment belongs to the person of the closest clip
    const who = new Uint8Array(column.length);
    for (let t = 0, nearest = 0; t < who.length; t++) {
      const middle = (t + 0.5) / STEPS;
      while (nearest + 1 < own.length && Math.abs(own[nearest + 1]!.at - middle) < Math.abs(own[nearest]!.at - middle)) nearest++;
      who[t] = people[nearest]!;
    }
    for (const [first, after] of stretches(column, 30)) {
      if (after - first < 12 * STEPS) who.fill(highest(Array.from({ length: count }, (_, p) => counts(who.subarray(first, after))[p] ?? 0))[0]!, first, after);
    }
    return range(count).map((person) => column.map((on, t) => (on && who[t] === person ? 1 : 0)));
  });
}

export async function listenForVoices(sound: Int16Array, models: Models, onProgress: (done: number) => void): Promise<Speaking> {
  const speaking = await follow(sound, models, (done) => onProgress(done * 0.7));
  const clips = speaking.flatMap((_, voice) => clipsOf(speaking, voice).map(([start, end]) => ({ voice, start, end })));
  const prints: Print[] = [];
  for (const [i, { voice, start, end }] of clips.entries()) {
    onProgress(0.7 + (0.3 * i) / clips.length);
    const clip = new Int16Array(Math.trunc(end * RATE) - Math.trunc(start * RATE));
    clip.set(sound.subarray(Math.trunc(start * RATE), Math.trunc(end * RATE)));
    const { bands, frames } = voiceBands(clip);
    const vector = await models.voice(bands, frames);
    const length = Math.max(1e-9, Math.sqrt(dot(vector, vector)));
    prints.push({ voice, at: (start + end) / 2, vector: vector.map((x) => x / length) });
  }
  return splitMixedVoices(speaking, prints);
}

/** For each line the person who speaks most in it, or null. Numbers go by first appearance. */
export function whoSays(lines: { start: number; end: number }[], speaking: Speaking): (number | null)[] {
  const numbers = new Map<number, number>();
  return lines.map(({ start, end }) => {
    const from = Math.trunc(start * STEPS);
    const time = speaking.map((column) => column.subarray(from, Math.max(from + 1, Math.trunc(end * STEPS))).reduce((a, b) => a + b, 0));
    const person = highest(time)[0];
    if (person === undefined || !time[person]) return null;
    if (!numbers.has(person)) numbers.set(person, numbers.size);
    return numbers.get(person)!;
  });
}
