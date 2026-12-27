import type { Job, Moment, ModelState } from "../api";
import { says } from "./find";
import type { Chapter, Passage } from "./meaning";
import type { MeaningEvent, MeaningRequest } from "./meaning.worker";
import { store, type Saved } from "./store";

/** Search by meaning, and chapters. Both use one model, which is downloaded only when someone asks for it. */

// As in the installed version, where they are measured
const LEAST = 0.8;
const BELOW_BEST = 0.03;
const MOST = 8;
const PREVIEW = 240;
const WIDTH = 384;

const HERE = "textora-meaning";
let state: ModelState = localStorage.getItem(HERE) ? "ready" : "missing";
let downloaded = 0;
export const modelState = () => ({ model: state, downloaded });

type Asked = MeaningRequest extends infer R ? (R extends MeaningRequest ? Omit<R, "id"> : never) : never;
type Answer = Exclude<MeaningEvent, { type: "model" | "progress" | "error" }>;
interface Waiting { resolve: (answer: Answer) => void; reject: (error: Error) => void; onProgress?: (done: number) => void }

let worker: Worker | null = null;
let last = 0;
const waiting = new Map<number, Waiting>();

function stop(message: string): void {
  worker?.terminate();
  worker = null;
  for (const { reject } of waiting.values()) reject(new Error(message));
  waiting.clear();
}

function ask<T extends Answer["type"]>(request: Asked, onProgress?: (done: number) => void): Promise<Extract<Answer, { type: T }>> {
  if (!worker) {
    worker = new Worker(new URL("./meaning.worker.ts", import.meta.url), { type: "module" });
    worker.onerror = (e) => stop(e.message || "The search model stopped.");
    worker.onmessage = ({ data }: MessageEvent<MeaningEvent>) => {
      if (data.type === "model") return void (downloaded = data.done);
      const asked = waiting.get(data.id);
      if (data.type === "progress") return asked?.onProgress?.(data.done);
      waiting.delete(data.id);
      if (data.type === "error") asked?.reject(new Error(data.message));
      else asked?.resolve(data);
    };
  }
  const id = ++last;
  worker.postMessage({ ...request, id });
  return new Promise((resolve, reject) => waiting.set(id, { resolve: resolve as Waiting["resolve"], reject, onProgress }));
}

let opening: Promise<void> | null = null;
/** Download the model, or open the one that is here. */
export function openModel(): Promise<void> {
  if (state !== "ready") [state, downloaded] = ["downloading", 0];
  return (opening ??= ask({ type: "open" }).then(() => {
    state = "ready";
    localStorage.setItem(HERE, "yes");
  }, (error: Error) => {
    state = "failed";
    opening = null;
    throw error;
  }));
}

export interface Understood { id: string; mark: string; passages: Passage[]; vectors: Float32Array }
const known = new Map<string, Understood>();

/** Changes whenever the words or the times of a text change. */
function markOf({ lines }: Saved): string {
  let hash = 7;
  for (const { start, text } of lines) for (const c of `${start}${text}`) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) | 0;
  return `${lines.length} ${hash}`;
}
const marks = new WeakMap<Saved, string>();
const mark = (saved: Saved) => marks.get(saved) ?? marks.set(saved, markOf(saved)).get(saved)!;

const isKnown = (saved: Saved) => known.get(saved.job.id)?.mark === mark(saved);
export const understood = (texts: Saved[]) => texts.filter(isKnown).length;

let reading = false;
/** Read the texts that are new or changed, one after the other. */
export async function readAll(texts: () => Saved[]): Promise<void> {
  if (reading || state !== "ready") return;
  reading = true;
  try {
    for (let next; (next = texts().find((t) => !isKnown(t)));) {
      const { id } = next.job;
      const stored = await store.understood(id).catch(() => undefined);
      if (stored?.mark === mark(next)) { known.set(id, stored); continue; }
      await openModel();
      const { passages, vectors } = await ask<"passages">({ type: "passages", lines: next.lines });
      const now = { id, mark: mark(next), passages, vectors };
      known.set(id, now);
      await store.putUnderstood(now).catch(() => undefined);
    }
  } catch (error) {
    console.error(error);
    state = "failed";
  } finally {
    reading = false;
  }
}
export const forget = (id: string) => void known.delete(id);

/** Moments that say something close to the query in other words, closest first. */
export async function closeTo(texts: Saved[], query: string): Promise<(Moment & { job: Job })[]> {
  if (state !== "ready") return [];
  const ready = texts.filter(isKnown);
  if (!ready.length) return [];
  await openModel();
  const { vector } = await ask<"query">({ type: "query", text: query });
  const scored = ready.flatMap(({ job }) => {
    const { passages, vectors } = known.get(job.id)!;
    return passages.map((passage, i) => {
      let score = 0;
      for (let k = 0; k < WIDTH; k++) score += vectors[i * WIDTH + k]! * vector[k]!;
      return { job, passage, score };
    });
  }).sort((a, b) => b.score - a.score);
  const least = Math.max(LEAST, (scored[0]?.score ?? 0) - BELOW_BEST);
  // Where the words themselves are said, the search by word finds it already
  return scored.filter(({ score, passage }) => score >= least && !says(passage.text, query)).slice(0, MOST).map(({ job, passage: { start, text } }) => ({
    job, start, snippet: [{ text: text.length <= PREVIEW ? text : `${text.slice(0, PREVIEW).replace(/\s+\S*$/, "")}…`, match: false }],
  }));
}

export async function findChapters(saved: Saved, onProgress: (done: number) => void): Promise<Chapter[]> {
  await openModel();
  return (await ask<"chapters">({ type: "chapters", lines: saved.lines, duration: saved.duration || saved.lines.at(-1)?.end || 0 }, onProgress)).chapters;
}
