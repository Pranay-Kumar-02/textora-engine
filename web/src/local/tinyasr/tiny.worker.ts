// SPDX-License-Identifier: GPL-3.0-or-later
import { CORES, fetched } from "../download";
import { ourCode, SMALL } from "../known";
import { RATE, readSound } from "../sound";
import type { SpeechEvent } from "../speech.worker";
import { SURE, type Elsewhere, type TinyRequest } from "./ask";
import { doStep, newShared } from "./steps";
import type { Thread } from "./thread";
import plain from "./tinyasr.wasm?url";
import relaxed from "./tinyasr-relaxed.wasm?url";
import threads from "./tinyasr-mt.wasm?url";
import threadsRelaxed from "./tinyasr-mt-relaxed.wasm?url";

/** Finds out which language is spoken, and writes down the languages other than English with TinyASR. The sound never leaves the device. */

// Always the same files, whatever is published there later
const FILES = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models";
/** How many ways to go on are followed at the same time. More are slower and better. */
const BEAM = 4;
const STACK = 1 << 20;

type Pointer = number;
interface Engine {
  memory?: WebAssembly.Memory;
  __tls_size: WebAssembly.Global;
  tinyasr_alloc(bytes: number): Pointer;
  tinyasr_dealloc(at: Pointer, bytes: number): void;
  tinyasr_load(model: Pointer, size: number, voices: Pointer, voicesSize: number, error: Pointer, errorSize: number): Pointer;
  tinyasr_file_new(model: Pointer, language: Pointer, beam: number, error: Pointer, errorSize: number): Pointer;
  tinyasr_file_push(file: Pointer, sound: Pointer, samples: number): void;
  tinyasr_file_finish(file: Pointer): void;
  tinyasr_file_next(file: Pointer): Pointer;
  tinyasr_file_position(file: Pointer): number;
  tinyasr_file_free(file: Pointer): void;
  tinyasr_web_parallel_for(): number;
  tinyasr_web_task(task: number, context: number, i: number): void;
  tinyasr_set_parallel_for(model: Pointer, how: number, user: number, threads: number): void;
  tinylid_load(model: Pointer, size: number): Pointer;
  tinylid_set_vad(finder: Pointer, voices: Pointer, size: number): number;
  tinylid_set_parallel_for(finder: Pointer, how: number, user: number, threads: number): void;
  tinylid_detect(finder: Pointer, sound: Pointer, samples: number, among: Pointer, found: Pointer, foundSize: number, sure: Pointer): number;
}

const post = (event: SpeechEvent) => postMessage(event);
const now = () => performance.now() / 1000;
const code = async (url: string) => new WebAssembly.Module(await (await fetch(url)).arrayBuffer());
/** Newer processors have faster instructions, and not every browser knows them. */
const best = async (fast: string, other: string) => { try { return await code(fast); } catch { return code(other); } };

let memory: WebAssembly.Memory;
let extra = 0;

async function withThreads(): Promise<Engine> {
  const module = await best(threadsRelaxed, threads);
  memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
  const shared = newShared();
  const engine = new WebAssembly.Instance(module, { env: { memory, now, parallel_for: (count: number, task: number, context: number) => doStep(shared, engine.tinyasr_web_task, count, task, context) } }).exports as unknown as Engine;
  const helpers = Array.from({ length: CORES - 1 }, () => new Worker(new URL("./thread.ts", import.meta.url), { type: "module" }));
  try {
    await Promise.all(helpers.map((helper) => new Promise<void>((resolve, reject) => {
      setTimeout(() => reject(new Error("A thread did not start.")), 10_000);
      helper.onerror = () => reject(new Error("A thread did not start."));
      helper.onmessage = () => resolve();
      helper.postMessage({ code: module, memory, shared, stack: engine.tinyasr_alloc(STACK) + STACK, storage: engine.tinyasr_alloc(engine.__tls_size.value as number) } satisfies Thread);
    })));
  } catch (error) {
    helpers.forEach((helper) => helper.terminate());
    throw error;
  }
  extra = helpers.length;
  return engine;
}

async function start(): Promise<Engine> {
  if (CORES > 1) try { return await withThreads(); } catch (error) { console.warn(error); }
  const engine = new WebAssembly.Instance(await best(relaxed, plain), { env: { now } }).exports as unknown as Engine;
  memory = engine.memory!;
  return engine;
}

let engine: Engine;
/** Lend bytes to the engine. They are gone when the work is done. */
function lend<T>(bytes: Uint8Array, work: (at: Pointer, size: number) => T): T {
  const at = engine.tinyasr_alloc(bytes.length);
  new Uint8Array(memory.buffer, at, bytes.length).set(bytes);
  try { return work(at, bytes.length); } finally { engine.tinyasr_dealloc(at, bytes.length); }
}
const lendText = <T>(text: string, work: (at: Pointer) => T) => lend(new TextEncoder().encode(`${text}\0`), work);
const lendSound = <T>(sound: Int16Array, work: (at: Pointer, samples: number) => T) =>
  lend(new Uint8Array(Float32Array.from(sound, (x) => x / 32768).buffer), (at) => work(at, sound.length));
function textAt(at: Pointer): string {
  const all = new Uint8Array(memory.buffer);
  return new TextDecoder().decode(all.slice(at, all.indexOf(0, at)));
}

async function get(names: string[], bytes: number): Promise<Uint8Array[]> {
  const got = names.map(() => 0);
  return Promise.all(names.map(async (name, i) => {
    const file = await fetched(`${FILES}/${name}.gz`, (count) => { got[i] = count; post({ type: "model", done: Math.min(1, got.reduce((a, b) => a + b, 0) / bytes) }); });
    return new Uint8Array(await new Response(new Blob([file]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  }));
}

let voices: Uint8Array | null = null;
let finder: Pointer = 0;
let model: { file: string; at: Pointer } | null = null;

/** Which language is spoken, from the first minute. */
async function find(sound: Int16Array): Promise<{ language: string | null; sure: number }> {
  if (!finder) {
    const [languages, hears] = await get(["tinylid.bin", "silero_vad.onnx"], 5_815_000);
    voices = hears!;
    finder = lend(languages!, (at, size) => engine.tinylid_load(at, size));
    if (!finder) throw new Error("The language finder can't be opened.");
    lend(voices, (at, size) => engine.tinylid_set_vad(finder, at, size));
    if (extra) engine.tinylid_set_parallel_for(finder, engine.tinyasr_web_parallel_for(), 0, extra + 1);
  }
  return lend(new Uint8Array(36), (at) => {
    const found = lendSound(sound.subarray(0, 60 * RATE), (from, samples) => engine.tinylid_detect(finder, from, samples, 0, at, 32, at + 32));
    return found === 1 ? { language: ourCode(textAt(at)), sure: new Float32Array(memory.buffer, at + 32, 1)[0]! } : { language: null, sure: 0 };
  });
}

async function open(file: string): Promise<Pointer> {
  // One language after another is rare, and starting again with an empty memory is simplest
  if (model?.file === file) return model.at;
  const [parts, hears] = await Promise.all([get([`${file}.tzf`], 35_500_000), voices ?? get(["silero_vad.onnx"], 1_937_000).then(([v]) => v!)]);
  voices = hears;
  const at = lend(new Uint8Array(512), (error) => lend(parts[0]!, (bytes, size) => lend(hears, (v, vSize) => {
    const opened = engine.tinyasr_load(bytes, size, v, vSize, error, 512);
    if (!opened) throw new Error(textAt(error) || "The speech model can't be opened.");
    return opened;
  })));
  if (extra) engine.tinyasr_set_parallel_for(at, engine.tinyasr_web_parallel_for(), 0, extra + 1);
  model = { file, at };
  return at;
}

function write(at: Pointer, called: string, sound: Int16Array, language: string): void {
  const work = lend(new Uint8Array(512), (error) => lendText(called, (name) => {
    const begun = engine.tinyasr_file_new(at, name, BEAM, error, 512);
    if (!begun) throw new Error(textAt(error) || "The speech model can't start.");
    return begun;
  }));
  const tell = () => {
    for (let next; (next = engine.tinyasr_file_next(work));) {
      const words = JSON.parse(textAt(next)) as { text: string; start: number; end: number; join?: boolean }[];
      post({ type: "words", words: words.map(({ text, start, end, join }) => ({ text: join ? text : ` ${text}`, start, end })), done: Math.min(1, engine.tinyasr_file_position(work) * RATE / sound.length), language });
    }
  };
  for (let from = 0; from < sound.length; from += 5 * RATE) {
    lendSound(sound.subarray(from, from + 5 * RATE), (part, samples) => engine.tinyasr_file_push(work, part, samples));
    tell();
  }
  engine.tinyasr_file_finish(work);
  tell();
  engine.tinyasr_file_free(work);
}

self.onmessage = async ({ data }: MessageEvent<TinyRequest>) => {
  let reason: "sound" | "model" | "speech" = "sound";
  try {
    const sound = data.sound instanceof Blob ? await readSound(data.sound, (done) => post({ type: "sound", done })) : data.sound;
    reason = "model";
    engine ??= await start();
    let { language } = data;
    if (!language) {
      const found = await find(sound);
      if (!found.language || found.sure < SURE || !SMALL.has(found.language) || data.leave?.includes(found.language)) return postMessage({ type: "elsewhere", ...found, sound } satisfies Elsewhere, { transfer: [sound.buffer] });
      language = found.language;
    }
    const { file, called } = SMALL.get(language)!;
    const at = await open(file);
    reason = "speech";
    write(at, called, sound, language);
    post({ type: "done", duration: sound.length / RATE, language });
  } catch (error) {
    console.error(error);
    post({ type: "error", reason, message: error instanceof Error ? error.message : String(error) });
  }
};
