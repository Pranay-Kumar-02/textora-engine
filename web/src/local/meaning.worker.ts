import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { fix } from "./hub";
import { chaptersOf, passagesOf, statementsOf, type Chapter, type Passage } from "./meaning";
import type { Line } from "./lines";

/** Turns texts into numbers that say what they are about. The same model as in the installed version. */

export type MeaningRequest = { id: number } & (
  | { type: "open" }
  | { type: "query"; text: string }
  | { type: "passages"; lines: Line[] }
  | { type: "chapters"; lines: Line[]; duration: number }
);
export type MeaningEvent =
  | { type: "model"; done: number }
  | { type: "progress"; id: number; done: number }
  | { type: "opened"; id: number }
  | { type: "query"; id: number; vector: Float32Array }
  | { type: "passages"; id: number; passages: Passage[]; vectors: Float32Array }
  | { type: "chapters"; id: number; chapters: Chapter[] }
  | { type: "error"; id: number; message: string };

const post = (event: MeaningEvent) => postMessage(event);

const MODEL = "Xenova/multilingual-e5-small";
let model: Promise<FeatureExtractionPipeline> | null = null;
const open = () => (model ??= pipeline("feature-extraction", MODEL, {
  revision: fix(MODEL, "761b726dd34fb83930e26aab4e9ac3899aa1fa78"), device: "wasm", dtype: "q8",
  progress_callback: (p: { status: string; loaded?: number; total?: number }) => {
    if (p.status === "progress" && p.total && p.total > 5e7) post({ type: "model", done: p.loaded! / p.total });
  },
}) as Promise<FeatureExtractionPipeline>);

const WIDTH = 384;
const BATCH = 8;

async function embed(texts: string[], id?: number): Promise<Float32Array> {
  const run = await open();
  const all = new Float32Array(texts.length * WIDTH);
  // Texts of the same length together, because the short ones wait for the longest one
  const order = texts.map((_, i) => i).sort((a, b) => texts[a]!.length - texts[b]!.length);
  for (let at = 0; at < order.length; at += BATCH) {
    const batch = order.slice(at, at + BATCH);
    const { data } = await run(batch.map((i) => texts[i]!), { pooling: "mean", normalize: true });
    batch.forEach((i, k) => all.set((data as Float32Array).subarray(k * WIDTH, (k + 1) * WIDTH), i * WIDTH));
    if (id !== undefined) post({ type: "progress", id, done: Math.min(1, (at + BATCH) / order.length) });
  }
  return all;
}

// The threads of the engine open this file too, under their own name
if (!self.name.startsWith("em-pthread")) self.onmessage = async ({ data }: MessageEvent<MeaningRequest>) => {
  const { id } = data;
  try {
    if (data.type === "open") {
      await open();
      post({ type: "opened", id });
    } else if (data.type === "query") {
      post({ type: "query", id, vector: await embed([`query: ${data.text}`]) });
    } else if (data.type === "passages") {
      const passages = passagesOf(data.lines);
      post({ type: "passages", id, passages, vectors: await embed(passages.map((p) => `passage: ${p.text}`), id) });
    } else {
      const statements = statementsOf(data.lines, data.duration);
      const all = await embed(statements.map((s) => `passage: ${s.text}`), id);
      post({ type: "chapters", id, chapters: chaptersOf(statements, statements.map((_, i) => all.subarray(i * WIDTH, (i + 1) * WIDTH)), data.duration) });
    }
  } catch (error) {
    console.error(error);
    // Without internet the download fails, and can be tried again
    model?.catch(() => { model = null; });
    post({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
  }
};
