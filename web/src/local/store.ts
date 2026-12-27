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

const open = new Promise<IDBDatabase>((resolve, reject) => {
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
    resolve(request.result);
  };
  request.onerror = () => reject(new Error("This browser doesn't let Textora keep your texts. A private window or a full disk can cause that."));
});
open.catch(() => undefined);

async function run<T>(store: "texts" | "media" | "meaning", mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const transaction = (await open).transaction(store, mode);
  const request = work(transaction.objectStore(store));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error?.name === "QuotaExceededError"
      ? new Error("There is no space left for this in the browser. Delete some videos first.")
      : new Error("The browser couldn't save this."));
  });
}

// Files that the browser refuses to keep: when the disk is full, and in a private window of Safari. They last for this visit
const held = new Map<string, Blob>();

export const store = {
  all: () => run<Saved[]>("texts", "readonly", (s) => s.getAll()),
  get: (id: string) => run<Saved | undefined>("texts", "readonly", (s) => s.get(id)),
  put: (saved: Saved) => run("texts", "readwrite", (s) => s.put(saved)),
  media: async (id: string) => held.get(id) ?? run<Blob | undefined>("media", "readonly", (s) => s.get(id)),
  putMedia: (id: string, file: Blob) => run("media", "readwrite", (s) => s.put(file, id)).then(() => undefined, () => void held.set(id, file)),
  understood: (id: string) => run<Understood | undefined>("meaning", "readonly", (s) => s.get(id)),
  putUnderstood: (understood: Understood) => run("meaning", "readwrite", (s) => s.put(understood)),
  async remove(id: string) {
    held.delete(id);
    await run("meaning", "readwrite", (s) => s.delete(id));
    await run("texts", "readwrite", (s) => s.delete(id));
    await run("media", "readwrite", (s) => s.delete(id));
  },
};
