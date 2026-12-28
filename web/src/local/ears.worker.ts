import * as ort from "onnxruntime-web/webgpu";
import { earsOf, type Ears, type Numbers } from "./parakeet";
import { keepRoom } from "./room";

keepRoom(2 * 2 ** 30);

/** The largest part of the large Parakeet, on the graphics chip. In a file of its own, because two engines can't share the threads of one. */

export type EarsRequest = Uint8Array | { id: number; features: Numbers; length: bigint };
export type EarsAnswer = { id: number; heard?: Awaited<ReturnType<Ears>>; error?: string };

let ears: Promise<Ears> | null = null;

self.onmessage = async ({ data }: MessageEvent<EarsRequest>) => {
  const id = data instanceof Uint8Array ? 0 : data.id;
  try {
    if (data instanceof Uint8Array) {
      ort.env.wasm.numThreads = 1;
      ears = ort.InferenceSession.create(data, { executionProviders: ["webgpu"] }).then((session) => earsOf(session, ort.Tensor));
      await ears;
      postMessage({ id } satisfies EarsAnswer);
    } else {
      const heard = await (await ears!)(data.features, data.length);
      postMessage({ id, heard } satisfies EarsAnswer, { transfer: [heard.found.data.buffer] });
    }
  } catch (error) {
    postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies EarsAnswer);
  }
};
