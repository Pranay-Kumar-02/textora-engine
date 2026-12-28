// Uses the public website in a real browser, the way a visitor does: turns speech into text, opens it again, and saves a clip and a changed video.
// node test/browsers/run.mjs <safari|iphone|android|chrome|firefox|edge|window> <folder with the recordings> <folder for what is saved>
// On computers it speaks WebDriver itself, which every browser knows, also Safari. The browser of a phone is only told to open the page, and
// a small script in the page asks here what to do.
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [kind = "chrome", media, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const SITE = fileURLToPath(new URL("../../dist-site", import.meta.url));
const BASE = "/textora-engine/";
const began = Date.now();
const log = (...a) => console.log(((Date.now() - began) / 1000).toFixed(1).padStart(6), ...a);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A web host that can do no more than GitHub Pages

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
// "window" is any browser: open the address that it writes down
const phone = ["iphone", "android", "window"].includes(kind);
/** Asks for work and does it. A page that was loaded again gets the work its predecessor didn't finish. */
const HELPER = `<script>(async () => {
  const me = String(Math.random());
  for (;;) {
    try {
      const { id, script, given } = await (await fetch("/work?" + me)).json();
      if (!id) { await new Promise((go) => setTimeout(go, 100)); continue; }
      const answer = await new Promise((done) => new Function(script)(...given, done));
      await fetch("/done/" + id, { method: "POST", body: JSON.stringify(answer) });
    } catch { await new Promise((go) => setTimeout(go, 500)); }
  }
})()</script>`;
let job = null;
const web = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  if (path === "/work") {
    const who = new URL(request.url, "http://x").search;
    if (!job || job.who === who) return void response.end("{}");
    job.who = who;
    return void response.end(JSON.stringify({ id: job.id, script: job.script, given: job.given }));
  }
  if (path.startsWith("/done/")) {
    let text = "";
    request.on("data", (part) => { text += part; }).on("end", () => { response.end("ok"); if (job && `/done/${job.id}` === path) { const { resolve } = job; job = null; resolve(JSON.parse(text)); } });
    return;
  }
  if (request.method === "POST") {
    const parts = [];
    request.on("data", (part) => parts.push(part)).on("end", () => { writeFileSync(join(out, path.split("/").pop()), Buffer.concat(parts)); response.end("ok"); });
    return;
  }
  let file = path.startsWith(`${BASE}media/`) ? join(media, path.split("/").pop()) : path.startsWith(BASE) ? join(SITE, path.slice(BASE.length)) : "";
  if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!file || !existsSync(file)) return void response.writeHead(404).end();
  if (phone && file.endsWith(".html")) return void response.writeHead(200, { "content-type": "text/html" }).end(readFileSync(file, "utf8").replace("<head>", `<head>${HELPER}`));
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": statSync(file).size });
  createReadStream(file).pipe(response);
}).listen(0);
await new Promise((resolve) => web.on("listening", resolve));
const APP = `http://localhost:${web.address().port}${BASE}app/`;

// The browser

const PORT = 4790;
const DRIVERS = {
  chrome: ["chromedriver", [`--port=${PORT}`], { browserName: "chrome", "goog:chromeOptions": { args: ["--headless=new", "--window-size=1280,900"] } }],
  edge: ["msedgedriver", [`--port=${PORT}`], { browserName: "MicrosoftEdge", "ms:edgeOptions": { args: ["--headless=new", "--window-size=1280,900"] } }],
  firefox: ["geckodriver", ["--port", `${PORT}`], { browserName: "firefox", "moz:firefoxOptions": { args: ["-headless", "--width=1280", "--height=900"] } }],
  safari: ["safaridriver", ["-p", `${PORT}`], { browserName: "safari" }],
};
const [program, args, capabilities] = DRIVERS[kind] ?? [];
const driver = phone ? null : spawn(process.env.DRIVER ?? program, args, { stdio: ["ignore", "ignore", "inherit"] });
const { UDID } = process.env;
const simctl = (...a) => execFileSync("xcrun", ["simctl", ...a], { stdio: ["ignore", "ignore", "inherit"], timeout: 120000 });
const adb = (...a) => execFileSync("adb", a, { maxBuffer: 1e8, timeout: 60000 });
let session = "";
const ask = async (method, path, body) => {
  const response = await fetch(`http://127.0.0.1:${PORT}${session}${path}`, { method, ...(method === "POST" && { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${value?.error}: ${String(value?.message).slice(0, 400)}`);
  return value;
};
/** Run a function in the page. */
const page = async (work, ...given) => {
  const script = `const given = [...arguments], done = given.pop(); (async () => (${work})(...given))().then((value) => done({ value }), (e) => done({ error: String(e && e.message || e) }));`;
  const result = !phone ? await ask("POST", "/execute/async", { script, args: given }) : await new Promise((resolve) => {
    job = { id: Math.random(), script, given, resolve };
    const { id } = job;
    setTimeout(() => { if (job?.id === id) { job = null; resolve({ error: "The page doesn't answer" }); } }, 60000);
  });
  if (result.error) throw new Error(result.error);
  return result.value;
};
const until = async (what, work, seconds, ...given) => {
  const end = Date.now() + seconds * 1000;
  for (let last; ;) {
    try { last = await page(work, ...given); } catch (error) { last = null; if (Date.now() > end) throw error; }
    if (last) return last;
    if (Date.now() > end) throw new Error(`Not there after ${seconds} s: ${what}. The page says: ${await page(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 700)).catch(String)}`);
    await wait(300);
  }
};
const picture = async (name) => {
  const file = join(out, `${kind}-${name}.png`);
  if (kind === "window") return;
  if (kind === "iphone") simctl("io", UDID, "screenshot", file);
  else writeFileSync(file, phone ? adb("exec-out", "screencap", "-p") : Buffer.from(await ask("GET", "/screenshot"), "base64"));
};

/** Keep what the page wants to save, and its errors. Has to be repeated after each time the page is loaded. */
const watch = () => page(() => {
  if (window.kept) return;
  window.kept = [];
  window.wrong = [];
  addEventListener("error", (e) => window.wrong.push(e.message));
  addEventListener("unhandledrejection", (e) => window.wrong.push(String(e.reason)));
  const make = URL.createObjectURL.bind(URL);
  const blobs = new Map();
  URL.createObjectURL = (blob) => { const url = make(blob); blobs.set(url, blob); return url; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download && blobs.has(this.href)) window.kept.push({ name: this.download, blob: blobs.get(this.href) }); else click.call(this); };
});
/** Like a visitor: the browser's own command would go around the part that keeps the website for later. */
const reload = async () => { await page(() => { window.old = true; setTimeout(() => location.reload(), 50); }); await until("the page again", () => !window.old && document.readyState === "complete", 30); };
/** Messages of an earlier step must not count for the next one. */
const clear = () => page(() => { document.querySelectorAll(".notice button").forEach((b) => b.click()); });
const press = async (name) => {
  await until(`button "${name}"`, (n) => [...document.querySelectorAll("button, summary")].some((b) => b.innerText.trim() === n && !b.disabled), 20, name);
  await page((n) => { [...document.querySelectorAll("button, summary")].find((b) => b.innerText.trim() === n && !b.disabled).click(); }, name);
};
const text = () => page(() => document.querySelector("ol.text")?.innerText.replace(/\s+/g, " ") ?? "");
const open = async () => { await page(() => { location.hash = "#/"; }); await until("place for files", () => !!document.querySelector("input[type=file]"), 20); };
const read = async (name, seconds) => {
  await open();
  const from = Date.now();
  await page(async (n) => {
    const file = new File([await (await fetch(`../media/${n}`)).blob()], n);
    const list = new DataTransfer();
    list.items.add(file);
    const input = document.querySelector("input[type=file]");
    input.files = list.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, name);
  const end = await until(`text of ${name}`, () => {
    if (document.querySelector("ol.text")) return "text";
    const bad = document.querySelector(".notice, [role=alert]") ?? [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Try again")?.closest("section, main");
    return bad && bad.innerText.trim() ? `failed: ${bad.innerText}` : null;
  }, seconds);
  if (end !== "text") throw new Error(end.replace(/\s+/g, " "));
  await until("the whole text", () => [...document.querySelectorAll("button")].some((b) => b.innerText.trim() === "Edit"), 90);
  return [await text(), ((Date.now() - from) / 1000).toFixed(1)];
};
/** What was saved, after the browser that wrote it has also played it. */
const saved = async (what, seconds) => {
  const from = Date.now();
  await until(what, () => { const bad = document.querySelector(".notice"); if (bad?.innerText.trim()) return "bad"; return window.kept.length ? "yes" : null; }, seconds);
  const info = await page(async (prefix) => {
    const one = window.kept.pop();
    if (!one) return { failed: document.querySelector(".notice").innerText };
    const bytes = new Uint8Array(await one.blob.arrayBuffer());
    const name = `${prefix}-${one.name}`;
    await fetch(`../saved/${encodeURIComponent(name)}`, { method: "POST", body: one.blob });
    if (!/\.mp4$/.test(name)) return { name, bytes: bytes.length };
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = URL.createObjectURL(one.blob);
    await new Promise((resolve, reject) => { v.onloadedmetadata = resolve; v.onerror = () => reject(new Error(`It can't play what it saved: ${v.error?.message}`)); setTimeout(() => reject(new Error("What it saved doesn't open")), 15000); v.load(); });
    return { name, bytes: bytes.length, width: v.videoWidth, height: v.videoHeight, seconds: +v.duration.toFixed(2) };
  }, kind);
  if (info.failed) throw new Error(info.failed);
  return JSON.stringify({ ...info, took: +((Date.now() - from) / 1000).toFixed(1) });
};

let failed = 0;
const check = async (name, work) => {
  try { await clear(); log("ok    ", name, "-", (await work()) ?? ""); } catch (error) {
    failed++;
    log("FAILED", name, "-", error.message);
    await picture(`failed-${name.replace(/\W+/g, "-")}`).catch(() => undefined);
  }
};
const EXPECTED = ["network", "computer", "message", "listening"];
const right = (heard) => { const lost = EXPECTED.filter((w) => !heard.toLowerCase().includes(w)); if (lost.length) throw new Error(`Missing ${lost.join(", ")} in: ${heard}`); };

try {
  if (kind === "iphone") simctl("openurl", UDID, APP);
  else if (kind === "window") log("Open", APP);
  else if (phone) { adb("reverse", `tcp:${web.address().port}`, `tcp:${web.address().port}`); adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", APP); }
  else for (let tries = 0; ; tries++) try { await ask("GET", "/status"); break; } catch (error) { if (tries > 40) throw error; await wait(500); }
  if (!phone) {
    const { sessionId } = await ask("POST", "/session", { capabilities: { alwaysMatch: capabilities } });
    session = `/session/${sessionId}`;
    await ask("POST", "/timeouts", { script: 60000, pageLoad: 60000 });
    await ask("POST", "/url", { url: APP });
  }
  log(await until("the page", () => navigator.userAgent, 150));
  await page(() => localStorage.setItem("textora.browser-settings", JSON.stringify({ stt_model: "quick", language: "en", translate: false })));
  // The page loads itself again once, to be allowed to use all cores
  await until("all cores", () => crossOriginIsolated, 20).catch(() => log("The page did not become isolated"));
  await reload();
  await until("the app", () => !!document.querySelector("input[type=file]"), 30);
  await watch();
  log(JSON.stringify(await page(async () => ({
    isolated: crossOriginIsolated, cores: navigator.hardwareConcurrency, videoDecoder: "VideoDecoder" in window, videoEncoder: "VideoEncoder" in window, audioDecoder: "AudioDecoder" in window, audioEncoder: "AudioEncoder" in window,
    canvas: "OffscreenCanvas" in window, visible: document.visibilityState, drawn: await new Promise((go) => { let n = 0; const next = () => { n++; requestAnimationFrame(next); }; next(); setTimeout(() => go(n), 1000); }), gpu: !!(await navigator.gpu?.requestAdapter().catch(() => null)), locks: !!navigator.locks, recorder: "MediaRecorder" in window, share: "share" in navigator, width: innerWidth,
  }))));

  log("frames", JSON.stringify(await page(async () => {
    const out = {};
    if (!window.VideoFrame || !window.OffscreenCanvas) return "none";
    const make = (name, work) => { try { const f = work(); out[name] = `${f.format} ${f.codedWidth}x${f.codedHeight}`; f.close(); } catch (e) { out[name] = String(e); } };
    for (const [w, h] of [[1080, 1920], [720, 1280], [1280, 720], [1920, 1080], [640, 360]]) {
      const a = new OffscreenCanvas(w, h), b = document.createElement("canvas"); b.width = w; b.height = h;
      for (const [name, c, o] of [["off", a, { alpha: false }], ["off alpha", new OffscreenCanvas(w, h), {}], ["off read", new OffscreenCanvas(w, h), { willReadFrequently: true }], ["page", b, { alpha: false }]]) { const p = c.getContext("2d", o); p.fillStyle = "red"; p.fillRect(0, 0, w, h); make(`${name} ${w}x${h}`, () => new VideoFrame(c, { timestamp: 0 })); }
      for (const format of ["RGBA", "BGRX", "I420"]) make(`${format} ${w}x${h}`, () => new VideoFrame(new Uint8Array(w * h * 4), { format, codedWidth: w, codedHeight: h, timestamp: 0 }));
    }
    return out;
  })));
  log("layout", JSON.stringify(await page(() => [...document.querySelectorAll("header, main, footer, h1")].map((e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return [e.tagName, Math.round(r.top), Math.round(r.height), s.opacity, s.visibility, s.color]; }))));
  await check("fits the screen", () => page(() => { const wide = document.documentElement.scrollWidth; if (wide > innerWidth) throw new Error(`${wide} px on ${innerWidth} px`); return `${wide} px`; }));
  await check("video to text", async () => { const [heard, took] = await read("talk.mp4", 240); right(heard); return `${took} s with the download: ${heard}`; });
  await picture("text");
  await check("again, with the model here", async () => { const [heard, took] = await read("talk.mp4", 90); right(heard); return `${took} s`; });
  await check("still there after loading again, and plays", async () => {
    await reload();
    await until("the text", () => !!document.querySelector("ol.text"), 30);
    await watch();
    return until("the player", () => { const v = document.querySelector("video"); return v && v.readyState >= 1 ? `${v.videoWidth} x ${v.videoHeight}, ${v.duration.toFixed(1)} s` : null; }, 20);
  });
  await press("Edit");
  await check("saves a clip", async () => { await press("Clip"); await press("15 s"); await wait(800); await picture("clip"); await press("Save clip"); return saved("the clip", 150); });
  await check("fits the screen while editing", () => page(() => { const wide = document.documentElement.scrollWidth; if (wide > innerWidth) throw new Error(`${wide} px on ${innerWidth} px`); return `${wide} px`; }));
  await check("saves the video without the pauses", async () => { await press("Cut"); await press("Cut pauses"); await wait(500); await press("Save video"); return saved("the video", 150); });
  await press("Done").catch(() => undefined);
  for (const name of readdirSync(media).filter((n) => n !== "talk.mp4").sort()) await check(`reads ${name}`, async () => { const [heard, took] = await read(name, 60); right(heard); return `${took} s`; });
  const wrong = await page(() => window.wrong);
  if (wrong.length) { failed++; log("FAILED errors in the page -", wrong.join(" | ")); }
} catch (error) {
  failed++;
  log("FAILED", error.message);
} finally {
  if (!phone) await ask("DELETE", "").catch(() => undefined);
  driver?.kill();
  web.close();
}
log(failed ? `${failed} failed` : "Everything works");
process.exit(failed ? 1 : 0);
