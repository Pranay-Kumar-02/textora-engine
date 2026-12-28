import { useEffect, useRef, useState } from "react";
import { api, local, type Job, type Session, type Settings } from "../api";
import { clock, languageName } from "../format";
import { Captions } from "./Captions";
import type { LiveState } from "./engine";
import { SMALL, STRONG, WHISPER } from "./known";
import { canRecord, canRecordTab, record, type Recording, type Source } from "./recorder";

/** The start of the version that runs inside the browser: files, recordings and how to listen to them. */

const LANGUAGES = [...new Set([...WHISPER, ...SMALL.keys()])].map((code) => [code, code === "jw" ? "Javanese" : languageName(code) ?? code] as const).sort((a, b) => a[1].localeCompare(b[1], "en"));

/** The size of the download in MB, with a graphics chip and without. */
const MODELS: { id: string; name: string; gpu: number; cpu: number | null }[] = [
  { id: "quick", name: "Fast", gpu: 77, cpu: 77 },
  { id: "small", name: "Accurate", gpu: 322, cpu: 249 },
  { id: "large-v3", name: "Whisper large", gpu: 564, cpu: null },
];
const SAVED = "textora.browser-settings";
const CAPTIONS = "textora.captions";
const savedCaptions = () => { try { return localStorage.getItem(CAPTIONS) !== "no"; } catch { return true; } };

function savedSettings(): Settings {
  const settings: Settings = { language: "auto", stt_model: "quick", translate: false };
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as Partial<Settings>;
    if (LANGUAGES.some(([code]) => code === saved.language)) settings.language = saved.language!;
    if (MODELS.some(({ id }) => id === saved.stt_model)) settings.stt_model = saved.stt_model!;
    settings.translate = saved.translate === true;
    if (typeof saved.phrases === "string") settings.phrases = saved.phrases;
  } catch {
    // Without storage the settings start fresh each time
  }
  return settings;
}

const WAYS: { source: Source; name: string; about: string }[] = [
  { source: "voice", name: "Microphone", about: "Speak, or record a talk in the room" },
  { source: "tab", name: "Sound of a tab", about: "A video, lecture or radio that plays in another tab" },
  { source: "call", name: "Both sides of a call", about: "A call in another tab, with your microphone" },
];

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

type Follow = (on: (state: LiveState) => void) => void;

function Recorder({ recording, source, follow, onDone, onCancel }: { recording: Recording; source: Source; follow: Follow | null; onDone: () => void; onCancel: () => void }) {
  const bars = useRef<HTMLDivElement>(null);
  const [captions, setCaptions] = useState<LiveState | null>(null);
  useEffect(() => follow?.(setCaptions), [follow]);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const began = performance.now();
    const levels = new Array<number>(48).fill(0);
    const timer = setInterval(() => {
      setSeconds((performance.now() - began) / 1000);
      levels.push(recording.level());
      levels.shift();
      levels.forEach((level, i) => { (bars.current!.children[i] as HTMLElement).style.transform = `scaleY(${Math.max(0.04, level)})`; });
    }, 80);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => { clearInterval(timer); removeEventListener("beforeunload", warn); };
  }, [recording]);
  return (
    <>
      <h1>Recording</h1>
      <p className="lede">{WAYS.find((w) => w.source === source)!.name}. It stays in this browser.</p>
      <div className={follow ? "wave low" : "wave"} ref={bars} aria-hidden="true">{Array.from({ length: 48 }, (_, i) => <span key={i} />)}</div>
      <p className="timer" role="timer">{clock(seconds)}</p>
      {captions && <Captions live={captions}><button type="button" className="button" onClick={onDone}>Stop and write it down</button></Captions>}
      <div className="actions">
        <button className="button" onClick={onDone}>Stop and write it down</button>
        <button className="quiet" onClick={onCancel}>Throw away</button>
      </div>
    </>
  );
}

export default function Studio({ session, onAdded }: { session: Session; onAdded: (job: Job, open: boolean) => void }) {
  const [settings, setSettings] = useState(savedSettings);
  const [gpu, setGpu] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [live, setLive] = useState<{ recording: Recording; source: Source; follow: Follow | null } | null>(null);
  const [captions, setCaptions] = useState(savedCaptions);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => void local!.hasGpu.then(setGpu), []);
  const models = MODELS.filter((m) => gpu !== false || m.cpu !== null);
  const model = models.find((m) => m.id === settings.stt_model) ?? models.find((m) => m.id === "small")!;

  // The fast models, see listen in engine.ts
  const { language, translate } = settings;
  const quick = model.id === "quick" && !translate && (language === "auto" || language === "en" || SMALL.has(language));
  const large = model.id === "small" && !translate && ((gpu && (language === "auto" || STRONG.has(language))) || (SMALL.has(language) && !STRONG.has(language)));
  const small = SMALL.has(language) && !(large && STRONG.has(language));
  const size = small ? "40 MB" : large ? (language === "auto" ? "408 MB for most European languages or 45 MB for most others" : "402 MB") : language === "auto" ? "107 MB for English or 45 MB for most other languages" : "101 MB";

  const change = (part: Partial<Settings>) => {
    const next = { ...settings, ...part };
    // The fast models know a few languages that Whisper doesn't
    if (!WHISPER.has(next.language) && (next.stt_model === "large-v3" || next.translate)) next.language = "auto";
    setSettings(next);
    try { localStorage.setItem(SAVED, JSON.stringify(next)); } catch { /* Only for this visit then */ }
  };

  const send = async (files: File[]) => {
    if (busy || !files.length) return;
    setError(null);
    setBusy(true);
    const problems: string[] = [];
    let added = 0;
    for (const file of files) {
      const dot = file.name.lastIndexOf(".");
      const extension = file.name.slice(dot).toLowerCase();
      try {
        if (!session.upload_extensions.includes(extension)) throw new Error("Textora can't open this kind of file. Use a video, a sound file, or subtitles in SRT or VTT.");
        const id = await api.upload(file, () => undefined, new AbortController().signal);
        const job = await api.submit(id, { ...settings, stt_model: model.id }, file.name.slice(0, dot).slice(0, 200) || undefined);
        added++;
        onAdded(job, files.length === 1);
      } catch (e) {
        problems.push(files.length > 1 ? `${file.name}: ${(e as Error).message}` : (e as Error).message);
      }
    }
    setError(problems.join(" ") || null);
    if (files.length > 1 || !added) setBusy(false);
  };

  const latest = useRef(send);
  latest.current = send;
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      void latest.current([...e.dataTransfer!.files]);
    };
    const paste = (e: ClipboardEvent) => { if (e.clipboardData?.files.length) void latest.current([...e.clipboardData.files]); };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    addEventListener("paste", paste);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
      removeEventListener("paste", paste);
    };
  }, []);

  // Leaving the page ends a recording that is not finished
  const running = useRef<Recording | null>(null);
  running.current = live?.recording ?? null;
  const captioned = useRef<{ stop: () => void } | null>(null);
  const endCaptions = () => { captioned.current?.stop(); captioned.current = null; };
  useEffect(() => () => { running.current?.cancel(); endCaptions(); }, []);

  const finish = async () => {
    const recording = running.current;
    if (!recording) return;
    running.current = null;
    endCaptions();
    setLive(null);
    await latest.current([await recording.stop()]);
  };
  const begin = async (source: Source) => {
    setError(null);
    if (!captions) local!.prepare();
    // The models get ready while the browser asks for the microphone
    let show: (state: LiveState) => void = () => undefined;
    let last: LiveState | null = null;
    try {
      const spoken = captions ? local!.live(settings, (state) => { last = state; show(state); }) : null;
      captioned.current = spoken;
      const recording = await record(source, () => void finish(), spoken?.push);
      setLive({ source, recording, follow: spoken && ((on) => { show = on; if (last) on(last); }) });
    } catch (e) {
      endCaptions();
      setError((e as Error).message);
    }
  };

  if (live) {
    return <Recorder {...live} onDone={() => void finish()} onCancel={() => { live.recording.cancel(); endCaptions(); running.current = null; setLive(null); }} />;
  }

  return (
    <>
      {dragging && <div className="drop" aria-hidden="true" />}
      <h1>{dragging ? "Drop it anywhere" : "Turn speech into text"}</h1>
      <p className="lede">Free, without an account. Your files are never uploaded, this browser does the work itself.</p>
      <div className="intake">
        <div className="file">
          <button type="button" className="button" disabled={busy} onClick={() => { local!.prepare(); picker.current?.click(); }}>{busy ? "Adding" : "Choose files"}</button>
          <input ref={picker} type="file" hidden multiple accept={`video/*,audio/*,${session.upload_extensions.join(",")}`}
            onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; void send(files); }} />
          <p>Video, sound or subtitles<span className="hint-drop">, or drop them here</span></p>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {canRecord && (
          <div className="field">
            <h2 className="label">Or record</h2>
            <ul className="from-where">
              {WAYS.filter((w) => w.source === "voice" || canRecordTab).map(({ source, name, about }) => (
                <li key={source}><button type="button" disabled={busy} onPointerEnter={() => local!.prepare()} onFocus={() => local!.prepare()} onClick={() => void begin(source)}><strong>{name}</strong><span>{about}</span></button></li>
              ))}
            </ul>
            <label className="tick">
              <input type="checkbox" checked={captions} onChange={(e) => { setCaptions(e.target.checked); try { localStorage.setItem(CAPTIONS, e.target.checked ? "yes" : "no"); } catch { /* Only for this visit then */ } }} />
              Show live captions while recording
            </label>
            {captions && !quick && <p className="soft">They use the Fast model. The first time, that is {SMALL.has(language) ? "40 MB" : language === "en" ? "101 MB" : "up to 107 MB"} more to download.</p>}
          </div>
        )}
        <div className="settings">
          <label>Spoken language
            <select value={settings.language} onChange={(e) => change({ language: e.target.value })}>
              <option value="auto">Detect</option>
              {LANGUAGES.filter(([code]) => WHISPER.has(code) || (model.id !== "large-v3" && !settings.translate)).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </select>
          </label>
          <label>Write it in
            <select value={settings.translate ? "en" : ""} onChange={(e) => change({ translate: e.target.value === "en" })}>
              <option value="">As spoken</option>
              <option value="en">English</option>
            </select>
          </label>
          <label>Accuracy
            <select value={model.id} onChange={(e) => change({ stt_model: e.target.value })}>
              {models.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="wide">Names or words to expect
            <input type="text" dir="auto" maxLength={4000} autoComplete="off" spellCheck={false} placeholder="Ngozi Adeyemi, Textora" value={settings.phrases ?? ""} onChange={(e) => change({ phrases: e.target.value })} />
          </label>
        </div>
        {gpu !== null && (
          <p className="soft">
            {quick || large
              ? `The first time, the browser downloads the speech model, about ${size}. After that it stays here, and minutes of speech take seconds.`
              : `The first time, the browser downloads the speech model for this, about ${gpu ? model.gpu : model.cpu} MB. After that it stays here.`}
            {!gpu && !quick && !large && " This browser can't use the graphics chip, so it will be slower. Chrome or Edge on a computer is fastest."}
            {settings.translate && model.id === "large-v3" && " This model writes down speech but doesn't translate. Choose Accurate for English."}
          </p>
        )}
      </div>
    </>
  );
}
