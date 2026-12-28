import gsap from "gsap";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import { local } from "../api";
import { saveFile } from "../device";
import { clock } from "../format";
import { barsOf, COLORS, crop, drawClip, loadFont, plan as planOf, sentenceEnd, SHAPES, upTo, type Look } from "./clip";
import type { Draft } from "./edit";
import type { Word } from "./speech.worker";
import { after, type Loudness, type Part } from "./words";

const LENGTHS = [15, 30, 60];
export const FIRST_LOOK: Look = { shape: "tall", fill: true, at: 0.5, captions: "words", place: "low", color: COLORS.Yellow, title: "" };

interface Props {
  jobId: string;
  name: string;
  draft: Draft;
  words: Word[];
  range: [number, number] | null;
  part: Part | null;
  look: Look;
  leaveOut: boolean;
  loudness: Loudness | null;
  time: number | null;
  video: RefObject<HTMLVideoElement | null>;
  canPlay: boolean;
  hasPicture: boolean;
  onRange: (range: [number, number]) => void;
  onLook: (look: Look) => void;
  onLeaveOut: (leaveOut: boolean) => void;
  /** Whether the preview is on the screen. */
  onSeen: (seen: boolean) => void;
  onPlay: (start: number, end: number) => void;
  onError: (error: unknown) => void;
}

/** Make a short video for a phone from the chosen words, with the words in the picture. */
export default function ClipWork({ jobId, name, draft, words, range, part, look, leaveOut, loudness, time, video, canPlay, hasPicture, onRange, onLook, onLeaveOut, onSeen, onPlay, onError }: Props) {
  const set = (change: Partial<Look>) => onLook({ ...look, ...change });
  const { lines, cuts = [], hidden = [] } = draft;
  const plan = useMemo(() => part && planOf(lines, part, leaveOut ? cuts : [], hidden), [lines, part, leaveOut, cuts, hidden]);
  const bars = useMemo(() => (plan && loudness && !hasPicture ? barsOf(loudness, plan) : null), [plan, loudness, hasPicture]);
  const { width, height } = SHAPES[look.shape];

  // The preview takes its picture from the player, so that nothing is decoded twice

  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<[number, number] | null>(null);
  useEffect(() => {
    const [media, pen] = [video.current, canvas.current?.getContext("2d", { alpha: false })];
    if (!pen) return;
    const draw = () => {
      const first = (plan?.captions[0]?.start ?? 0) + 0.01;
      const inside = plan && media && media.currentTime >= part![0] && media.currentTime < part![1];
      const now = inside ? after(plan.outside, media.currentTime) : 0;
      const picture = media && media.readyState >= 2 && media.videoWidth ? media : null;
      drawClip(pen, look, {
        frame: picture && { width: picture.videoWidth, height: picture.videoHeight, draw: (p, ...where) => p.drawImage(picture, ...where) },
        // While nothing plays, the first caption shows how it will look
        time: inside && !media.paused ? now : Math.max(now, first),
        plan: plan ?? { outside: [], length: 1, captions: [] }, bars,
      });
    };
    const measure = () => { if (media?.videoWidth) setSize((s) => (s?.[0] === media.videoWidth && s[1] === media.videoHeight ? s : [media.videoWidth, media.videoHeight])); draw(); };
    const tick = () => { if (media && !media.paused) draw(); };
    measure();
    loadFont().then(draw, () => undefined);
    gsap.ticker.add(tick);
    const events = ["seeked", "loadeddata", "pause"] as const;
    events.forEach((e) => media?.addEventListener(e, measure));
    return () => { gsap.ticker.remove(tick); events.forEach((e) => media?.removeEventListener(e, measure)); };
  }, [video, plan, part, look, bars]);
  useEffect(() => {
    const seen = new IntersectionObserver(([entry]) => onSeen(entry!.isIntersecting));
    seen.observe(canvas.current!);
    return () => { seen.disconnect(); onSeen(false); };
  }, [onSeen]);
  // The player shows the beginning of what is chosen
  const start = part?.[0];
  useEffect(() => {
    const media = video.current;
    if (media?.paused && start !== undefined) media.currentTime = start;
  }, [video, start]);

  const [, , w, h] = size ? crop(size[0], size[1], width, height, 0) : [0, 0, 0, 0];
  const room = size ? Math.max(size[0] - w, size[1] - h) : 0;
  const moves = hasPicture && look.fill && room > 2;
  const grab = useRef<{ x: number; y: number; at: number } | null>(null);
  const drag = (e: PointerEvent<HTMLCanvasElement>) => {
    const from = grab.current;
    if (!from || !size) return;
    const scale = w / e.currentTarget.clientWidth;
    const by = size[0] - w > size[1] - h ? from.x - e.clientX : from.y - e.clientY;
    set({ at: Math.min(1, Math.max(0, from.at + (by * scale) / room)) });
  };

  // Which part

  const choose = (seconds: number) => {
    const here = range?.[0] ?? Math.max(0, words.findIndex((x) => x.end > (time ?? 0)));
    if (words.length) onRange([here, upTo(words, here, seconds, leaveOut ? cuts : [])]);
  };
  const cutsInside = part ? cuts.some(([a, b]) => b > part[0] && a < part[1]) : false;

  // Saving

  const [making, setMaking] = useState<number | null>(null);
  const [made, setMade] = useState<File | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => setMade(null), [plan, look]);
  const make = async () => {
    if (!plan || !part) return;
    abort.current = new AbortController();
    setMaking(0);
    setMade(null);
    video.current?.pause();
    try {
      const file = await local!.clip(jobId, plan, look, (done) => setMaking(Math.floor(done * 100) / 100), abort.current.signal);
      const title = `${name} clip ${clock(part[0]).replace(/:/g, ".")}.mp4`;
      await saveFile(title, file);
      setMade(new File([file], title, { type: file.type }));
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) onError(error);
    } finally {
      setMaking(null);
    }
  };
  const share = made && navigator.canShare?.({ files: [made] }) ? () => void navigator.share({ files: [made] }).catch((e: unknown) => { if (!(e instanceof DOMException)) onError(e); }) : null;

  return (
    <div className="clip-maker">
      <div className="clip-view">
        <canvas ref={canvas} width={width / 2} height={height / 2} className={moves ? "moves" : undefined} style={{ aspectRatio: `${width} / ${height}` }}
          role="img" aria-label="Preview of the clip"
          onPointerDown={(e) => { if (moves) { grab.current = { x: e.clientX, y: e.clientY, at: look.at }; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={drag} onPointerUp={() => { grab.current = null; }} onPointerCancel={() => { grab.current = null; }} />
      </div>
      <div className="clip-look">
        <div className="edit-row">
          <span className="soft">About</span>
          {LENGTHS.map((n) => <button key={n} className="button plain" onClick={() => choose(n)}>{n} s</button>)}
          {range && <div className="edit-row">
            <button className="button plain" disabled={sentenceEnd(words, range[0], range[1], -1) === range[1]} onClick={() => onRange([range[0], sentenceEnd(words, range[0], range[1], -1)])}>Shorter</button>
            <button className="button plain" disabled={range[1] === words.length - 1} onClick={() => onRange([range[0], sentenceEnd(words, range[0], range[1], 1)])}>Longer</button>
          </div>}
        </div>
        <div className="clip-fields">
          <label>Shape <select value={look.shape} onChange={(e) => set({ shape: e.target.value as Look["shape"] })}>{Object.entries(SHAPES).map(([id, s]) => <option key={id} value={id}>{s.name}</option>)}</select></label>
          {hasPicture && <label>Picture <select value={look.fill ? "fill" : "whole"} onChange={(e) => set({ fill: e.target.value === "fill" })}><option value="fill">Fills the shape</option><option value="whole">Shown whole</option></select></label>}
          <label>Captions <select value={look.captions} onChange={(e) => set({ captions: e.target.value as Look["captions"] })}><option value="words">Word by word</option><option value="plain">Plain</option><option value="none">None</option></select></label>
          {look.captions !== "none" && <label>Place <select value={look.place} onChange={(e) => set({ place: e.target.value as Look["place"] })}><option value="low">Low</option><option value="middle">Middle</option><option value="high">High</option></select></label>}
          <label className="all">Title <input value={look.title} maxLength={70} dir="auto" placeholder="Shown at the top, if you want one" onChange={(e) => set({ title: e.target.value })} /></label>
          {moves && <label className="all">Position <input type="range" min="0" max="1" step="0.01" value={look.at} onChange={(e) => set({ at: Number(e.target.value) })} /></label>}
        </div>
        {(look.captions === "words" || (!hasPicture && plan)) && (
          <fieldset className="colors"><legend className="soft">Color</legend>
            {Object.entries(COLORS).map(([label, color]) => <label key={label} title={label}><input type="radio" name="color" aria-label={label} checked={look.color === color} onChange={() => set({ color })} /><span style={{ background: color }} /></label>)}
          </fieldset>
        )}
        {cutsInside && <div className="edit-row"><label className="check"><input type="checkbox" checked={leaveOut} onChange={(e) => onLeaveOut(e.target.checked)} /> Leave out what is cut</label></div>}
        <div className="edit-row">
          {making !== null ? (
            <div className="making" role="status">Making the clip, {Math.round(making * 100)}%<button className="quiet" onClick={() => abort.current?.abort()}>Stop</button></div>
          ) : (
            <>
              <button className="button" disabled={!plan} onClick={() => void make()}>Save clip</button>
              {canPlay && <button className="button plain" disabled={!part} onClick={() => onPlay(part![0], part![1])}>Play it</button>}
              {share && <button className="button plain" onClick={share}>Share</button>}
              {plan && <span className="soft">{clock(plan.length)} long, {width} × {height}</span>}
            </>
          )}
        </div>
        <p className="soft" role="status">{made ? "Saved. The original stays as it is."
          : !range ? "Choose the words for the clip in the text below. Or choose a length, and it begins where the player is."
          : !canPlay && hasPicture ? "This browser can't play the file, so the preview has no picture. The clip will."
          : moves ? "Drag the preview to choose which part of the picture stays." : "The clip looks like the preview."}</p>
      </div>
    </div>
  );
}
