import { pipeline, type TranslationPipeline } from "@huggingface/transformers";
import { fix } from "./hub";
import { PAIRS } from "./pairs";
import { cleaned } from "./translate";

/** Translates sentences inside the browser, with the free models of the OPUS-MT project. */

export interface TranslateRequest { from: string; to: string; sentences: string[] }
export type TranslateEvent =
  | { type: "model"; done: number }
  | { type: "sentences"; at: number; texts: string[] }
  | { type: "done" }
  | { type: "error"; message: string };

const post = (event: TranslateEvent) => postMessage(event);

// The threads of the engine open this file too, under their own name
if (!self.name.startsWith("em-pthread")) self.onmessage = async ({ data: { from, to, sentences } }: MessageEvent<TranslateRequest>) => {
  try {
    // Without a model for both languages, it goes through English
    const steps = PAIRS[`${from}-${to}`] ? [`${from}-${to}`] : [`${from}-en`, `en-${to}`];
    const files = new Map<string, [number, number]>();
    const models: TranslationPipeline[] = [];
    for (const [i, pair] of steps.entries()) {
      const name = `Xenova/opus-mt-${pair}`;
      models.push(await pipeline("translation", name, {
        revision: fix(name, PAIRS[pair]!), device: "wasm", dtype: "q8",
        progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status !== "progress" || !p.total || p.total < 1e7) return;
          files.set(p.file!, [p.loaded!, p.total]);
          const all = [...files.values()];
          post({ type: "model", done: (i + all.reduce((s, f) => s + f[0], 0) / Math.max(all.reduce((s, f) => s + f[1], 0), 9e7)) / steps.length });
        },
      }) as TranslationPipeline);
      files.clear();
    }
    // One by one: together, a short sentence can get stray words of the longer ones
    for (const [at, sentence] of sentences.entries()) {
      let text = sentence;
      // A model that gets stuck repeats itself, so it may write only a little more than it reads
      for (const model of models) text = cleaned(((await model(text, { max_new_tokens: Math.min(480, 40 + text.length) } as Record<string, unknown>)) as unknown as { translation_text: string }[])[0]!.translation_text, text);
      post({ type: "sentences", at, texts: [text] });
    }
    post({ type: "done" });
  } catch (error) {
    console.error(error);
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
