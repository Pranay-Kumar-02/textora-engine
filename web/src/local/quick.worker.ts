import * as ort from "onnxruntime-web/wasm";
import { CORES, fetched } from "./download";
import { earsOf, hear, readVocabulary, write, type Parakeet } from "./parakeet";
import { keepRoom } from "./room";
import { cutSound, RATE, readSound } from "./sound";
import type { SpeechEvent } from "./speech.worker";

/** Turns English speech into text inside the browser, many times faster than Whisper. The sound never leaves the device. */

/** With check it says so when this doesn't sound like English. "open" only gets the model ready. */
export type QuickRequest = { sound: Blob | Int16Array; check: boolean; phrases: string[] } | "open";

// Parakeet TDT-CTC 110M by NVIDIA (CC BY 4.0), made small by mewse. Always the same files, whatever is published there later
const FILES = "https://huggingface.co/mewse/parakeet-tdt_ctc-110m-onnx-int4/resolve/0c0efa6d1b69d8a6dfcf4b3a4f78f5a2fc2369de";
const BYTES = 100_810_000;
/**
 * Below this the model is guessing, because it only knows English. In 40 pieces of English calls it was 0.79 sure or more, and in
 * 60 pieces of 12 other languages 0.74 or less, except for one.
 */
const UNSURE = 0.77;
/** So many tokens say enough to decide. Of a few words only the clear cases count. */
const ENOUGH = 40;
const isGuessing = (sure: number, tokens: number) => tokens > 0 && sure / tokens < (tokens < 10 ? 0.6 : UNSURE);

/** Shorter pieces need less memory, and came out just as accurate. */
const LONGEST = 20;

// It uses about 280 MB
keepRoom(512 * 2 ** 20);

const post = (event: SpeechEvent | { type: "not English" }) => postMessage(event);

async function load(): Promise<Parakeet> {
  // The model has hundreds of small steps, and after each one all threads wait for the slowest. With 8 instead of 4 it took twice as long on a busy computer
  ort.env.wasm.numThreads = Math.min(4, CORES);
  const got = [0, 0];
  const count = (i: number) => (bytes: number) => { got[i] = bytes; post({ type: "model", done: Math.min(1, (got[0]! + got[1]!) / BYTES) }); };
  const [ears, mouth, bands, vocabulary] = await Promise.all([
    fetched(`${FILES}/encoder-model.onnx`, count(0)), fetched(`${FILES}/decoder_joint-model.onnx`, count(1)), fetched(`${FILES}/nemo80.onnx`), readVocabulary(`${FILES}/vocab.txt`),
  ]);
  const open = (model: Uint8Array) => ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  return { vocabulary, bands: await open(bands), mouth: await open(mouth), ears: earsOf(await open(ears), ort.Tensor), layers: 1, Tensor: ort.Tensor };
}

let loaded: Promise<Parakeet> | null = null;

// The threads of the engine open this file too, under their own name
if (!self.name.startsWith("em-pthread")) self.onmessage = async ({ data }: MessageEvent<QuickRequest>) => {
  let reason: "sound" | "model" | "speech" = "model";
  try {
    loaded ??= load();
    loaded.catch(() => { loaded = null; });
    if (data === "open") return void await loaded;
    // Both at the same time, so whichever fails says so itself
    const blame = (it: typeof reason) => (error: unknown) => { reason = it; throw error; };
    const [sound, models] = await Promise.all([
      data.sound instanceof Blob ? readSound(data.sound, (done) => post({ type: "sound", done })).catch(blame("sound")) : data.sound,
      loaded.catch(blame("model")),
    ]);
    reason = "speech";
    let sure = 0;
    let tokens = 0;
    let checked = !data.check;
    // What is heard before that is clear waits
    const waiting: SpeechEvent[] = [];
    for (const [from, to] of cutSound(sound, LONGEST)) {
      const heard = await write(models, await hear(models, sound, from, to), data.phrases);
      sure += heard.sure * heard.tokens;
      tokens += heard.tokens;
      if (!checked && tokens >= ENOUGH) {
        if (isGuessing(sure, tokens)) return post({ type: "not English" });
        checked = true;
      }
      waiting.push({ type: "words", words: heard.words, done: to / sound.length, language: "en" });
      if (checked) waiting.splice(0).forEach(post);
    }
    if (!checked && isGuessing(sure, tokens)) return post({ type: "not English" });
    waiting.forEach(post);
    post({ type: "done", duration: sound.length / RATE, language: "en" });
  } catch (error) {
    console.error(error);
    if (data !== "open") post({ type: "error", reason, message: error instanceof Error ? error.message : String(error) });
  }
};
