import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type Job, type Session, type Settings } from "../api";

const LANGUAGES: [string, string][] = [
  ["auto", "Detect"], ["ar", "Arabic"], ["bn", "Bengali"], ["zh", "Chinese"], ["nl", "Dutch"], ["en", "English"],
  ["fr", "French"], ["de", "German"], ["hi", "Hindi"], ["id", "Indonesian"], ["it", "Italian"], ["ja", "Japanese"],
  ["ko", "Korean"], ["pl", "Polish"], ["pt", "Portuguese"], ["ru", "Russian"], ["es", "Spanish"], ["ta", "Tamil"],
  ["te", "Telugu"], ["tr", "Turkish"], ["uk", "Ukrainian"], ["ur", "Urdu"], ["vi", "Vietnamese"],
];
const MODELS: [string, string][] = [
  ["tiny", "Fastest"], ["base", "Fast"], ["small", "Balanced"], ["medium", "Accurate"], ["large-v3", "Most accurate"],
];
const SAVED = "textora.settings";

function savedSettings(): Settings {
  const defaults = { language: "auto", stt_model: "base" };
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as Partial<Settings>;
    return {
      language: LANGUAGES.some(([v]) => v === saved.language) ? saved.language! : defaults.language,
      stt_model: MODELS.some(([v]) => v === saved.stt_model) ? saved.stt_model! : defaults.stt_model,
    };
  } catch {
    return defaults;
  }
}

const YOUTUBE_LINK = /^(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/|youtu\.be\/)\S+$/i;
const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

export function Intake({ session, initialLink, onAdded }: { session: Session; initialLink: string; onAdded: (job: Job) => void }) {
  const [link, setLink] = useState(initialLink);
  const [settings, setSettings] = useState(savedSettings);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [upload, setUpload] = useState<{ name: string; done: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  const change = (part: Partial<Settings>) => {
    const next = { ...settings, ...part };
    setSettings(next);
    localStorage.setItem(SAVED, JSON.stringify(next));
  };

  const report = (e: unknown) => {
    if (!(e instanceof DOMException && e.name === "AbortError")) setError((e as Error).message);
  };

  const sendLink = async (event: FormEvent) => {
    event.preventDefault();
    const value = link.trim();
    if (!YOUTUBE_LINK.test(value)) {
      return setError(value ? "Only YouTube links work here. For other videos, choose the file." : "Paste a YouTube link, or choose a video file.");
    }
    setSending(true);
    try {
      onAdded(await api.submit(/^https?:/i.test(value) ? value : `https://${value}`, settings));
    } catch (e) {
      report(e);
      setSending(false);
    }
  };

  const sendFile = async (file: File) => {
    if (upload || sending) return;
    const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!session.upload_extensions.includes(extension)) {
      return setError(`Textora can't open ${extension.startsWith(".") ? extension.slice(1).toUpperCase() : "this kind of"} files yet. Use a video such as MP4, MOV, MKV or WebM.`);
    }
    if (file.size > session.max_upload_bytes) {
      return setError(`This file is too large. The limit is ${Math.floor(session.max_upload_bytes / 1024 ** 3)} GB.`);
    }
    setError(null);
    abort.current = new AbortController();
    setUpload({ name: file.name, done: 0 });
    try {
      const id = await api.upload(file, (done) => setUpload({ name: file.name, done }), abort.current.signal);
      onAdded(await api.submit(id, settings, file.name.slice(0, file.name.lastIndexOf(".")).slice(0, 200) || undefined));
    } catch (e) {
      report(e);
      setUpload(null);
    }
  };

  const canUpload = session.can_submit && session.speech_to_text;
  const latest = useRef(sendFile);
  latest.current = sendFile;
  useEffect(() => {
    if (!canUpload) return;
    let depth = 0;
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const file = e.dataTransfer?.files[0];
      if (file) void latest.current(file);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, [canUpload]);
  // Leaving the page stops an unfinished upload
  useEffect(() => () => abort.current?.abort(), []);

  if (!session.can_submit) {
    return (
      <>
        <h1>Read the transcripts</h1>
        <p className="lede">Your key can open finished videos, but not add new ones.</p>
      </>
    );
  }

  if (upload) {
    const percent = Math.round(upload.done * 100);
    return (
      <>
        <h1>{percent < 100 ? "Uploading" : "Almost there"}</h1>
        <p className="lede">{upload.name}</p>
        <div className="meter" role="progressbar" aria-label="Upload" aria-valuenow={percent}><span style={{ transform: `scaleX(${upload.done})` }} /></div>
        <p className="under">{percent}% uploaded. Keep this page open until it's done.</p>
        <button className="button plain" onClick={() => abort.current?.abort()}>Cancel upload</button>
      </>
    );
  }

  return (
    <>
      {dragging && <div className="drop" aria-hidden="true" />}
      <h1>{dragging ? "Drop it anywhere" : "Turn a video into text"}</h1>
      <p className="lede">Read it, search it, and take it with you as text or subtitles.</p>
      <form className="intake" onSubmit={sendLink} noValidate>
        <div className="field">
          <label htmlFor="link">YouTube link</label>
          <div className="joined">
            <input id="link" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://youtube.com/watch?v=" value={link}
              aria-invalid={!!error} aria-describedby={error ? "intake-error" : undefined}
              onChange={(e) => { setLink(e.target.value); setError(null); }} />
            <button className="button" disabled={sending}>{sending ? "Adding" : "Get the text"}</button>
          </div>
        </div>
        {error && <p id="intake-error" className="error" role="alert">{error}</p>}
        <div className="file">
          <button type="button" className="button plain" disabled={!canUpload || sending} onClick={() => picker.current?.click()}>Choose a video file</button>
          <input ref={picker} type="file" hidden accept={session.upload_extensions.join(",")}
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void sendFile(file); }} />
          {canUpload ? <p className="hint-drop">or drop one on this page</p> : (
            <p>To use video files, the server needs the speech add-on: <code>pip install "textora-engine[stt]"</code></p>
          )}
        </div>
        <div className="settings">
          <label>Spoken language
            <select value={settings.language} onChange={(e) => change({ language: e.target.value })}>
              {LANGUAGES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          <label>Accuracy for files
            <select value={settings.stt_model} disabled={!canUpload} onChange={(e) => change({ stt_model: e.target.value })}>
              {MODELS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
        </div>
      </form>
    </>
  );
}
