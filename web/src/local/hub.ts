import { env } from "@huggingface/transformers";
import { CORES, download } from "./download";
import { keepRoom } from "./room";

/** Settings for all models: files come from the Hugging Face website once, and are then kept in the browser. */

// The small Whisper models use 360 to 710 MB. The large one needs more
keepRoom(2 * 2 ** 30);

env.allowLocalModels = false;
// The library would load its engine from another server. The website brings the same file along
delete env.backends.onnx.wasm!.wasmPaths;
env.backends.onnx.wasm!.numThreads = CORES;

const versions = new Map<string, string>();
/** Always use the same files of a model, whatever is published there later. */
export function fix(model: string, revision: string): string {
  versions.set(model, revision);
  return revision;
}

const get = env.fetch;
// Transformers.js 4.3 looks for some files without their version. That would mix versions, and fail without internet
env.fetch = async (url: string | URL, options?: RequestInit) => {
  const address = String(url).replace(/^(https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/)main\//, (all, start: string, model: string) => (versions.has(model) ? `${start}${versions.get(model)}/` : all));
  // It asks for the first byte to learn whether a file exists, and how large it is
  const asks = new Headers(options?.headers).get("range") === "bytes=0-0";
  const kept = await caches.match(address).catch(() => undefined);
  if (kept) return asks ? new Response("0", { status: 206, headers: { "content-range": `bytes 0-0/${kept.headers.get("content-length") ?? 1}` } }) : kept;
  try {
    // The large files come in several pieces at once
    return await (!asks && /\.onnx(_data)?$/.test(address) ? download(address) : get(address, options));
  } catch (error) {
    // Optional files that a model doesn't have are never kept, so without internet they count as missing
    if (asks) return new Response(null, { status: 404 });
    throw error;
  }
};
