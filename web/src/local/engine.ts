import { ApiError, type Artifact, type Job, type JobState, type Settings } from "../api";
import type { Engine } from "../server";
import type { Draft } from "./edit";
import { search } from "./find";
import { FORMATS, readSubtitles, type Written } from "./formats";
import { linesOf, type Line } from "./lines";
import { RATE, SMALL, STRONG, WHISPER } from "./known";
import { Live, type Captions } from "./live";
import { phrasesIn, spell } from "./phrases";
import type { QuickRequest } from "./quick.worker";
import type { SpeechEvent, SpeechRequest, Word } from "./speech.worker";
import type { Chapter } from "./meaning";
import { store, type Saved } from "./store";
import { closeTo, findChapters, forget, modelState, openModel, readAll, understood } from "./understand";
import type { VoicesEvent, VoicesRequest } from "./voices.worker";
import type { StrongRequest } from "./strong.worker";
import { SURE, type Elsewhere, type TinyRequest } from "./tinyasr/ask";
import { sentencesOf, translated } from "./translate";
import type { TranslateEvent, TranslateRequest } from "./translate.worker";
import type { Look, Plan } from "./clip";
import { cutLines, HIDDEN, hideLines, isIn, loudnessOf, wordsIn, type Loudness } from "./words";
import { zip } from "./zip";

/** The app without a server: the visitor's browser listens, writes and keeps everything. */

const EXTENSIONS = [".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".ts", ".mp3", ".m4a", ".wav", ".ogg", ".oga", ".opus", ".flac", ".aac", ".srt", ".vtt"];
const SUBTITLES = /\.(srt|vtt)$/i;

// The whole set is small, so it is kept in memory and written to the disk after each change
const texts = new Map<string, Saved>();
const isOpen = ({ job }: Saved) => !["COMPLETED", "FAILED", "CANCELLED"].includes(job.state);
const ready = store.all().then((all) => {
  // What is not finished starts again, because the page was closed while it worked on it
  for (const saved of all) texts.set(saved.job.id, isOpen(saved) ? { ...saved, job: { ...saved.job, state: "QUEUED", progress: null } } : saved);
  void work();
});
ready.catch(() => undefined);

async function own(id: string): Promise<Saved> {
  await ready;
  const saved = texts.get(id);
  if (!saved) throw new ApiError("This text isn't in this browser.", 404);
  return saved;
}

/** Replace a text. A new object each time, because the search remembers the words of the old one. */
async function change(saved: Saved, parts: Partial<Saved>): Promise<Saved> {
  const next = { ...(texts.get(saved.job.id) ?? saved), ...parts };
  texts.set(next.job.id, next);
  await store.put(next);
  return next;
}
const update = (saved: Saved, job: Partial<Job>) =>
  change(saved, { job: { ...(texts.get(saved.job.id) ?? saved).job, ...job, updated_at: new Date().toISOString() } });

/** Show a change without writing it to the disk each time. */
function show(id: string, job: Partial<Job>, lines?: Line[]): void {
  const saved = texts.get(id);
  if (saved) texts.set(id, { ...saved, ...(lines && { lines, says: lines.map(() => null) }), job: { ...saved.job, ...job } });
}

// Speech to text, one file at a time

// For English there is one fast model, "quick", and for 74 other languages there are small ones, "tiny". With a
// graphics chip there is a large one for 25 languages, "strong". Whisper knows more languages
type Kind = "quick" | "strong" | "tiny" | "whisper";
const MODELS: Record<string, string> = {
  quick: "onnx-community/whisper-base_timestamped",
  small: "onnx-community/whisper-small_timestamped", "large-v3": "onnx-community/whisper-large-v3-turbo_timestamped",
};

const hasGpu: Promise<boolean> = (async () => {
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  return !!adapter?.features.has("shader-f16");
})();

const workers = new Map<Kind, Worker>();
const used = new Set<Kind>();
let rest: ReturnType<typeof setTimeout> | undefined;
/** The models take a few hundred MB of memory, so they go when they are not used for a while. */
const REST = 15_000;
/** When nothing happens for so long while a file is read, it won't go on. */
const STUCK = 30_000;
let current: { id: string; stop: () => void } | null = null;

const FAILURES = { sound: "MEDIA_CORRUPT", model: "NETWORK_ERROR", speech: "SPEECH_FAILED" } as const;

async function work(): Promise<void> {
  if (current) return;
  const next = [...texts.values()].filter((t) => t.job.state === "QUEUED").sort((a, b) => a.job.created_at.localeCompare(b.job.created_at))[0];
  if (!next) return;
  const { id, metadata } = next.job;
  current = { id, stop: () => undefined };
  // Only one tab works at a time. Another one may have finished this meanwhile
  await navigator.locks.request("textora-work", () => transcribe(id, next, metadata));
  current = null;
  void work();
}

async function transcribe(id: string, next: Saved, metadata: Job["metadata"]): Promise<void> {
  const stored = await store.get(id).catch(() => next);
  if (!stored) return void texts.delete(id);
  if (!isOpen(stored)) return void texts.set(id, stored);
  if (texts.get(id)?.job.state !== "QUEUED") return;
  // Phones and laptops go to sleep otherwise, and the work stops
  const awake = await navigator.wakeLock?.request("screen").catch(() => null);
  try {
    const stored = async () => {
      const file = await store.media(id);
      if (!file) throw Object.assign(new Error("The file is no longer in this browser."), { reason: "sound" });
      return file;
    };
    const file = await stored();
    await update(next, { state: "AUDIO_EXTRACTION", progress: null });
    const words: Word[] = [];
    const phrases = phrasesIn(metadata.phrases ?? "");
    const hear = (event: SpeechEvent) => {
      if (event.type === "sound") show(id, { state: "AUDIO_EXTRACTION", progress: event.done });
      if (event.type === "model") show(id, { state: "MODEL_DOWNLOAD", progress: event.done });
      if (event.type === "words") {
        words.push(...spell(event.words, phrases));
        show(id, { state: "TRANSCRIBING", progress: event.done }, linesOf(words));
      }
      if (event.type === "done") show(id, {}, linesOf(words));
    };
    const language = await listen(file, metadata, hear).catch(async (error: { reason?: string }) => {
      if (error.reason !== "sound" || words.length || !texts.has(id) || texts.get(id)!.job.state === "CANCELLED") throw error;
      // Safari sometimes loses a stored file while it is read. A fresh copy of it works
      leaveEngines();
      return listen(await stored(), metadata, hear);
    });
    const lines = linesOf(words);
    if (!lines.length) throw Object.assign(new Error("Nobody seems to speak in this file."), { reason: "silent" });
    const again = (["quick", "strong"] as const).find((kind) => workers.has(kind));
    if (again) localStorage.setItem(HERE, again);
    else localStorage.removeItem(HERE);
    await change(next, { lines, says: lines.map(() => null), language: language.code, duration: language.duration });
    // From now on this works without internet
    void navigator.serviceWorker?.ready.then((r) => used.forEach((kind) => (kind === "strong" ? ["quick", "whisper"] : [kind]).forEach((files) => r.active?.postMessage(`keep ${files}`))));
    await update(next, { state: "COMPLETED", progress: 1, metadata: { ...metadata, language: language.code } });
  } catch (error) {
    if (texts.has(id) && texts.get(id)!.job.state !== "CANCELLED") {
      const { reason, message } = error as { reason?: keyof typeof FAILURES | "silent"; message: string };
      await update(next, { state: "FAILED", progress: null, error_code: reason === "silent" ? "QUALITY_FAILURE" : FAILURES[reason ?? "speech"], error_message: message }).catch(() => undefined);
    }
  } finally {
    await awake?.release().catch(() => undefined);
  }
}

/** The others leave the memory, except the one that is asked to stay beside it. */
function engineOf(kind: Kind, beside?: Kind): Worker {
  clearTimeout(rest);
  leaveEngines(kind, beside);
  let it = workers.get(kind);
  if (!it) {
    if (kind === "quick") it = new Worker(new URL("./quick.worker.ts", import.meta.url), { type: "module" });
    else if (kind === "strong") it = new Worker(new URL("./strong.worker.ts", import.meta.url), { type: "module" });
    else if (kind === "tiny") it = new Worker(new URL("./tinyasr/tiny.worker.ts", import.meta.url), { type: "module" });
    else it = new Worker(new URL("./speech.worker.ts", import.meta.url), { type: "module" });
    workers.set(kind, it);
    used.add(kind);
  }
  return it;
}
function leaveEngines(...stay: (Kind | undefined)[]): void {
  for (const [kind, it] of workers) if (!stay.includes(kind)) { it.terminate(); workers.delete(kind); }
}

const HERE = "textora-model-here";
/** Open the model of the last text while somebody still looks for their file. Nothing is downloaded here. */
function prepare(): void {
  const kind = localStorage.getItem(HERE);
  if (current || (kind !== "quick" && kind !== "strong")) return;
  engineOf(kind).postMessage("open" satisfies QuickRequest & StrongRequest);
  rest = setTimeout(() => { if (!current) leaveEngines(); }, REST);
}

interface Heard { code: string; duration: number }
/** The language, and the sound for the model that goes on. */
type Next = Pick<Elsewhere, "language" | "sure" | "sound">;

/** Let a model listen. It gives the work back when another one knows the language better. */
function run(kind: Kind, request: QuickRequest | StrongRequest | SpeechRequest | TinyRequest, on: (event: SpeechEvent) => void, beside?: Kind): Promise<Heard | Next | null> {
  return new Promise((resolve, reject) => {
    const running = engineOf(kind, beside);
    let stuck: ReturnType<typeof setTimeout> | undefined;
    const fail = (error: Error) => { clearTimeout(stuck); leaveEngines(); reject(error); };
    const reads = typeof request === "object" && ("file" in request || request.sound instanceof Blob);
    const wait = () => { clearTimeout(stuck); stuck = setTimeout(() => fail(Object.assign(new Error("The file could not be read to the end."), { reason: "sound" })), STUCK); };
    if (reads) wait();
    current!.stop = () => fail(new DOMException("Stopped", "AbortError"));
    running.onerror = (e) => fail(Object.assign(new Error(e.message || "The speech engine stopped."), { reason: "speech" }));
    running.onmessage = ({ data }: MessageEvent<SpeechEvent | Elsewhere | { type: "not English" }>) => {
      // Only while the file is read. What comes after that can take a while without a word
      if (reads && data.type === "sound" && data.done < 1) wait();
      else if (data.type !== "model") clearTimeout(stuck);
      if (data.type === "not English") return resolve(null);
      if (data.type === "elsewhere") return resolve(data);
      if (data.type === "error") return fail(Object.assign(new Error(data.message), { reason: data.reason }));
      on(data);
      if (data.type !== "done") return;
      rest = setTimeout(() => { if (!current) leaveEngines(); }, REST);
      resolve({ code: data.language ?? "unknown", duration: data.duration });
    };
    running.postMessage(request);
  });
}

async function listen(file: Blob, { stt_model = "quick", language = "auto", translate = false, phrases: typed = "" }: Job["metadata"], on: (event: SpeechEvent) => void): Promise<Heard> {
  const fast = stt_model === "quick";
  const phrases = phrasesIn(typed);
  // The smallest Whisper starts sooner on the processor than on the graphics chip
  const gpu = !fast && await hasGpu;
  let spoken = language === "auto" ? null : language;
  if ((fast || stt_model === "small") && !translate) {
    let sound: Blob | Int16Array = file;
    let sure = 1;
    const best: Kind = fast ? "quick" : "strong";
    if (!spoken) {
      // The better model may be open already, see prepare. The large one needs a while, so it starts now if it is here
      if (gpu && localStorage.getItem(HERE) === "strong") engineOf("strong").postMessage("open" satisfies StrongRequest);
      const heard = (await run("tiny", { sound, language: null, leave: fast ? [] : [...STRONG] }, on, best))!;
      if ("duration" in heard) return heard;
      ({ language: spoken, sure, sound } = heard);
    }
    // When it is not clear, the English model says whether this is English
    if (fast && (spoken === "en" || sure < SURE)) {
      const heard = await run("quick", { sound, check: spoken !== "en", phrases }, on);
      if (heard) return heard as Heard;
    }
    if (gpu && spoken && STRONG.has(spoken)) {
      const heard = (await run("strong", { sound, language: spoken, phrases }, on))!;
      if ("duration" in heard) return heard;
      // The graphics chip can't do it. The fast models are nearly as good as Whisper, and need seconds instead of minutes
      sound = heard.sound;
      if (spoken === "en") return (await run("quick", { sound, check: false, phrases }, on)) as Heard;
    }
    if (spoken && SMALL.has(spoken) && (fast || gpu || !STRONG.has(spoken))) return (await run("tiny", { sound, language: spoken }, on)) as Heard;
  }
  const heard = (await run("whisper", { file, model: MODELS[stt_model] ?? MODELS.quick!, language: spoken && WHISPER.has(spoken) ? spoken : null, translate, device: gpu ? "webgpu" : "wasm" }, on)) as Heard;
  return { ...heard, code: translate ? "en" : heard.code === "unknown" ? spoken ?? "unknown" : heard.code };
}

// Captions while a recording is made

export interface LiveState { captions: Captions; language: string | null; state: "waiting" | "downloading" | "listening" | "unknown language" | "failed"; done: number }
/** So much sound says which language it is. When it is not clear, it takes more. */
const TO_KNOW = 3 * RATE;
const TO_DECIDE = 8 * RATE;

function live({ language = "auto", phrases: typed = "" }: Settings, on: (state: LiveState) => void): { push: (sound: Int16Array) => void; stop: () => void } {
  const phrases = phrasesIn(typed);
  let now: LiveState = { captions: { words: [], likely: [], maybe: [] }, language: language === "auto" ? null : language, state: "waiting", done: 0 };
  let over = false;
  const tell = (part: Partial<LiveState>) => { now = { ...now, ...part }; if (!over) on(now); };
  /** Another model may stay open until the language is known. */
  const hear = async (kind: "quick" | "tiny", request: QuickRequest | TinyRequest, beside?: Kind) => {
    const words: Word[] = [];
    const heard = await run(kind, request, (event) => {
      if (event.type === "model" && event.done < 1) tell({ state: "downloading", done: event.done });
      if (event.type === "words") words.push(...event.words);
    }, beside);
    tell({ state: "listening" });
    return { heard, words: spell(words, phrases) };
  };
  const listen = async (sound: Int16Array, last: boolean): Promise<Word[] | null> => {
    if (!now.language) {
      if (sound.length < TO_KNOW && !last) return null;
      const { heard, words } = await hear("tiny", { sound: sound.slice(), language: null }, "quick");
      if (heard && "duration" in heard) { tell({ language: heard.code }); return words; }
      const { language: maybe, sure } = heard as Next;
      if (maybe !== "en" || sure < SURE) {
        const english = await hear("quick", { sound: sound.slice(), check: true, phrases }, "tiny");
        if (!english.heard) {
          if (sound.length < TO_DECIDE) return last ? [] : null;
          if (!maybe || maybe === "en") return last ? [] : null;
          tell({ language: maybe });
        } else {
          if (sound.length >= TO_DECIDE) tell({ language: "en" });
          return english.words;
        }
      } else tell({ language: "en" });
    }
    const spoken = now.language!;
    if (spoken === "en") return (await hear("quick", { sound: sound.slice(), check: false, phrases })).words;
    if (SMALL.has(spoken)) return (await hear("tiny", { sound: sound.slice(), language: spoken })).words;
    tell({ state: "unknown language" });
    captions.stop();
    return [];
  };
  const captions = new Live(listen, (next) => tell({ captions: next }));
  let halt = () => undefined as void;
  // It has the computer for itself. What is still to be written down goes on afterwards
  void navigator.locks.request("textora-work", async () => {
    if (over) return;
    const before = current;
    const mine = current = { id: "", stop: () => undefined };
    halt = () => mine.stop();
    try {
      if (now.language === "en") engineOf("quick").postMessage("open" satisfies QuickRequest);
      tell({ state: "listening" });
      await captions.run();
    } catch (error) {
      if (!over) { console.error(error); tell({ state: "failed" }); }
    } finally {
      current = before;
      clearTimeout(rest);
      rest = setTimeout(() => { if (!current) leaveEngines(); }, REST);
    }
  }).then(() => work());
  return {
    push: (sound) => { if (!over) captions.push(sound); },
    stop: () => {
      over = true;
      captions.stop();
      // The text itself goes on with the download, and shows it. What came so far is kept
      if (now.state === "downloading") halt();
    },
  };
}

// Who is speaking

interface Listening { state: "waiting" | "downloading" | "listening" | "failed" | "no model"; done: number; stop: () => void }
const listening = new Map<string, Listening>();
/** Remembered, so that the page can say whether a download is needed. */
const VOICES_HERE = "textora-voices";

async function findSpeakers(id: string): Promise<void> {
  const { lines, job } = await own(id);
  const file = await store.media(id);
  if (!file) throw new ApiError("The recording isn't in this browser.", 404);
  const now: Listening = { state: "waiting", done: 0, stop: () => listening.delete(id) };
  listening.set(id, now);
  // One thing at a time, together with writing down speech: both need the whole computer
  void navigator.locks.request("textora-work", async () => {
    if (listening.get(id) !== now) return;
    const gpu = await hasGpu;
    const says = await new Promise<(number | null)[] | null>((resolve) => {
      const voices = new Worker(new URL("./voices.worker.ts", import.meta.url), { type: "module" });
      const end = (result: (number | null)[] | null) => { voices.terminate(); resolve(result); };
      now.stop = () => { listening.delete(id); end(null); };
      voices.onerror = () => { now.state = "failed"; end(null); };
      voices.onmessage = ({ data }: MessageEvent<VoicesEvent>) => {
        if (data.type === "done") return end(data.says);
        if (data.type === "error") { now.state = data.reason === "model" ? "no model" : "failed"; return end(null); }
        if (data.type === "listening") localStorage.setItem(VOICES_HERE, "yes");
        now.state = data.type === "model" && !localStorage.getItem(VOICES_HERE) ? "downloading" : "listening";
        now.done = data.type === "model" && now.state === "listening" ? 0 : data.done;
      };
      voices.postMessage({ file, lines: lines.map(({ start, end: until }) => ({ start, end: until })), gpu } satisfies VoicesRequest);
    });
    const saved = texts.get(id);
    if (!says || !saved) return;
    listening.delete(id);
    // The lines were edited meanwhile, so the answer no longer fits
    if (saved.lines.length !== says.length) return void listening.set(id, { ...now, state: "failed" });
    const count = Math.max(-1, ...says.map((p) => p ?? -1)) + 1;
    await change(saved, { says, heard: true, people: Array.from({ length: count }, (_, i) => ({ id: i, name: `Speaker ${i + 1}`, named: false })), job: { ...saved.job, updated_at: job.updated_at } });
  });
}

// Files that were chosen, until submit says what to do with them
const chosen = new Map<string, File>();
const newId = () => crypto.randomUUID().replaceAll("-", "");

const ARTIFACTS: Record<string, Artifact["artifact_type"]> = { txt: "TRANSCRIPT_TXT", srt: "SRT", vtt: "VTT", json: "SEGMENTS_JSON" };

/** The text as it is shown: the original, or a translation. from says which line of the original each one was. */
function shownAs({ lines: all, says, language, translations, shown, hidden = [] }: Saved): { language: string; lines: Line[]; says: (number | null)[]; from: number[] } {
  // Before the translation, because that says the same in other words
  const lines = hideLines(all, hidden);
  const known = shown ? translations?.[shown] : undefined;
  if (!known) return { language, lines, says, from: lines.map((_, i) => i) };
  const sentences = sentencesOf(lines, says);
  const result = translated(lines, sentences, sentences.map((s) => known[s.text] ?? s.text));
  return { language: shown!, lines: result.lines, says: result.from.map((i) => says[i] ?? null), from: result.from };
}

async function written(id: string, withNames = true): Promise<Written> {
  const saved = { ...(await own(id)) };
  Object.assign(saved, shownAs(saved));
  const names = new Map(saved.people.map((p) => [p.id, p.name]));
  return {
    title: saved.job.metadata.title ?? "Text", language: saved.language, lines: saved.lines,
    ...(withNames && saved.people.length && { names: saved.says.map((p) => (p === null ? null : names.get(p) ?? null)) }),
  };
}

const done = () => new Response(null, { status: 204 });
const jobs = () => [...texts.values()].map((t) => t.job).sort((a, b) => b.created_at.localeCompare(a.created_at));
const finished = () => [...texts.values()].filter((t) => t.job.state === "COMPLETED");
const NOT_HERE = "This needs the installed version of Textora.";
const unavailable = () => Promise.reject(new ApiError(NOT_HERE, 409));

export const api: Engine = {
  session: async () => {
    await ready;
    return { role: "OWNER", requires_key: false, can_submit: true, can_delete: true, speech_to_text: true, max_upload_bytes: 8 * 1024 ** 3, upload_extensions: EXTENSIONS };
  },
  jobs: async () => { await ready; return jobs(); },
  job: async (id) => (await own(id)).job,
  artifacts: async (id) => { await own(id); return Object.entries(ARTIFACTS).map(([format, artifact_type]) => ({ id: format, artifact_type })); },
  artifactContent: async (id, format, _signal, withSpeakers = false) => new Response(FORMATS.find((f) => f.id === format)!.write(await written(id, withSpeakers))),
  cancel: async (id) => {
    await update(await own(id), { state: "CANCELLED", progress: null });
    if (current?.id === id) current.stop();
    return done();
  },
  setDate: async (id, date) => { await update(await own(id), { made: { date, from: date ? "you" : null } }); return done(); },
  remove: async (id) => {
    await own(id);
    texts.delete(id);
    forget(id);
    listening.get(id)?.stop();
    if (current?.id === id) current.stop();
    await store.remove(id);
    return done();
  },
  mediaLink: async (id) => {
    const file = await store.media(id);
    if (!file) throw new ApiError("The video isn't in this browser.", 404);
    return URL.createObjectURL(file);
  },

  speakers: async (id) => {
    const saved = await own(id);
    const { people, job, heard } = saved;
    const { says, lines } = shownAs(saved);
    const now = listening.get(id);
    return {
      model: now?.state === "downloading" ? "downloading" : now?.state === "no model" ? "failed" : now || localStorage.getItem(VOICES_HERE) ? "ready" : "missing",
      state: !now ? (people.length || heard ? "done" : "none") : now.state === "downloading" ? "listening" : now.state === "no model" ? "failed" : now.state,
      downloaded: now?.done ?? 0, progress: now?.done ?? null, can_edit: true, has_sound: job.has_media, lines: says,
      people: people.map((p) => ({ ...p, seconds: lines.reduce((sum, l, i) => sum + (says[i] === p.id ? l.end - l.start : 0), 0) })),
    };
  },
  findSpeakers: async (id) => { await findSpeakers(id); return done(); },
  forgetSpeakers: async (id) => { listening.get(id)?.stop(); const saved = await own(id); await change(saved, { people: [], heard: false, says: saved.lines.map(() => null) }); return done(); },
  nameSpeaker: async (id, person, name) => {
    const saved = await own(id);
    const same = name && saved.people.find((p) => p.id !== person && p.named && p.name.toLowerCase() === name.toLowerCase());
    await change(saved, {
      people: saved.people.filter((p) => p !== same).map((p) => (p.id === person ? { id: person, named: !!name, name: name || `Speaker ${person + 1}` } : p)),
      says: same ? saved.says.map((p) => (p === same.id ? person : p)) : saved.says,
    });
    return done();
  },
  assignSpeaker: async (id, [from, to], person) => {
    const saved = await own(id);
    // To the end of the sentence, because a translation can have fewer lines
    const places = shownAs(saved).from;
    const [first, last] = [places[from] ?? 0, (places[to + 1] ?? saved.lines.length) - 1];
    const next = person === "new" ? Math.max(-1, ...saved.people.map((p) => p.id)) + 1 : person;
    const says = saved.says.map((p, i) => (i >= first && i <= last ? next : p));
    const people = person === "new" ? [...saved.people, { id: next!, name: `Speaker ${next! + 1}`, named: false }] : saved.people;
    await change(saved, { says, people: people.filter((p) => says.includes(p.id)) });
    return done();
  },

  search: async (query, options) => { await ready; return search(finished(), query, options); },
  searchMeaning: async (query) => { await ready; return closeTo(finished(), query); },
  repeats: async () => ({ model: "unsupported", can_download: false, ready: false, compared: 0, waiting: 0, sentences: 0, repeats: [], videos: [] }),
  learningPath: unavailable,
  searchStatus: async () => {
    await ready;
    void readAll(finished);
    const count = finished().length;
    return { ...modelState(), can_download: true, videos: count, finished_videos: count, passages: count, understood: understood(finished()) };
  },
  downloadSearchModel: async () => { void openModel().then(() => readAll(finished), () => undefined); return done(); },
  askStatus: unavailable,
  downloadAnswerModel: unavailable,
  ask: () => { throw new ApiError(NOT_HERE, 409); },
  thenVsNow: () => { throw new ApiError(NOT_HERE, 409); },

  upload: async (file, onProgress) => {
    await ready;
    const id = newId();
    chosen.set(id, file);
    onProgress(1);
    return id;
  },
  submit: async (source, settings, title) => {
    await ready;
    // Trying a failed one again uses the file that is already here
    const file = chosen.get(source) ?? await store.media(source);
    if (!file) throw new ApiError("The file is no longer in this browser. Choose it again.", 404);
    chosen.delete(source);
    const old = texts.get(source);
    const name = title ?? "Recording";
    const now = new Date().toISOString();
    const subtitles = file instanceof File && SUBTITLES.test(file.name);
    const lines = subtitles ? readSubtitles(await file.text()) : [];
    if (subtitles && !lines.length) throw new ApiError("There are no subtitles in this file.", 422);
    if (!subtitles) {
      // Ask the browser to keep this when the disk gets full
      void navigator.storage?.persist?.();
      if (!old) await store.putMedia(source, file);
    }
    const { language, stt_model, translate, phrases } = settings;
    const job: Job = {
      id: source, source_uri: source, state: (subtitles ? "COMPLETED" : "QUEUED") satisfies JobState, progress: null, created_at: old?.job.created_at ?? now, updated_at: now,
      error_code: null, error_message: null, has_media: !subtitles, made: { date: null, from: null }, metadata: { title: name, language, stt_model, translate, ...(phrases && { phrases }) },
    };
    const saved: Saved = { job, language: subtitles && language !== "auto" ? language : "unknown", lines, duration: lines.at(-1)?.end ?? 0, people: [], says: lines.map(() => null) };
    texts.set(source, saved);
    await store.put(saved);
    void work();
    return job;
  },
};

// What only the website can do

async function rename(id: string, title: string): Promise<void> {
  const saved = await own(id);
  await update(saved, { metadata: { ...saved.job.metadata, title } });
}
/** The lines that are written so far, while the browser still listens. */
const linesSoFar = (id: string): Line[] => texts.get(id)?.lines ?? [];

/** A new recording. What is hidden is never in it, whatever else is asked for. */
async function made(id: string, { cut, subtitles }: { cut: boolean; subtitles: boolean }, onProgress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  const [file, { lines }, { cuts = [], hidden = [] }] = await Promise.all([store.media(id), written(id), own(id)]);
  if (!file) throw new Error("The video isn't in this browser.");
  return (await import("./make")).make(file, { cuts: cut ? cuts : [], hidden, subtitles: !subtitles ? null : cut ? cutLines(lines, cuts).lines : lines }, onProgress, signal);
}

/** A short clip in another shape. The plan says which part, and what is hidden is hidden here too. */
async function clip(id: string, plan: Plan, look: Look, onProgress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  const [file, { hidden = [] }] = await Promise.all([store.media(id), own(id)]);
  if (!file) throw new Error("The recording isn't in this browser.");
  const { makeClip } = await import("./makeClip");
  return makeClip(file, plan, look, hidden, heardAs?.id === id ? heardAs.loudness : null, onProgress, signal);
}

let heardAs: { id: string; loudness: Loudness } | null = null;
/** How loud the recording is at each moment, to find pauses and quiet places to cut. */
async function loudness(id: string): Promise<Loudness> {
  if (heardAs?.id === id) return heardAs.loudness;
  const file = await store.media(id);
  if (!file) throw new Error("The recording isn't in this browser.");
  const { RATE, readSound } = await import("./sound");
  heardAs = { id, loudness: loudnessOf(await readSound(file, () => undefined), RATE) };
  return heardAs.loudness;
}

/** The titles of chapters are taken from the text, so what is hidden there is hidden here. */
function safeChapters({ chapters, lines, hidden = [] }: Saved): Chapter[] | null {
  if (!chapters || !hidden.length) return chapters ?? null;
  const secret = [...new Set(lines.flatMap(wordsIn).filter((w) => isIn(hidden, w)).map((w) => w.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "")))].filter(Boolean);
  return chapters.map((c) => ({ ...c, title: c.title.split(/(\s+)/).map((w) => (secret.includes(w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "")) ? HIDDEN : w)).join("") }));
}

let translating: (() => void) | null = null;
/** Translate a text, and show it in that language. What is translated already is not done again. */
async function translate(id: string, to: string, on: (step: "model" | "text", done: number) => void): Promise<void> {
  const saved = await own(id);
  const all = [...new Set(sentencesOf(hideLines(saved.lines, saved.hidden ?? []), saved.says).map((s) => s.text))];
  const known = { ...saved.translations?.[to] };
  const missing = all.filter((text) => !(text in known));
  const keep = async (shown?: string) => { const now = await own(id); await change(now, { translations: { ...now.translations, [to]: { ...known } }, ...(shown && { shown }) }); };
  if (missing.length) {
    on("model", 0);
    try {
      await new Promise<void>((resolve, reject) => {
        const worker = new Worker(new URL("./translate.worker.ts", import.meta.url), { type: "module" });
        const end = (error?: Error) => { worker.terminate(); translating = null; if (error) reject(error); else resolve(); };
        translating = () => end(new DOMException("Stopped", "AbortError"));
        worker.onerror = (e) => end(new Error(e.message || "The translation stopped."));
        worker.onmessage = ({ data }: MessageEvent<TranslateEvent>) => {
          if (data.type === "model") on("model", data.done);
          if (data.type === "sentences") {
            data.texts.forEach((text, i) => { known[missing[data.at + i]!] = text; });
            on("text", Math.min(1, (data.at + data.texts.length) / missing.length));
          }
          if (data.type === "done") end();
          if (data.type === "error") end(new Error("The translation couldn't be made. Check the internet connection, then try again."));
        };
        worker.postMessage({ from: saved.language, to, sentences: missing } satisfies TranslateRequest);
      });
    } finally {
      if (texts.has(id)) await keep();
    }
  }
  await keep(to);
}

/** All finished texts in one ZIP. */
async function everything(format: string): Promise<Blob> {
  const { write } = FORMATS.find((f) => f.id === format)!;
  const files: Record<string, Uint8Array> = {};
  for (const { job } of finished()) {
    const name = (job.metadata.title ?? "Text").replace(/[\\/:*?"<>|]/g, "").trim() || "Text";
    let path = `${name}.${format}`;
    for (let i = 2; path in files; i++) path = `${name} ${i}.${format}`;
    files[path] = new Uint8Array(await write(await written(job.id)).arrayBuffer());
  }
  return zip(files);
}

export const local = {
  formats: FORMATS.map(({ id, name, about }) => ({ id, name, about })),
  /** With cut it is the text of the recording after the cuts, with its new times. */
  write: async (id: string, format: string, withNames: boolean, cut = false) => {
    const all = await written(id, withNames);
    const left = cut ? cutLines(all.lines, (await own(id)).cuts ?? []) : null;
    return FORMATS.find((f) => f.id === format)!.write(left ? { ...all, lines: left.lines, ...(all.names && { names: left.from.map((i) => all.names![i]!) }) } : all);
  },
  draft: async (id: string): Promise<Draft & { language: string }> => { const { lines, says, language, cuts, hidden } = await own(id); return { lines, says, language, cuts, hidden }; },
  save: async (id: string, { lines, says, cuts, hidden }: Draft) => { await change(await own(id), { lines, says, cuts, hidden }); },
  languages: async (id: string) => {
    const { language, shown, translations, lines, says, hidden = [] } = await own(id);
    const all = sentencesOf(hideLines(lines, hidden), says);
    return { language, shown: shown ?? null, done: Object.keys(translations ?? {}).filter((to) => all.every((s) => s.text in translations![to]!)) };
  },
  /** Show the text in a language that it is translated to, or the original. */
  show: async (id: string, shown: string | null) => { await change(await own(id), { shown }); },
  setLanguage: async (id: string, language: string) => { await change(await own(id), { language }); },
  translate, stopTranslating: () => translating?.(),
  meaning: modelState,
  chapters: async (id: string): Promise<Chapter[] | null> => safeChapters(await own(id)),
  setChapters: async (id: string, chapters: Chapter[]) => { await change(await own(id), { chapters }); },
  async findChapters(id: string, onProgress: (done: number) => void): Promise<Chapter[]> {
    const saved = await own(id);
    const chapters = await findChapters(saved, onProgress);
    return safeChapters(await change(saved, { chapters }))!;
  },
  rename, linesSoFar, hasGpu, prepare, live, make: made, clip, loudness, everything,
};
