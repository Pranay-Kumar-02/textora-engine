// Opens the website without internet after the first visit, and lets the speech engine use all processor cores: browsers
// allow that only on pages that arrive with the two headers in alone(), which GitHub Pages cannot send. The build puts the names of its files in place of FILES.
// Models are not handled here: they are kept by the parts that download them.
const FILES = /*files*/[];
const CACHE = "textora-site";
const at = (path) => new URL(path, registration.scope).href;
// The engines are large, so each is kept only once somebody has used it
const isEngine = (path) => path.endsWith(".wasm");
// Not every browser needs these, so each is kept when it is first used
const isExtra = (path) => /(aac|mpg123|opus|vorbis|flac|codec-parser|WASMAudioDecoder)[^/]*\.js$/.test(path);
const isAsset = (url) => url.startsWith(at("assets/"));

const keepMissing = async (paths) => {
  const cache = await caches.open(CACHE);
  await Promise.all(paths.map(at).map(async (url) => (isAsset(url) && (await cache.match(url))) || cache.add(url)));
};

const SITE = FILES.filter((f) => !isEngine(f) && !isExtra(f));
addEventListener("install", (event) => {
  // On the first visit it starts at once, so that the engine can use all cores, and the page asks for the files afterwards ("keep site").
  // A new version replaces files that work without internet, so it keeps its own files first
  event.waitUntil((registration.active ? keepMissing(SITE) : Promise.resolve()).then(() => skipWaiting()));
});
addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const current = new Set(FILES.map(at));
    for (const { url } of await cache.keys()) if (!current.has(url)) await cache.delete(url);
    await clients.claim();
  })());
});
addEventListener("message", (event) => {
  if (event.data === "keep site") {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE);
      const kept = new Set((await cache.keys()).map((k) => k.url));
      await keepMissing(SITE.filter((f) => !kept.has(at(f))));
    })().catch(() => undefined)); // The next visit tries again
    return;
  }
  const kind = /^keep (quick|tiny|whisper)$/.exec(event.data)?.[1];
  const whose = (f) => (f.includes("tinyasr") ? "tiny" : f.includes("asyncify") ? "whisper" : "quick");
  if (kind) event.waitUntil(keepMissing(FILES.filter((f) => isEngine(f) && whose(f) === kind)).catch(() => undefined));
});

function alone(response) {
  if (!response.ok || response.type === "opaque") return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function answer(request) {
  const cache = await caches.open(CACHE);
  const url = request.url.replace(/[?#].*$/, "").replace(/\/$/, "/index.html");
  // The names of these files change with their content
  if (isAsset(url)) {
    const kept = await cache.match(url);
    if (kept) return kept;
    const got = await fetch(request);
    if (got.ok && isExtra(url)) await cache.put(url, got.clone()).catch(() => undefined);
    return got;
  }
  try {
    const fresh = await fetch(request);
    if (fresh.ok && FILES.map(at).includes(url)) await cache.put(url, fresh.clone());
    return fresh;
  } catch (error) {
    const kept = await cache.match(url);
    if (kept) return kept;
    throw error;
  }
}
addEventListener("fetch", (event) => {
  const { request } = event;
  // Parts of a video are asked for with a range, and videos are not kept here
  if (request.method === "GET" && request.url.startsWith(registration.scope) && !request.headers.has("range")) event.respondWith(answer(request).then(alone));
});
