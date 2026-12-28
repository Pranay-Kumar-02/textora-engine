import * as ort from "onnxruntime-web/webgpu";
import { fetched } from "./download";
import { keepRoom } from "./room";
import { readSound } from "./sound";
import { BANDS, listenForVoices, TONES, WIDTH, whoSays, type Models } from "./voices";

keepRoom(2 ** 30);

/** Works out who speaks, inside the browser. */

export interface VoicesRequest { file: Blob; lines: { start: number; end: number }[]; gpu: boolean }
export type VoicesEvent =
  | { type: "model" | "listening"; done: number }
  | { type: "done"; says: (number | null)[] }
  | { type: "error"; reason: "model" | "sound"; message: string };

// Always the same files, whatever is published there later.
// Nemotron 3 Diarization by NVIDIA (OpenMDW 1.1 license) and WeSpeaker ResNet34 (Apache 2.0 license)
const HUB = "https://huggingface.co";
const TURNS = `${HUB}/onnx-community/Nemotron-3-Diarization-ONNX/resolve/353b6f8ad2cac3580e982d7fbdf0a010786b0406/onnx`;
const VOICE = `${HUB}/Wespeaker/wespeaker-voxceleb-resnet34/resolve/ff1ac5bca8ef11e90662b879aa923979e0bd277b/voxceleb_resnet34.onnx`;
const VOICE_BYTES = 26_534_127;
const TURNS_BYTES = { q4: 82_768_000, q4f16: 73_076_608 };

const post = (event: VoicesEvent) => postMessage(event);

async function open(gpu: boolean): Promise<Models> {
  const kind = gpu ? "q4f16" : "q4";
  const got = [0, 0];
  const count = (i: number) => (bytes: number) => {
    got[i] = bytes;
    post({ type: "model", done: Math.min(1, (got[0]! + got[1]!) / (TURNS_BYTES[kind] + VOICE_BYTES)) });
  };
  const [graph, weights, voice] = await Promise.all([
    fetched(`${TURNS}/model_${kind}.onnx`), fetched(`${TURNS}/model_${kind}.onnx_data`, count(0)), fetched(VOICE, count(1)),
  ]);
  const turns = await ort.InferenceSession.create(graph, { executionProviders: [gpu ? "webgpu" : "wasm"], externalData: [{ path: `model_${kind}.onnx_data`, data: weights }] });
  const voices = await ort.InferenceSession.create(voice, { executionProviders: ["wasm"] });
  return {
    async turns({ features, frames, context, heard }) {
      const known = context.length / WIDTH;
      const mask = new BigInt64Array(known + frames / 8).fill(1n).fill(0n, known + heard);
      const found = await turns.run({
        input_features: new ort.Tensor("float32", features, [1, frames, TONES]),
        cached_embeds: new ort.Tensor("float32", context, [1, known, WIDTH]),
        attention_mask: new ort.Tensor("int64", mask, [1, mask.length]),
      });
      const [logits, embeds, silence] = await Promise.all(["logits", "chunk_embeds", "silence_embeds"].map((name) => found[name]!.getData() as Promise<Float32Array>));
      return { logits: logits!, embeds: embeds!, silence: silence! };
    },
    async voice(bands, frames) {
      const found = await voices.run({ [voices.inputNames[0]!]: new ort.Tensor("float32", bands, [1, frames, BANDS]) });
      return found[voices.outputNames[0]!]!.data as Float32Array;
    },
  };
}

// The threads of the engine open this file too, under their own name
if (!self.name.startsWith("em-pthread")) self.onmessage = async ({ data: { file, lines, gpu } }: MessageEvent<VoicesRequest>) => {
  let reason: "model" | "sound" = "model";
  try {
    const models = await open(gpu);
    reason = "sound";
    const sound = await readSound(file, (done) => post({ type: "listening", done: done * 0.1 }));
    const speaking = await listenForVoices(sound, models, (done) => post({ type: "listening", done: 0.1 + done * 0.9 }));
    post({ type: "done", says: whoSays(lines, speaking) });
  } catch (error) {
    console.error(error);
    post({ type: "error", reason, message: error instanceof Error ? error.message : String(error) });
  }
};
