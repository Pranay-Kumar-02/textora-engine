import * as ort from "onnxruntime-web/wasm";
import { CORES, fetched } from "./download";
import type { EarsAnswer, EarsRequest } from "./ears.worker";
import { hear, readVocabulary, write, type Ears, type Impression, type Parakeet } from "./parakeet";
import { keepRoom } from "./room";
import { cutSound, RATE, readSound } from "./sound";
import type { SpeechEvent } from "./speech.worker";
import type { Elsewhere } from "./tinyasr/ask";

keepRoom(2 ** 30);

/** Turns speech in 25 languages into text with a large model on the graphics chip. The sound never leaves the device. */

/** "open" only gets the model ready. */
export type StrongRequest = { sound: Blob | Int16Array; language: string; phrases: string[] } | "open";

// Parakeet TDT 0.6B v3 by NVIDIA, trained further by Moondream and made small by Olicorne (all CC BY 4.0). Always the same files, whatever is published there later
const FILES = "https://huggingface.co/Olicorne/parakeet-tdt-0.6b-v3-ultra-onnx/resolve/1024c48eabd5238be40858ec784ddd2c67ab0a5a";
const BYTES = 401_560_000;
const LONGEST = 20;

const post = (event: SpeechEvent) => postMessage(event);

/** Open the ears in their own worker. */
async function openEars(model: Uint8Array): Promise<Ears> {
  const worker = new Worker(new URL("./ears.worker.ts", import.meta.url), { type: "module" });
  const waiting = new Map<number, { resolve: (answer: EarsAnswer) => void; reject: (error: Error) => void }>();
  const fail = (id: number, message: string) => { waiting.get(id)?.reject(new Error(message)); waiting.delete(id); };
  worker.onerror = (e) => [...waiting.keys()].forEach((id) => fail(id, e.message || "The graphics chip stopped."));
  worker.onmessage = ({ data }: MessageEvent<EarsAnswer>) => {
    if (data.error !== undefined) return fail(data.id, data.error);
    waiting.get(data.id)?.resolve(data);
    waiting.delete(data.id);
  };
  const ask = (id: number, request: EarsRequest, transfer: ArrayBuffer) => new Promise<EarsAnswer>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage(request, [transfer]);
  });
  await ask(0, model, model.buffer as ArrayBuffer).catch((error: Error) => { worker.terminate(); throw Object.assign(error, { graphics: true }); });
  let id = 0;
  return async (features, length) => {
    // A copy, because the engine keeps the original in its own memory
    const data = features.data.slice();
    id++;
    return (await ask(id, { id, features: { data, dims: features.dims }, length }, data.buffer)).heard!;
  };
}

async function load(): Promise<Parakeet> {
  // Only the ears are on the graphics chip. The other parts are small, and as fast on the processor
  ort.env.wasm.numThreads = Math.min(4, CORES);
  const got = [0, 0];
  const count = (i: number) => (bytes: number) => { got[i] = bytes; post({ type: "model", done: Math.min(1, (got[0]! + got[1]!) / BYTES) }); };
  const [bands, mouth, vocabulary, ears] = await Promise.all([
    fetched(`${FILES}/nemo128.onnx`).then((model) => ort.InferenceSession.create(model)),
    fetched(`${FILES}/int8/decoder_joint-model.int8.onnx`, count(0)).then((model) => ort.InferenceSession.create(model)),
    readVocabulary(`${FILES}/vocab.txt`),
    fetched(`${FILES}/w4a8/encoder-model.w4a8.onnx`, count(1)).then(openEars),
  ]);
  return { vocabulary, bands, mouth, ears, layers: 2, Tensor: ort.Tensor };
}

let loaded: Promise<Parakeet> | null = null;

// The threads of the engine open this file too, under their own name
if (!self.name.startsWith("em-pthread")) self.onmessage = async ({ data }: MessageEvent<StrongRequest>) => {
  let reason: "sound" | "model" | "speech" = "model";
  let sound: Int16Array | null = null;
  try {
    loaded ??= load();
    loaded.catch(() => { loaded = null; });
    if (data === "open") return void await loaded;
    reason = "sound";
    sound = data.sound instanceof Blob ? await readSound(data.sound, (done) => post({ type: "sound", done })) : data.sound;
    reason = "model";
    const models = await loaded;
    reason = "speech";
    const pieces = cutSound(sound, LONGEST);
    // The graphics chip listens to the next piece while the processor writes down this one
    const listen = (i: number): Promise<Impression> | null => {
      const piece = pieces[i];
      if (!piece) return null;
      const heard = hear(models, sound!, ...piece);
      heard.catch(() => undefined);
      return heard;
    };
    let next = listen(0);
    for (let i = 0; next; i++) {
      const heard: Impression = await next;
      next = listen(i + 1);
      const { words } = await write(models, heard, data.phrases);
      post({ type: "words", words, done: pieces[i]![1] / sound.length, language: data.language });
    }
    post({ type: "done", duration: sound.length / RATE, language: data.language });
  } catch (error) {
    console.error(error);
    if (data === "open") return;
    // Some graphics chips are too small for it. Another model can still do the work
    if (sound && (error as { graphics?: boolean }).graphics) return postMessage({ type: "elsewhere", language: data.language, sure: 1, sound } satisfies Elsewhere, { transfer: [sound.buffer] });
    post({ type: "error", reason, message: error instanceof Error ? error.message : String(error) });
  }
};
