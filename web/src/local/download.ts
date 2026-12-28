/**
 * Large files, fetched in several pieces at once. On slow connections one stream often gets only a part of what is possible.
 * Finished pieces are kept until the file is complete, so a closed page or a lost connection does not start over.
 */

const PIECE = 2 * 1024 * 1024;
const AT_ONCE = 12;
const TRIES = 6;
/** Phones say that they are offline while they change from one network to another. This many tries take 15 seconds. */
const TRIES_OFFLINE = 5;
const SILENCE = 30_000;
/** More cores help up to a point, and the page needs some too. Browsers allow several only on isolated pages, see offline.js. */
export const CORES = globalThis.crossOriginIsolated ? Math.max(1, Math.min(8, Math.floor(navigator.hardwareConcurrency / 2))) : 1;

const pieces = () => caches.open("textora-pieces").catch(() => null);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Everything of an answer. A connection that goes silent counts as lost. */
async function readAll(url: string, range: string): Promise<Uint8Array<ArrayBuffer>> {
  const stop = new AbortController();
  let silence = setTimeout(() => stop.abort(), SILENCE);
  try {
    const response = await fetch(url, { headers: { range }, signal: stop.signal });
    if (response.status !== 206) throw new Error(`The model could not be downloaded (${response.status}).`);
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (const reader = response.body!.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) return new Uint8Array(await new Blob(parts).arrayBuffer());
      parts.push(value);
      clearTimeout(silence);
      silence = setTimeout(() => stop.abort(), SILENCE);
    }
  } finally {
    clearTimeout(silence);
  }
}

/** A connection that is lost for a moment comes back. */
async function again<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await work();
    } catch (error) {
      if (tries >= (navigator.onLine ? TRIES : TRIES_OFFLINE)) throw error;
      await pause(500 * 2 ** tries);
    }
  }
}

async function piece(url: string, from: number, to: number, kept: Cache | null): Promise<Uint8Array<ArrayBuffer>> {
  const name = `${url}?bytes=${from}-${to}`;
  const known = await kept?.match(name);
  if (known) return new Uint8Array(await known.arrayBuffer());
  return again(async () => {
    const bytes = await readAll(url, `bytes=${from}-${to}`);
    if (bytes.length !== to - from + 1) throw new Error("The download stopped early.");
    // Without space it is simply not kept
    await kept?.put(name, new Response(bytes)).catch(() => undefined);
    return bytes;
  });
}

/** The whole file as an answer that can be read while it arrives, in the right order. */
export async function download(url: string): Promise<Response> {
  const first = await again(() => fetch(url, { headers: { range: "bytes=0-0" } }));
  const size = Number(/\/(\d+)$/.exec(first.headers.get("content-range") ?? "")?.[1]);
  if (first.status !== 206 || !size) {
    await first.body?.cancel();
    const whole = await again(() => fetch(url));
    if (!whole.ok) throw new Error(`The model could not be downloaded (${whole.status}).`);
    return whole;
  }
  const kept = await pieces();
  const ranges = Array.from({ length: Math.ceil(size / PIECE) }, (_, i) => [i * PIECE, Math.min(size, (i + 1) * PIECE) - 1] as const);
  const coming: Promise<Uint8Array<ArrayBuffer>>[] = [];
  const more = () => {
    const [from, to] = ranges[coming.length]!;
    const one = piece(url, from, to, kept);
    // It is looked at when its turn comes
    one.catch(() => undefined);
    coming.push(one);
  };
  let next = 0;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(out) {
      while (coming.length < Math.min(ranges.length, next + AT_ONCE)) more();
      out.enqueue(await coming[next]!);
      coming[next] = Promise.resolve(new Uint8Array(0));
      if (++next < ranges.length) return;
      out.close();
      await Promise.all(ranges.map(([from, to]) => kept?.delete(`${url}?bytes=${from}-${to}`)));
    },
  });
  return new Response(body, { headers: { "content-length": String(size), "content-type": "application/octet-stream" } });
}

/** Get a file once, and keep it in the browser. */
export async function fetched(url: string, onBytes: (bytes: number) => void = () => undefined): Promise<Uint8Array<ArrayBuffer>> {
  const cache = await caches.open("textora-models").catch(() => null);
  const known = await cache?.match(url);
  if (known) {
    const bytes = new Uint8Array(await known.arrayBuffer());
    onBytes(bytes.length);
    return bytes;
  }
  const response = await download(url);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let count = 0;
  for (const reader = response.body!.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    onBytes((count += value.length));
  }
  const file = new Blob(parts);
  // Without space it is downloaded again next time
  await cache?.put(url, new Response(file)).catch(() => undefined);
  return new Uint8Array(await file.arrayBuffer());
}
