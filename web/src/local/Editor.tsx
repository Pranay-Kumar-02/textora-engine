import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { local } from "../api";
import { clock } from "../format";
import { drop, join, removeFillers, replace, setText, setTime, shift, speed, split, TOO_FAST, type Draft } from "./edit";
import type { Line } from "./lines";
import WordWork, { type Mode } from "./WordWork";

const exact = (seconds: number) => `${clock(seconds)}.${Math.floor((seconds % 1) * 10)}`;
/** "1:02.5" or "62.5" in seconds. */
const read = (text: string) => (/^\s*(?:\d+:){0,2}\d+(?:[.,]\d+)?\s*$/.test(text) ? text.replace(",", ".").split(":").reduce((sum, part) => sum * 60 + Number(part), 0) : NaN);

interface Actions {
  text: (i: number, text: string) => void;
  time: (i: number, part: "start" | "end", text: string) => void;
  split: (i: number, at: number) => void;
  join: (i: number) => void;
  drop: (i: number) => void;
  play: (seconds: number) => void;
}

const Time = ({ value, label, onChange }: { value: number; label: string; onChange: (text: string) => void }) => (
  <input key={value} className="time" aria-label={label} defaultValue={exact(value)} inputMode="decimal"
    onBlur={(e) => { if (e.target.value !== exact(value)) { onChange(e.target.value); e.target.value = exact(value); } }}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
);

const Row = memo(function Row({ line, i, now, actions }: { line: Line; i: number; now: boolean; actions: Actions }) {
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart: at, selectionEnd: to } = e.currentTarget;
    if (e.key === "Enter") { e.preventDefault(); actions.split(i, at); }
    else if (e.key === "Backspace" && at === 0 && to === 0 && i > 0) { e.preventDefault(); actions.join(i); }
  };
  const fast = speed(line) > TOO_FAST;
  return (
    <li className={now ? "now" : undefined}>
      <div className="times">
        <Time value={line.start} label={`Line ${i + 1} starts at`} onChange={(t) => actions.time(i, "start", t)} />
        <Time value={line.end} label={`Line ${i + 1} ends at`} onChange={(t) => actions.time(i, "end", t)} />
      </div>
      <textarea dir="auto" rows={1} aria-label={`Line ${i + 1}`} value={line.text} onFocus={() => actions.play(line.start)}
        onChange={(e) => actions.text(i, e.target.value.replace(/\n/g, " "))} onKeyDown={keys} />
      <button className="quiet" aria-label={`Delete line ${i + 1}`} onClick={() => actions.drop(i)}>Delete</button>
      {fast && <p className="fast">Too fast to read as a subtitle. Split it, or give it more time.</p>}
    </li>
  );
});

const MODES: [Mode | "write", string][] = [["write", "Write"], ["check", "Check words"], ["cut", "Cut"], ["clip", "Clip"], ["hide", "Hide private"]];

interface Props {
  jobId: string;
  name: string;
  video: RefObject<HTMLVideoElement | null>;
  hasMedia: boolean;
  canPlay: boolean;
  hasPicture: boolean;
  time: number | null;
  onPlay: (seconds: number) => void;
  onDone: () => void;
  onError: (error: unknown) => void;
}

/** Correct the text, its times and where its lines break. Every change is kept at once, and can be undone. */
export default function Editor({ jobId, name, video, hasMedia, canPlay, hasPicture, time, onPlay, onDone, onError }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [language, setLanguage] = useState("unknown");
  const [mode, setMode] = useState<Mode | "write">("write");
  const past = useRef<Draft[]>([]);
  const future = useRef<Draft[]>([]);
  const lastKey = useRef("");
  const [find, setFind] = useState("");
  const [by, setBy] = useState("");
  const [whole, setWhole] = useState(true);
  const [move, setMove] = useState("0.5");
  const [note, setNote] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const cursor = useRef<{ line: number; at: number } | null>(null);

  useEffect(() => void local!.draft(jobId).then(({ language: code, ...text }) => { setLanguage(code); setDraft(text); }, onError), [jobId, onError]);

  // Written a moment after the last key, and always before the editor closes
  const unsaved = useRef<Draft | null>(null);
  const save = useCallback(async () => {
    const next = unsaved.current;
    unsaved.current = null;
    if (next) await local!.save(jobId, next).catch(onError);
  }, [jobId, onError]);
  useEffect(() => {
    if (!unsaved.current) return;
    const timer = setTimeout(() => void save(), 400);
    return () => clearTimeout(timer);
  }, [draft, save]);
  useEffect(() => {
    const leave = () => void save();
    addEventListener("pagehide", leave);
    return () => { removeEventListener("pagehide", leave); void save(); };
  }, [save]);

  /** Typing in one line is one step back, not one for each letter. */
  const apply = useCallback((change: (draft: Draft) => Draft, key = "") => {
    setDraft((now) => {
      if (!now) return now;
      const next = change(now);
      if (next === now) return now;
      if (!key || key !== lastKey.current) past.current = [...past.current.slice(-99), now];
      lastKey.current = key;
      future.current = [];
      unsaved.current = next;
      return next;
    });
  }, []);
  const travel = useCallback((from: typeof past, to: typeof past) => {
    setDraft((now) => {
      const next = from.current.at(-1);
      if (!now || !next) return now;
      from.current = from.current.slice(0, -1);
      to.current = [...to.current, now];
      lastKey.current = "";
      unsaved.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    const keys = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      if (e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      if (key === "y" || e.shiftKey) travel(future, past);
      else travel(past, future);
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, [travel]);

  useEffect(() => {
    const at = cursor.current;
    cursor.current = null;
    const field = at && list.current?.children[at.line]?.querySelector("textarea");
    if (!field) return;
    field.focus();
    field.setSelectionRange(at.at, at.at);
  }, [draft]);

  const play = useRef(onPlay);
  play.current = onPlay;
  const lines = useRef<Line[]>([]);
  lines.current = draft?.lines ?? [];
  const [actions] = useState<Actions>(() => ({
    text: (i, text) => apply((d) => setText(d, i, text), `text ${i}`),
    time: (i, part, text) => { const seconds = read(text); if (!Number.isNaN(seconds)) apply((d) => setTime(d, i, part, seconds)); },
    split: (i, at) => { cursor.current = { line: i + 1, at: 0 }; apply((d) => split(d, i, at)); },
    join: (i) => { cursor.current = { line: i - 1, at: lines.current[i - 1]!.text.length + 1 }; apply((d) => join(d, i)); },
    drop: (i) => apply((d) => drop(d, i)),
    play: (seconds) => play.current(seconds),
  }));

  const inAll = (change: (d: Draft) => { draft: Draft; changed: number }, none: string) => {
    const { draft: next, changed } = change(draft!);
    setNote(changed ? `Changed ${changed} ${changed === 1 ? "line" : "lines"}.` : none);
    if (changed) apply(() => next);
  };
  const seconds = Number(move.replace(",", "."));
  const moveBy = (sign: number) => {
    if (!seconds) return;
    apply((d) => shift(d, sign * Math.abs(seconds)));
    setNote(`Everything is ${Math.abs(seconds)} seconds ${sign < 0 ? "earlier" : "later"}.`);
  };

  if (!draft) return null;
  const now = time === null ? -1 : draft.lines.findLastIndex((l) => l.start <= time + 0.05);
  return (
    <section className="editor" aria-label="Edit the text">
      <div className="edit-bar">
        <div className="edit-row">
          <button className="button" onClick={() => void save().then(onDone)}>Done</button>
          <button className="button plain" disabled={!past.current.length} onClick={() => travel(past, future)}>Undo</button>
          <button className="button plain" disabled={!future.current.length} onClick={() => travel(future, past)}>Redo</button>
          <div className="modes" role="group" aria-label="What to do">
            {MODES.map(([id, label]) => <button key={id} aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}
          </div>
        </div>
      </div>
      {mode !== "write" ? (
        <WordWork {...{ jobId, name, mode, draft, language, time, video, hasMedia, canPlay, hasPicture, onError, save }} apply={apply} />
      ) : <>
      <div className="edit-tools">
        <div className="edit-row">
          <button className="button plain" onClick={() => inAll((d) => removeFillers(d, language), "There is no um or uh in this text.")}>Remove um and uh from the text</button>
        </div>
        <form className="edit-row" onSubmit={(e) => { e.preventDefault(); if (find.trim()) inAll((d) => replace(d, find.trim(), by.trim(), whole), "This isn't in the text."); }}>
          <label>Find <input value={find} onChange={(e) => setFind(e.target.value)} /></label>
          <label>Replace with <input value={by} onChange={(e) => setBy(e.target.value)} /></label>
          <label className="check"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> Whole words</label>
          <button className="button plain" disabled={!find.trim()}>Replace all</button>
        </form>
        <div className="edit-row">
          <label>Move all times by <input className="short" inputMode="decimal" value={move} onChange={(e) => setMove(e.target.value)} /> seconds</label>
          <button className="button plain" disabled={!seconds} onClick={() => moveBy(-1)}>Earlier</button>
          <button className="button plain" disabled={!seconds} onClick={() => moveBy(1)}>Later</button>
        </div>
        <p className="soft" role="status">{note || "Changes are kept as you type. Enter splits a line, and Backspace at its start joins it to the one before."}</p>
      </div>
      <ol className="lines" ref={list}>
        {draft.lines.map((line, i) => <Row key={i} line={line} i={i} now={i === now} actions={actions} />)}
      </ol>
      </>}
    </section>
  );
}
