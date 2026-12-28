import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { languageName } from "../format";
import type { LiveState } from "./engine";
import { linesOf } from "./lines";

/** What is being said, while it is said: on the page, over the whole screen, or in a small window above other programs. */

type Floating = { requestWindow(size: { width: number; height: number }): Promise<Window> };
/** Chrome and Edge can keep a small window above everything else. */
const floating = (window as { documentPictureInPicture?: Floating }).documentPictureInPicture;

const SIZES = [1.5, 2, 2.75, 3.75, 5];
const SAVED = "textora.caption-size";
const savedSize = () => { try { return Math.min(SIZES.length - 1, Math.max(0, Number(localStorage.getItem(SAVED) ?? 2))) || 0; } catch { return 2; } };

const WAITS: Record<Exclude<LiveState["state"], "downloading">, string> = {
  waiting: "Captions start when the text before this one is ready.",
  listening: "Say something. The words appear here.",
  "unknown language": "Live captions don't know this language. The recording goes on, and you get its text when you stop.",
  failed: "The captions stopped. The recording goes on, and you get its text when you stop.",
};

function Said({ live, last }: { live: LiveState; last?: number }) {
  const { words, likely, maybe } = live.captions;
  const box = useRef<HTMLDivElement>(null);
  /** Somebody who reads further up stays there. */
  const follows = useRef(true);
  const settled = useMemo(() => linesOf(words).slice(last ? -last : 0), [words, last]);
  useEffect(() => { if (follows.current) box.current!.scrollTop = box.current!.scrollHeight; });
  const text = (all: typeof words) => all.map((w) => w.text).join("");
  const problem = live.state === "failed" || live.state === "unknown language";
  return (
    <div className="said" ref={box} tabIndex={0} aria-label="Live captions" data-lenis-prevent lang={live.language ?? undefined}
      onScroll={(e) => { const it = e.currentTarget; follows.current = it.scrollHeight - it.scrollTop - it.clientHeight < 40; }}>
      <div role="log">{settled.map((line) => <p key={line.start} dir="auto">{line.text}</p>)}</div>
      {likely.length + maybe.length > 0 && <p dir="auto">{text(likely).trimStart()}<span>{likely.length ? text(maybe) : text(maybe).trimStart()}</span></p>}
      {(problem || !(words.length + likely.length + maybe.length)) && (
        <p className="wait" role="status" lang="en">{live.state === "downloading" ? `Getting the speech model ready, ${Math.floor(live.done * 100)} %. Nothing you say is lost.` : WAITS[live.state]}</p>
      )}
    </div>
  );
}

export function Captions({ live, children }: { live: LiveState; children: ReactNode }) {
  const [size, setSize] = useState(savedSize);
  const [small, setSmall] = useState<Window | null>(null);
  const large = useRef<HTMLDialogElement>(null);
  const [isLarge, setLarge] = useState(false);
  const opened = useRef<Window | null>(null);
  useEffect(() => () => opened.current?.close(), []);
  useEffect(() => { if (isLarge) large.current!.showModal(); }, [isLarge]);

  const resize = (by: number) => {
    const next = Math.min(SIZES.length - 1, Math.max(0, size + by));
    setSize(next);
    try { localStorage.setItem(SAVED, String(next)); } catch { /* Only for this visit then */ }
  };
  const float = async () => {
    if (small) return small.close();
    const it = await floating!.requestWindow({ width: 640, height: 190 }).catch(() => null);
    if (!it) return;
    for (const style of document.querySelectorAll("style, link[rel=stylesheet]")) it.document.head.append(it.document.importNode(style, true));
    it.document.title = "Textora captions";
    it.document.documentElement.lang = "en";
    it.document.body.className = "caption-window";
    it.addEventListener("pagehide", () => { opened.current = null; setSmall(null); });
    opened.current = it;
    setSmall(it);
  };

  return (
    <>
      <Said live={live} />
      <div className="caption-tools">
        <button type="button" className="quiet" onClick={() => setLarge(true)}>Fill the screen</button>
        {floating && <button type="button" className="quiet" onClick={() => void float()}>{small ? "Close the small window" : "Keep above other windows"}</button>}
        {live.language && <span>{languageName(live.language) ?? live.language}</span>}
      </div>
      {isLarge && (
        <dialog className="caption-screen" ref={large} aria-label="Live captions" onClose={() => setLarge(false)} style={{ "--caption": `${SIZES[size]}rem` } as React.CSSProperties}>
          <Said live={live} last={40} />
          <div className="caption-bar">
            {children}
            <button type="button" className="button plain" aria-label="Smaller text" disabled={size === 0} onClick={() => resize(-1)}>A−</button>
            <button type="button" className="button plain" aria-label="Larger text" disabled={size === SIZES.length - 1} onClick={() => resize(1)}>A+</button>
            <button type="button" className="button plain" onClick={() => large.current!.close()}>Back</button>
          </div>
        </dialog>
      )}
      {small && createPortal(<Said live={live} last={6} />, small.document.body)}
    </>
  );
}
