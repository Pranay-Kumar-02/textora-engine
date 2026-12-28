import type { Job, Person } from "../api";
import type { Line } from "./lines";
import type { Chapter } from "./meaning";
import type { Part } from "./words";
import type { Understood } from "./understand";

/** Everything a visitor makes stays in their own browser, in IndexedDB. */

export interface Saved {
  job: Job;
  language: string;
  lines: Line[];
  duration: number;
  people: Omit<Person, "seconds">[];
  /** The person for each line. */
  says: (number | null)[];
  /** Whether Textora listened for the voices. */
  heard?: boolean;
  /** What is left out of the recording when it is saved. */
  cuts?: Part[];
  /** What is black in the text and a tone in the sound, wherever the text goes. */
  hidden?: Part[];
  chapters?: Chapter[];
  /** For each language, the translation of each sentence. Kept by sentence, so that editing one keeps the others. */
  translations?: Record<string, Record<string, string>>;
  /** The language it is shown in, when that is not the original. */
  shown?: string | null;
}

let open: Promise<IDBDatabase> | null = null;
/** Safari closes it now and then, for example while the phone shows another app. Then it is opened again. */
const database = () => (open ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("textora", 2);
  request.onupgradeneeded = ({ oldVersion }) => {
    if (oldVersion < 1) {
      request.result.createObjectStore("texts", { keyPath: "job.id" });
      request.result.createObjectStore("media");
    }
    request.result.createObjectStore("meaning", { keyPath: "id" });
  };
  request.onsuccess = () => {
    // A newer version of the website, open in another tab, has to change this
    request.result.onversionchange = () => request.result.close();
    request.result.onclose = () => { open = null; };
    resolve(request.result);
  };
  request.onerror = () => { open = null; reject(new Error("This browser doesn't let Textora keep your texts. A private window or a full disk can cause that.")); };
}));

async function run<T>(store: "texts" | "media" | "meaning", mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>, again = true): Promise<T> {
  const lost = (error: DOMException | null | undefined) => again && (error?.name === "InvalidStateError" || error?.name === "UnknownError");
  const retry = () => { open = null; return run(store, mode, work, false); };
  const data = await database();
  let transaction: IDBTransaction;
  try {
    transaction = data.transaction(store, mode);
  } catch (error) {
    if (lost(error as DOMException)) return retry();
    throw error;
  }
  const request = work(transaction.objectStore(store));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => {
      if (lost(transaction.error ?? request.error)) return resolve(retry());
      reject(transaction.error?.name === "QuotaExceededError"
        ? new Error("There is no space left for this in the browser. Delete some videos first.")
        : new Error("The browser couldn't save this."));
    };
  });
}

// Files that the browser refuses to keep, because the disk is full. They last for this visit
const held = new Map<string, Blob>();
/** Some browsers keep bytes but no files, for example Safari in a private window. More than this doesn't fit into the memory of a phone. */
const MOST_BYTES = 400e6;
interface Bytes { bytes: ArrayBuffer; type: string }

async function keep(id: string, file: Blob): Promise<void> {
  try {
    await run("media", "readwrite", (s) => s.put(file, id));
  } catch {
    try {
      if (file.size > MOST_BYTES) throw new Error("Too large");
      const kept: Bytes = { bytes: await file.arrayBuffer(), type: file.type };
      await run("media", "readwrite", (s) => s.put(kept, id));
    } catch {
      held.set(id, file);
    }
  }
}
async function kept(id: string): Promise<Blob | undefined> {
  const it = held.get(id) ?? await run<Blob | Bytes | undefined>("media", "readonly", (s) => s.get(id));
  return it && !(it instanceof Blob) ? new Blob([it.bytes], { type: it.type }) : it;
}

export const store = {
  all: () => run<Saved[]>("texts", "readonly", (s) => s.getAll()),
  get: (id: string) => run<Saved | undefined>("texts", "readonly", (s) => s.get(id)),
  put: (saved: Saved) => run("texts", "readwrite", (s) => s.put(saved)),
  media: kept,
  putMedia: keep,
  understood: (id: string) => run<Understood | undefined>("meaning", "readonly", (s) => s.get(id)),
  putUnderstood: (understood: Understood) => run("meaning", "readwrite", (s) => s.put(understood)),
  async remove(id: string) {
    held.delete(id);
    await run("meaning", "readwrite", (s) => s.delete(id));
    await run("texts", "readwrite", (s) => s.delete(id));
    await run("media", "readwrite", (s) => s.delete(id));
  },
};
