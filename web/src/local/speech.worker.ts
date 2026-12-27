import { pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import { fix } from "./hub";
import { cutSound, RATE, readSound } from "./sound";

/** Turns speech into text inside the browser. The sound never leaves the device. */

/** sure is how likely the model finds it, from 0 to 1. Not every model says that. */
export interface Word { text: string; start: number; end: number; sure?: number }
export interface SpeechRequest { file: Blob; model: string; language: string | null; translate: boolean; device: "webgpu" | "wasm"; dtype?: Record<string, "fp32" | "fp16" | "q8" | "q4" | "q4f16"> }
export type SpeechEvent =
  | { type: "sound"; done: number }
  | { type: "model"; done: number }
  | { type: "words"; words: Word[]; done: number; language: string | null }
  | { type: "done"; duration: number; language: string | null }
  | { type: "error"; reason: "sound" | "model" | "speech"; message: string };

const post = (event: SpeechEvent) => postMessage(event);

/** Always the same files, whatever is published there later. */
const VERSIONS: Record<string, string> = {
  "onnx-community/whisper-tiny_timestamped": "517244293732ee2d58139af5814231b7e6830a0d",
  "onnx-community/whisper-base_timestamped": "608c49e61301901684bc36cac8f74b95ff6b5a8e",
  "onnx-community/whisper-small_timestamped": "65caa70f294b46e1c33ff820aae6b16d048ab818",
  "onnx-community/whisper-large-v3-turbo_timestamped": "b3f77bf9a8c4d5ea3415827033d1ffea7955fd9a",
};

let loaded: { key: string; model: AutomaticSpeechRecognitionPipeline } | null = null;

async function load({ model, device, dtype }: SpeechRequest): Promise<AutomaticSpeechRecognitionPipeline> {
  const key = `${model} ${device} ${JSON.stringify(dtype)}`;
  if (loaded?.key === key) return loaded.model;
  await loaded?.model.dispose();
  const files = new Map<string, [number, number]>();
  const large = model.includes("turbo");
  const opened = await pipeline("automatic-speech-recognition", model, {
    revision: fix(model, VERSIONS[model]!),
    device,
    dtype: dtype ?? (device === "webgpu" ? (large ? { encoder_model: "q4f16", decoder_model_merged: "q4f16" } : { encoder_model: "fp16", decoder_model_merged: "q4f16" }) : "q8"),
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      // The small files come first, and would show a full bar before the large ones begin
      if (p.status !== "progress" || !p.file || !p.total || p.total < 1e6) return;
      files.set(p.file, [p.loaded!, p.total]);
      const all = [...files.values()];
      post({ type: "model", done: all.reduce((s, f) => s + f[0], 0) / all.reduce((s, f) => s + f[1], 0) });
    },
  }) as AutomaticSpeechRecognitionPipeline;
  loaded = { key, model: opened };
  return opened;
}

const LANGUAGE = /<\|([a-z]{2,3})\|>/;

/** Ask the model which language is spoken in this part. */
async function detect(model: AutomaticSpeechRecognitionPipeline, sound: Float32Array): Promise<string | null> {
  const m = model as unknown as { processor: (s: Float32Array) => Promise<{ input_features: unknown }>; model: { generate: (o: object) => Promise<{ tolist: () => bigint[][] }>; generation_config: { decoder_start_token_id: number; lang_to_id: Record<string, number> } } };
  const { input_features } = await m.processor(sound);
  const config = m.model.generation_config;
  const ids = await m.model.generate({ inputs: input_features, decoder_input_ids: [[config.decoder_start_token_id]], max_new_tokens: 1 });
  const id = Number(ids.tolist()[0]!.at(-1));
  return LANGUAGE.exec(Object.entries(config.lang_to_id).find(([, value]) => value === id)?.[0] ?? "")?.[1] ?? null;
}

// The threads of the engine open this file too, under their own name
if (!self.name.startsWith("em-pthread")) self.onmessage = async ({ data }: MessageEvent<SpeechRequest>) => {
  let reason: "sound" | "model" | "speech" = "sound";
  try {
    const sound = await readSound(data.file, (done) => post({ type: "sound", done }));
    const parts = cutSound(sound);
    reason = "model";
    const model = await load(data);
    reason = "speech";
    const listen = ([from, to]: [number, number]) => Float32Array.from(sound.subarray(from, to), (x) => x / 32768);
    const english = (model.model.config as unknown as { vocab_size: number }).vocab_size === 51864;
    let language = data.language;
    for (const part of parts) {
      const heard = listen(part);
      if (!language && !english) language = await detect(model, heard);
      const result = await model(heard, { return_timestamps: "word", ...(!english && { language: language ?? "en", task: data.translate ? "translate" : "transcribe" }) });
      const { chunks = [] } = (Array.isArray(result) ? result[0]! : result) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
      const at = part[0] / RATE;
      const end = part[1] / RATE;
      const words = chunks.map(({ text, timestamp: [a, b] }) => ({ text, start: Math.min(end, at + a), end: Math.min(end, at + (b ?? a)) }));
      post({ type: "words", words, done: part[1] / sound.length, language });
    }
    post({ type: "done", duration: sound.length / RATE, language });
  } catch (error) {
    console.error(error);
    post({ type: "error", reason, message: error instanceof Error ? error.message : String(error) });
  }
};
