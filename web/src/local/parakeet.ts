import type { InferenceSession, Tensor, TypedTensor } from "onnxruntime-web";
import { fetched } from "./download";
import { phrasesFor } from "./phrases";
import { wordsOf, type Heard, type Step } from "./quick";
import { RATE } from "./sound";

/** What the two sizes of Parakeet have in common: how a piece of sound goes through the parts of the model. */

/** Numbers in the order of the model, with their sizes. */
export interface Numbers { data: Float32Array; dims: readonly number[] }
/** The largest part of the model. It says how many moments it heard. */
export type Ears = (features: Numbers, length: bigint) => Promise<{ found: Numbers; moments: number }>;
export interface Parakeet { vocabulary: string[]; bands: InferenceSession; ears: Ears; mouth: InferenceSession; layers: number; Tensor: typeof Tensor }
/** What the model heard in one piece, before it is written down. */
export interface Impression { found: Numbers; moments: number; from: number }

export const earsOf = (session: InferenceSession, Tensor: Parakeet["Tensor"]): Ears => async ({ data, dims }, length) => {
  const heard = await session.run({ [session.inputNames[0]!]: new Tensor("float32", data, dims), [session.inputNames[1]!]: new Tensor("int64", BigInt64Array.of(length), [1]) });
  const [found, count] = session.outputNames.map((name) => heard[name]!);
  return { found: { data: found!.data as Float32Array, dims: found!.dims }, moments: Number((count!.data as BigInt64Array)[0]) };
};

export async function readVocabulary(url: string): Promise<string[]> {
  const vocabulary: string[] = [];
  for (const line of new TextDecoder().decode(await fetched(url)).split("\n")) {
    const cut = line.lastIndexOf(" ");
    if (cut > 0) vocabulary[Number(line.slice(cut + 1))] = line.slice(0, cut);
  }
  return vocabulary;
}

/** Listen to one piece of the sound. */
export async function hear({ bands, ears, Tensor }: Parakeet, sound: Int16Array, from: number, to: number): Promise<Impression> {
  const waves = Float32Array.from(sound.subarray(from, to), (x) => x / 32768);
  const seen = await bands.run({ waveforms: new Tensor("float32", waves, [1, waves.length]), waveforms_lens: new Tensor("int64", BigInt64Array.of(BigInt(waves.length)), [1]) });
  const [features, lengths] = bands.outputNames.map((name) => seen[name]!);
  return { ...await ears({ data: features!.data as Float32Array, dims: features!.dims }, (lengths!.data as BigInt64Array)[0]!), from: from / RATE };
}

/** Write down what was heard. The phrases are names and words to expect. */
export function write({ vocabulary, mouth, layers, Tensor }: Parakeet, { found, moments, from }: Impression, phrases: string[] = []): Promise<Heard> {
  const [, width, room] = found.dims as [number, number, number];
  const all = found.data;
  const silence = () => new Tensor("float32", new Float32Array(layers * 640), [layers, 1, 640]);
  let state = [silence(), silence()];
  const step: Step = async (at, last) => {
    const now = new Float32Array(width);
    for (let i = 0; i < width; i++) now[i] = all[i * room + at]!;
    const said = await mouth.run({
      encoder_outputs: new Tensor("float32", now, [1, width, 1]), targets: new Tensor("int32", Int32Array.of(last), [1, 1]), target_length: new Tensor("int32", Int32Array.of(1), [1]),
      input_states_1: state[0]!, input_states_2: state[1]!,
    }, ["outputs", "output_states_1", "output_states_2"]);
    return { scores: said.outputs!.data as Float32Array, keep: () => { state = [said.output_states_1 as TypedTensor<"float32">, said.output_states_2 as TypedTensor<"float32">]; } };
  };
  return wordsOf(moments, vocabulary, step, from, phrases.length ? phrasesFor(phrases, vocabulary) : null);
}
