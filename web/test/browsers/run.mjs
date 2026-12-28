// Uses the public website in a real browser, the way a visitor does: turns speech into text, opens it again, and saves a clip and a changed video.
// node test/browsers/run.mjs <safari|iphone|ipad|chrome|firefox|edge> <folder with the recordings> <folder for what is saved>
// It speaks WebDriver itself, because that is the only way into real Safari, on a Mac and in the simulator of an iPhone.
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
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
const web = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  if (request.method === "POST") {
    const parts = [];
    request.on("data", (part) => parts.push(part)).on("end", () => { writeFileSync(join(out, path.split("/").pop()), Buffer.concat(parts)); response.end("ok"); });
    return;
  }
  let file = path.startsWith(`${BASE}media/`) ? join(media, path.split("/").pop()) : path.startsWith(BASE) ? join(SITE, path.slice(BASE.length)) : "";
  if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!file || !existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": statSync(file).size });
  createReadStream(file).pipe(response);
}).listen(0);
await new Promise((resolve) => web.on("listening", resolve));
const APP = `http://localhost:${web.address().port}${BASE}app/`;

// The browser

const PORT = 4790;
const phone = kind === "iphone" || kind === "ipad";
const DRIVERS = {
  chrome: ["chromedriver", [`--port=${PORT}`], { browserName: "chrome", "goog:chromeOptions": { args: ["--headless=new", "--window-size=1280,900"] } }],
  edge: ["msedgedriver", [`--port=${PORT}`], { browserName: "MicrosoftEdge", "ms:edgeOptions": { args: ["--headless=new", "--window-size=1280,900"] } }],
  firefox: ["geckodriver", ["--port", `${PORT}`], { browserName: "firefox", "moz:firefoxOptions": { args: ["-headless", "--width=1280", "--height=900"] } }],
  safari: ["safaridriver", ["-p", `${PORT}`], { browserName: "safari" }],
  iphone: ["safaridriver", ["-p", `${PORT}`], { browserName: "safari", platformName: "iOS", "safari:useSimulator": true, "safari:deviceType": "iPhone", ...(process.env.IOS && { "safari:platformVersion": process.env.IOS }), ...(process.env.UDID && { "safari:deviceUDID": process.env.UDID }) }],
};
DRIVERS.ipad = [DRIVERS.iphone[0], DRIVERS.iphone[1], { ...DRIVERS.iphone[2], "safari:deviceType": "iPad" }];
const [program, args, capabilities] = DRIVERS[kind];
const driver = spawn(process.env.DRIVER ?? program, args, { stdio: ["ignore", "ignore", "inherit"] });
let session = "";
const ask = async (method, path, body) => {
  const response = await fetch(`http://127.0.0.1:${PORT}${session}${path}`, { method, ...(method === "POST" && { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${value?.error}: ${String(value?.message).slice(0, 400)}`);
  return value;
};
/** Run a function in the page. */
const page = async (work, ...given) => {
  const result = await ask("POST", "/execute/async", {
    script: `const given = [...arguments], done = given.pop(); (async () => (${work})(...given))().then((value) => done({ value }), (e) => done({ error: String(e && e.message || e) }));`, args: given,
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
const picture = async (name) => writeFileSync(join(out, `${kind}-${name}.png`), Buffer.from(await ask("GET", "/screenshot"), "base64"));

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
    const bad = document.querySelector(".notice, [role=alert]");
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
  try { log("ok    ", name, "-", (await work()) ?? ""); } catch (error) {
    failed++;
    log("FAILED", name, "-", error.message);
    await picture(`failed-${name.replace(/\W+/g, "-")}`).catch(() => undefined);
  }
};
const EXPECTED = ["network", "computer", "message", "listening"];
const right = (heard) => { const lost = EXPECTED.filter((w) => !heard.toLowerCase().includes(w)); if (lost.length) throw new Error(`Missing ${lost.join(", ")} in: ${heard}`); };

try {
  for (let tries = 0; ; tries++) try { await ask("GET", "/status"); break; } catch (error) { if (tries > 40) throw error; await wait(500); }
  const { sessionId, capabilities: got } = await ask("POST", "/session", { capabilities: { alwaysMatch: capabilities } });
  session = `/session/${sessionId}`;
  log(got.browserName, got.browserVersion, got["safari:platformVersion"] ?? got.platformName);
  await ask("POST", "/timeouts", { script: 60000, pageLoad: 60000 });
  await ask("POST", "/url", { url: APP });
  await page(() => localStorage.setItem("textora.browser-settings", JSON.stringify({ stt_model: "quick", language: "en", translate: false })));
  // The page loads itself again once, to be allowed to use all cores
  await until("all cores", () => crossOriginIsolated, 20).catch(() => log("The page did not become isolated"));
  await ask("POST", "/refresh");
  await until("the app", () => !!document.querySelector("input[type=file]"), 30);
  await watch();
  log(JSON.stringify(await page(async () => ({
    isolated: crossOriginIsolated, cores: navigator.hardwareConcurrency, videoDecoder: "VideoDecoder" in window, videoEncoder: "VideoEncoder" in window, audioDecoder: "AudioDecoder" in window, audioEncoder: "AudioEncoder" in window,
    canvas: "OffscreenCanvas" in window, gpu: !!(await navigator.gpu?.requestAdapter().catch(() => null)), locks: !!navigator.locks, recorder: "MediaRecorder" in window, share: "share" in navigator, width: innerWidth,
  }))));

  await check("fits the screen", () => page(() => { const wide = document.documentElement.scrollWidth; if (wide > innerWidth) throw new Error(`${wide} px on ${innerWidth} px`); return `${wide} px`; }));
  await check("video to text", async () => { const [heard, took] = await read("talk.mp4", 240); right(heard); return `${took} s with the download: ${heard}`; });
  await picture("text");
  await check("again, with the model here", async () => { const [heard, took] = await read("talk.mp4", 90); right(heard); return `${took} s`; });
  await check("still there after loading again, and plays", async () => {
    await ask("POST", "/refresh");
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
  await ask("DELETE", "").catch(() => undefined);
  driver.kill();
  web.close();
}
log(failed ? `${failed} failed` : "Everything works");
process.exit(failed ? 1 : 0);
