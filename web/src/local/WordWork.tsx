import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { local } from "../api";
import { saveFile } from "../device";
import { clock } from "../format";
import { inView, scrollTo } from "../motion";
import ClipWork, { FIRST_LOOK } from "./ClipWork";
import { isFiller, setWord, type Draft } from "./edit";
import { findPrivate, maybeNames, type Found } from "./private";
import type { Word } from "./speech.worker";
import { after, cutTime, isIn, mark, partOf, pauses, unmark, wordsIn, type Loudness, type Part } from "./words";

/** Work with single words: check those the model was not sure about, cut the recording, make short clips, and hide private details. */

export type Mode = "check" | "cut" | "clip" | "hide";
/**
 * Below this a word is worth a look. In a real meeting of five minutes that was every tenth word. About 4 in 10 of the wrong words
 * were among them, and every third of them was really wrong.
 */
export const UNSURE = 0.7;

interface Placed extends Word { line: number; k: number }

const seconds = (n: number) => `${n.toFixed(1)} s`;

/** One line. look has a letter for each word, so that only lines that change are drawn again. */
const Row = memo(function Row({ start, words, from, look, rests }: { start: number; words: Placed[]; from: number; look: string; rests: string }) {
  const chips = new Map(rests ? rests.split(" ").map((r) => { const [k, at, length] = r.split(":"); return [Number(k), { at, length: Number(length) }]; }) : []);
  const kinds: Record<string, string> = { c: "cut", h: "hid", u: "unsure", n: "said" };
  const parts: ReactNode[] = [];
  const chip = (k: number) => {
    const rest = chips.get(k);
    if (rest) parts.push(<button key={`rest${k}`} className="rest" data-rest={rest.at} aria-label={`Put back a pause of ${seconds(rest.length)}`}>{seconds(rest.length)}</button>);
  };
  chip(-1);
  words.forEach((word, i) => {
    const [kind, picked] = [look[i * 2]!, look[i * 2 + 1] === "p"];
    const space = /^\s*/.exec(word.text)![0];
    const name = [kinds[kind], picked && "picked"].filter(Boolean).join(" ");
    parts.push(<span key={i} data-i={from + i} className={name || undefined}>{space && i ? " " : ""}<span>{word.text.slice(space.length)}</span></span>);
    chip(i);
  });
  return <li><span className="at">{clock(start)}</span><p dir="auto">{parts}</p></li>;
});

interface Props {
  jobId: string;
  name: string;
  mode: Mode;
  draft: Draft;
  language: string;
  time: number | null;
  video: RefObject<HTMLVideoElement | null>;
  hasMedia: boolean;
  /** Some browsers can read a file, but not play it. */
  canPlay: boolean;
  hasPicture: boolean;
  apply: (change: (draft: Draft) => Draft) => void;
  /** Write the last changes to the disk, before a file is made from them. */
  save: () => Promise<void>;
  onError: (error: unknown) => void;
}

export default function WordWork({ jobId, name, mode, draft, language, time, video, hasMedia, canPlay, hasPicture, apply, save, onError }: Props) {
  const { lines, cuts = [], hidden = [] } = draft;
  const rows = useMemo(() => {
    let from = 0;
    return lines.map((line, i) => {
      const words = wordsIn(line).map((w, k): Placed => ({ ...w, line: i, k }));
      const row = { start: line.start, words, from };
      from += words.length;
      return row;
    });
  }, [lines]);
  const all = useMemo(() => rows.flatMap((r) => r.words), [rows]);
  const list = useRef<HTMLOListElement>(null);
  const [picked, setPicked] = useState<[number, number] | null>(null);
  const [note, setNote] = useState("");
  // The part for a clip is still there after a look at something else. It is kept as a time, because words can change
  const clip = useRef<Part | null>(null);
  const [leaveOut, setLeaveOut] = useState(true);
  const [look, setLook] = useState(FIRST_LOOK);
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    setNote("");
    const kept = mode === "clip" ? all.flatMap((w, i) => (clip.current && isIn([clip.current], w) ? [i] : [])) : [];
    setPicked(kept.length ? [kept[0]!, kept.at(-1)!] : null);
    // Only when the mode changes
  }, [mode]);
  useEffect(() => { if (mode === "clip" && picked && all[picked[1]]) clip.current = [all[picked[0]]!.start, all[picked[1]]!.end]; }, [picked]);

  // The recording is only read when it is needed, and cuts are better with it
  const [loudness, setLoudness] = useState<Loudness | null>(null);
  useEffect(() => {
    // A clip with a picture has no use for it, and a long recording takes a while
    if (!hasMedia || (mode !== "cut" && (mode !== "clip" || hasPicture))) return;
    let here = true;
    local!.loudness(jobId).then((l) => here && setLoudness(l), () => undefined);
    return () => { here = false; };
  }, [mode, jobId, hasMedia, hasPicture]);

  const length = Math.max(lines.at(-1)?.end ?? 0, Number.isFinite(video.current?.duration) ? video.current!.duration : 0);

  // Check

  const unsure = useMemo(() => all.flatMap((w, i) => (w.sure !== undefined && w.sure < UNSURE && /[\p{L}\p{N}]/u.test(w.text) ? [i] : [])), [all]);
  const [from, setFrom] = useState(0);
  const at = mode === "check" ? unsure.find((i) => i >= from) ?? unsure[0] ?? -1 : -1;
  const word = all[at];
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => setTyped(word?.text.trim() ?? ""), [word]);
  const [total] = useState(unsure.length);
  const knows = useMemo(() => total > 0 || all.some((w) => w.sure !== undefined), [total, all]);

  // Marks

  const kind = mode === "hide" ? "hidden" : "cuts";
  const parts = mode === "hide" ? hidden : cuts;
  const found = useMemo(() => (mode === "hide" ? maybeNames(all, language) : []), [mode, all, language]);
  const [names, setNames] = useState("");
  const list_ = useMemo(() => names.split(/[,;\n]/).map((n) => n.trim()).filter(Boolean), [names]);
  const secrets = useMemo(() => (mode === "hide" ? findPrivate(all, list_) : []), [mode, all, list_]);
  const open = secrets.filter((s) => !all.slice(s.from, s.to + 1).every((w) => isIn(hidden, w)));

  /** Cuts go to the quietest moment close by. What is hidden gets some more room, but never takes the word beside it. */
  const placeOf = useCallback((a: number, b: number): Part => {
    if (mode === "cut") return partOf(all, a, b, loudness ?? undefined);
    const [start, end] = partOf(all, a, b);
    const [before, next] = [all[a - 1], all[b + 1]];
    return [Math.max(0, start - 0.1, before ? (before.start + before.end) / 2 + 0.01 : 0), Math.min(end + 0.1, next ? (next.start + next.end) / 2 : Infinity)];
  }, [all, mode, loudness]);
  const change = useCallback((next: (parts: Part[]) => Part[]) => apply((d) => ({ ...d, [kind]: next(d[kind] ?? []) })), [apply, kind]);
  const markAll = (groups: [number, number][]) => change((p) => groups.reduce((sum, [a, b]) => mark(sum, placeOf(a, b)), p));
  const isMarked = picked !== null && all.slice(picked[0], picked[1] + 1).every((w) => isIn(parts, w));
  const act = () => {
    if (!picked || mode === "clip") return;
    if (isMarked) {
      // Only up to the words beside it, which may stay marked
      const [a, b] = picked;
      change((p) => unmark(p, [a > 0 && isIn(p, all[a - 1]!) ? all[a]!.start : placeOf(a, b)[0], b + 1 < all.length && isIn(p, all[b + 1]!) ? all[b + 1]!.start : placeOf(a, b)[1]], all));
    } else markAll([picked]);
    setPicked(null);
    getSelection()?.removeAllRanges();
  };

  // Playing

  const skipped = useMemo(() => (mode === "cut" || (mode === "clip" && leaveOut) ? cuts : []), [mode, leaveOut, cuts]);
  const clipPart = useMemo(() => (mode === "clip" && picked && all[picked[1]] ? partOf(all, picked[0], picked[1], loudness ?? undefined) : null), [mode, picked, all, loudness]);
  const until = useRef(Infinity);
  const play = useCallback((start: number, end = Infinity) => {
    const media = video.current;
    if (!media) return;
    until.current = end;
    media.currentTime = Math.max(0, start);
    media.play().catch(() => undefined);
  }, [video]);
  useEffect(() => {
    const media = video.current;
    if (!media) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      if (media.paused) return;
      const now = media.currentTime;
      if (now >= until.current) { until.current = Infinity; return media.pause(); }
      const cut = skipped.find(([, b]) => b > now + 0.02);
      if (cut && now >= cut[0] - 0.015) {
        if (cut[1] >= media.duration - 0.05) return media.pause();
        media.currentTime = cut[1];
        return;
      }
      // The browser only tells the time a few times each second, which is too rare for a clean cut
      const next = Math.min(until.current, cut?.[0] ?? Infinity) - now;
      if (next < 0.5) timer = setTimeout(look, Math.max(5, (next * 1000) / media.playbackRate));
    };
    const events = ["timeupdate", "play", "seeked"] as const;
    events.forEach((e) => media.addEventListener(e, look));
    return () => { clearTimeout(timer); events.forEach((e) => media.removeEventListener(e, look)); };
  }, [video, skipped]);
  const hear = useCallback((w: Placed | undefined) => { if (w) play(w.start - 1, w.end + 0.6); }, [play]);

  // The word that is looked at stays in view
  const go = useCallback((i: number) => {
    const span = list.current?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (span && (!inView(span) || span.getBoundingClientRect().top < 320)) scrollTo(span);
  }, []);
  const move = (target: number | undefined) => {
    if (target === undefined) return;
    setFrom(target);
    hear(all[target]);
    go(target);
    field.current?.focus({ preventScroll: true });
  };
  const confirm = () => {
    if (!word) return;
    const next = unsure.find((i) => i > at) ?? unsure.find((i) => i < at);
    const removed = !typed.trim();
    apply((d) => setWord(d, word.line, word.k, typed));
    if (next === undefined) return;
    const target = removed && next > at ? next - 1 : next;
    setFrom(target);
    hear(all[next]);
    go(next);
  };

  // Choosing words, with the mouse, a finger or the keys

  const wordAt = (node: Node | null): number => { const e = node instanceof Element ? node : node?.parentElement; const i = e?.closest<HTMLElement>("[data-i]")?.dataset.i; return i === undefined ? -1 : Number(i); };
  useEffect(() => {
    if (mode === "check") return;
    const chosen = () => {
      const s = getSelection();
      if (!s?.rangeCount || s.isCollapsed || !list.current?.contains(s.anchorNode)) return;
      const range = s.getRangeAt(0);
      const inside = [...list.current.querySelectorAll<HTMLElement>("[data-i] > span")].filter((e) => {
        if (!range.intersectsNode(e) || !e.firstChild) return false;
        // Touching the edge of a word is not choosing it
        const [text, size] = [e.firstChild, e.textContent!.length];
        return range.comparePoint(text, size) >= 0 && range.comparePoint(text, 0) <= 0 && !(range.endContainer === text && range.endOffset === 0) && !(range.startContainer === text && range.startOffset === size);
      });
      if (inside.length) setPicked([wordAt(inside[0]!), wordAt(inside.at(-1)!)]);
    };
    document.addEventListener("selectionchange", chosen);
    return () => document.removeEventListener("selectionchange", chosen);
  }, [mode]);
  const click = (e: PointerEvent<HTMLOListElement> | React.MouseEvent<HTMLOListElement>) => {
    const rest = (e.target as Element).closest<HTMLElement>("[data-rest]")?.dataset.rest;
    if (rest) return change((p) => p.filter(([a]) => String(a) !== rest));
    if (!getSelection()?.isCollapsed) return;
    const i = wordAt(e.target as Node);
    if (i < 0) return setPicked(null);
    if (mode === "check") { if (unsure.includes(i)) move(i); else hear(all[i]); return; }
    // With Shift it goes on from the word before
    setPicked(e.shiftKey && picked ? [Math.min(picked[0], i), Math.max(picked[1], i)] : [i, i]);
    if (!isIn(parts, all[i]!) && video.current?.paused) video.current.currentTime = all[i]!.start;
  };
  const caret = useRef(0);
  const keys = (e: KeyboardEvent<HTMLOListElement>) => {
    if (mode === "check" || e.target !== e.currentTarget) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const by = e.key === "ArrowRight" ? 1 : -1;
      if (!picked) { setPicked([0, 0]); caret.current = 0; return go(0); }
      const [a, b] = picked;
      const now = caret.current === a || caret.current === b ? caret.current : b;
      const next = Math.min(all.length - 1, Math.max(0, now + by));
      const fixed = now === b ? a : b;
      caret.current = next;
      setPicked(e.shiftKey ? [Math.min(fixed, next), Math.max(fixed, next)] : [next, next]);
      go(next);
    } else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); act(); }
    else if (e.key === "Enter" && picked) { e.preventDefault(); play(all[picked[0]]!.start); }
    else if (e.key === "Escape") setPicked(null);
  };

  // Saving a new recording

  const [making, setMaking] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const [subtitles, setSubtitles] = useState(false);
  const what = hasPicture ? "video" : canPlay ? "sound" : "recording";
  const title = `${name} ${mode === "cut" ? "cut" : "private"}`;
  const make = async () => {
    abort.current = new AbortController();
    setMaking(0);
    try {
      await save();
      const file = await local!.make(jobId, { cut: mode === "cut", subtitles: subtitles && hasPicture }, setMaking, abort.current.signal);
      await saveFile(`${title}.${file.type === "video/mp4" ? "mp4" : "m4a"}`, file);
      setNote(mode === "cut" ? "Saved. The original is still here, unchanged." : "Saved. Listen to it once before you share it. The original is still in this browser.");
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) onError(error);
    } finally {
      setMaking(null);
    }
  };
  const text = async (format: string) => {
    try {
      await save();
      await saveFile(`${title}.${format}`, await local!.write(jobId, format, true, mode === "cut"));
    } catch (error) { onError(error); }
  };

  const [shortest, setShortest] = useState("1");
  const longer = Number(shortest.replace(",", "."));
  const cutPauses = async () => {
    try {
      const loud = loudness ?? await local!.loudness(jobId);
      setLoudness(loud);
      const quiet = pauses(loud, longer, all).filter(([a, b]) => !cuts.some(([x, y]) => x <= a && y >= b));
      setNote(quiet.length ? `Cut ${quiet.length} ${quiet.length === 1 ? "pause" : "pauses"}, ${seconds(quiet.reduce((n, [a, b]) => n + b - a, 0))} in all.` : "There is no pause that long.");
      if (quiet.length) change((p) => quiet.reduce(mark, p));
    } catch (error) { onError(error); }
  };
  const cutFillers = () => {
    const groups = all.flatMap((w, i): [number, number][] => (isFiller(w.text, language) && !isIn(cuts, w) ? [[i, i]] : []));
    setNote(groups.length ? `Cut ${groups.length} ${groups.length === 1 ? "sound" : "sounds"}.` : "There is no um or uh in this text.");
    if (groups.length) markAll(groups);
  };

  // How each word looks

  const now = time === null ? -1 : all.findLastIndex((w) => w.start <= time + 0.03);
  const rests = useMemo(() => {
    const places = new Map<number, string[]>();
    const middles = all.map((w) => (w.start + w.end) / 2);
    if (mode === "cut") for (const [a, b] of cuts) {
      let i = middles.findIndex((m) => m >= a);
      if (i < 0) i = all.length;
      if (i < all.length && middles[i]! < b) continue;
      i--;
      const place = all[i] ?? all[0];
      if (place) places.set(place.line, [...(places.get(place.line) ?? []), `${i < 0 ? -1 : place.k}:${a}:${b - a}`]);
    }
    return places;
  }, [mode, cuts, all]);
  const doubtful = useMemo(() => new Set(mode === "check" ? unsure : []), [mode, unsure]);
  const suggested = new Set(open.flatMap((s) => Array.from({ length: s.to - s.from + 1 }, (_, i) => s.from + i)));
  const lookOf = (w: Placed, i: number) =>
    (mode === "clip" ? (isIn(hidden, w) ? "h" : isIn(skipped, w) ? "c" : i === now ? "n" : "-")
      : mode !== "check" && isIn(parts, w) ? (mode === "cut" ? "c" : "h") : doubtful.has(i) || suggested.has(i) ? "u" : i === now ? "n" : "-")
    + (i === at || (picked && i >= picked[0] && i <= picked[1]) ? "p" : "-");

  const chosen = picked && all.slice(picked[0], picked[1] + 1).map((w) => w.text).join("").trim();
  const [label, undoLabel] = mode === "cut" ? ["Cut out", "Put back"] : ["Black out", "Show again"];
  const less = cutTime(cuts, length);
  const count = hidden.length;
  const tooFew = parts.length === 0;

  return (
    <>
      <div className={mode === "clip" ? "edit-tools still" : "edit-tools"}>
        {mode === "clip" && (!hasMedia ? <p className="soft">There is no recording to make a clip from, only the text.</p> : (
          <ClipWork {...{ jobId, name, draft, loudness, time, video, canPlay, hasPicture, look, leaveOut, onError }} words={all} range={picked} part={clipPart} onRange={(r) => { setPicked(r); getSelection()?.removeAllRanges(); }} onLook={setLook} onLeaveOut={setLeaveOut} onSeen={setSeen} onPlay={play} />
        ))}
        {mode === "check" && (!knows ? (
          <p className="soft">The model that wrote this text doesn't say how sure it is. This works with new texts in English, and in 24 other European languages with the accuracy "Accurate".</p>
        ) : !word ? (
          <p className="soft" role="status">{total ? "All these words are checked." : "The model was sure about every word."} It can also be wrong where it was sure.</p>
        ) : (
          <form className="edit-row" onSubmit={(e) => { e.preventDefault(); confirm(); }}>
            <label>Is this right? <input ref={field} dir="auto" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck /></label>
            <button className="button">{typed.trim() === word.text.trim() ? "It's right" : typed.trim() ? "Correct it" : "Remove it"}</button>
            {canPlay && <button type="button" className="button plain" onClick={() => hear(word)}>Hear it</button>}
            <button type="button" className="button plain" onClick={() => move(unsure.findLast((i) => i < at) ?? unsure.at(-1))}>Previous</button>
            <button type="button" className="button plain" onClick={() => move(unsure.find((i) => i > at) ?? unsure[0])}>Next</button>
            <p className="soft" role="status">{unsure.indexOf(at) + 1} of {unsure.length} doubtful words. Enter goes on to the next. Mistakes that the model was sure about are not among them.</p>
          </form>
        ))}
        {mode === "cut" && (!hasMedia ? <p className="soft">There is no recording to cut, only the text.</p> : (
          <>
            <div className="edit-row">
              <button className="button plain" onClick={cutFillers}>Cut um and uh</button>
              <form className="edit-row" onSubmit={(e) => { e.preventDefault(); if (longer >= 0.4) void cutPauses(); }}>
                <label>Cut pauses longer than <input className="short" inputMode="decimal" value={shortest} onChange={(e) => setShortest(e.target.value)} /> seconds</label>
                <button className="button plain" disabled={!(longer >= 0.4)}>Cut pauses</button>
              </form>
            </div>
            <p className="soft" role="status">{note || "Choose words in the text, then cut them out of the recording. Play it to hear the result."}</p>
          </>
        ))}
        {mode === "hide" && (
          <>
            <div className="edit-row">
              <label className="wide">Names or words to hide <input value={names} placeholder="Priya, Example Bank" onChange={(e) => setNames(e.target.value)} /></label>
              {open.length > 0 && <button className="button plain" onClick={() => markAll(open.map((s) => [s.from, s.to]))}>Black out all {open.length} found</button>}
            </div>
            {found.some((n) => !list_.includes(n)) && (
              <div className="edit-row names"><span className="soft">Maybe names:</span>{found.filter((n) => !list_.includes(n)).map((n) => <button key={n} className="quiet" onClick={() => setNames((v) => (v.trim() ? `${v.trim().replace(/,$/, "")}, ${n}` : n))}>{n}</button>)}</div>
            )}
            {open.length > 0 && (
              <ul className="finds">{open.slice(0, 30).map((s: Found) => (
                <li key={s.from}>
                  <button className="quiet" onClick={() => { go(s.from); hear(all[s.from]); }}>{clock(all[s.from]!.start)}</button>
                  <span><span className="soft">{s.kind}</span> <bdi>{s.text}</bdi></span>
                  <button className="quiet" aria-label={`Black out ${s.text}`} onClick={() => markAll([[s.from, s.to]])}>Black out</button>
                </li>
              ))}</ul>
            )}
            <p className="soft" role="status">{note || "Textora looks for phone and card numbers, email addresses, links and your names. It can miss some, so read the text too. The picture and the names of speakers stay as they are."}</p>
          </>
        )}
        {(mode === "cut" || mode === "hide") && !tooFew && (
          <div className="edit-row">
            {making !== null ? (
              <div className="making" role="status">Making the new {what === "sound" ? "recording" : what}, {Math.round(making * 100)}%<button className="quiet" onClick={() => abort.current?.abort()}>Stop</button></div>
            ) : (
              <>
                {hasMedia && <button className="button" onClick={() => void make()}>Save {what}</button>}
                <button className="button plain" onClick={() => void text("srt")}>Subtitles</button>
                <button className="button plain" onClick={() => void text("docx")}>Word</button>
                {hasPicture && <label className="check"><input type="checkbox" checked={subtitles} onChange={(e) => setSubtitles(e.target.checked)} /> Subtitles in the picture</label>}
                <span className="soft">{mode === "cut" ? `${clock(after(cuts, length))} instead of ${clock(length)}, ${seconds(less)} cut out` : `${count} ${count === 1 ? "place" : "places"} hidden, also in Copy and Download`}</span>
              </>
            )}
          </div>
        )}
      </div>
      <ol className={`words ${mode}`} ref={list} tabIndex={mode === "check" ? undefined : 0} aria-label={mode === "check" ? "The text" : `The text. Arrow keys choose a word${mode === "clip" ? ", with Shift more of them" : ", with Shift more of them, and Delete marks them"}`} onClick={click} onKeyDown={keys} lang={language === "unknown" ? undefined : language}>
        {rows.map((row, i) => <Row key={i} {...row} look={row.words.map((w, k) => lookOf(w, row.from + k)).join("")} rests={rests.get(i)?.join(" ") ?? ""} />)}
      </ol>
      {mode === "clip" && clipPart && chosen && !seen && (
        <div className="pick">
          <p role="status">{clock(after(skipped, clipPart[1]) - after(skipped, clipPart[0]))} <bdi className="soft">{chosen.length > 90 ? `${chosen.slice(0, 50)} … ${chosen.slice(-30)}` : chosen}</bdi></p>
          <button className="button plain" onClick={() => list.current?.previousElementSibling && scrollTo(list.current.previousElementSibling as HTMLElement)}>To the preview</button>
        </div>
      )}
      {mode !== "check" && mode !== "clip" && chosen && (
        <div className="pick">
          <p role="status"><bdi>{chosen.length > 90 ? `${chosen.slice(0, 50)} … ${chosen.slice(-30)}` : chosen}</bdi></p>
          {canPlay && <button className="button plain" onClick={() => play(all[picked![0]]!.start, isMarked ? Infinity : all[picked![1]]!.end + 0.1)}>Hear it</button>}
          {(mode === "hide" || hasMedia) && <button className="button" onPointerDown={(e) => e.preventDefault()} onClick={act}>{isMarked ? undoLabel : label}</button>}
        </div>
      )}
    </>
  );
}
