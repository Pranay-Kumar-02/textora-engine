import { useEffect, useRef, useState } from "react";
import { local } from "../api";
import { copyText } from "../device";
import { clock } from "../format";
import type { Chapter } from "./meaning";

interface Props { jobId: string; length: number; onGo: (seconds: number) => void; onError: (error: unknown) => void }

/** Where the topic changes, with a sentence of each part as its name. */
export default function Chapters({ jobId, length, onGo, onError }: Props) {
  const [chapters, setChapters] = useState<Chapter[] | null>(null);
  const [working, setWorking] = useState<{ step: string; done: number } | null>(null);
  const [asked, setAsked] = useState(false);
  const [copied, setCopied] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    local!.chapters(jobId).then(setChapters, onError).finally(() => setAsked(true));
    return () => { here.current = false; };
  }, [jobId, onError]);

  const find = async () => {
    const needsModel = local!.meaning().model !== "ready";
    const show = (done: number) => here.current && setWorking({ step: "Reading the text", done });
    setWorking({ step: needsModel ? "Downloading the model" : "Opening the model", done: 0 });
    const timer = setInterval(() => {
      const { model, downloaded } = local!.meaning();
      if (model === "downloading") setWorking({ step: "Downloading the model", done: downloaded });
    }, 300);
    try {
      const found = await local!.findChapters(jobId, show);
      if (here.current) setChapters(found);
    } catch (error) {
      if (here.current) onError(error);
    }
    clearInterval(timer);
    if (here.current) setWorking(null);
  };
  const change = (next: Chapter[]) => {
    setChapters(next);
    local!.setChapters(jobId, next).catch(onError);
  };
  const copy = async () => {
    try {
      await copyText(chapters!.map((c) => `${clock(c.start)} ${c.title}`).join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onError(new Error("The browser didn't allow copying."));
    }
  };

  // A short clip has no chapters
  if (!asked || length < 180) return null;
  let content;
  if (working) {
    content = (
      <>
        <p className="soft" role="status">{working.step}, {Math.floor(working.done * 100)}% done.</p>
        <progress max={1} value={working.done} aria-label={working.step} />
      </>
    );
  } else if (!chapters) {
    content = (
      <>
        <p className="soft">
          Textora can find where the topic changes, and name each part with a sentence that is said in it.
          {local!.meaning().model !== "ready" && " This needs one free download of about 135 MB, which also lets you search by meaning."}
        </p>
        <button className="button plain" onClick={() => void find()}>{local!.meaning().model === "ready" ? "Find the chapters" : "Download and start"}</button>
      </>
    );
  } else if (chapters.length < 2) {
    content = <p className="soft">This stays with one topic from beginning to end.</p>;
  } else {
    content = (
      <>
        <p className="soft">Each name is a sentence from that part. Type to change it.</p>
        <ol className="chapters">
          {chapters.map((chapter, i) => (
            <li key={chapter.start}>
              <button className="at" aria-label={`Go to ${clock(chapter.start)}, ${chapter.title}`} onClick={() => onGo(chapter.start)}>{clock(chapter.start)}</button>
              <input type="text" dir="auto" maxLength={120} autoComplete="off" aria-label={`Name of the chapter at ${clock(chapter.start)}`} defaultValue={chapter.title}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                onBlur={(e) => {
                  const title = e.currentTarget.value.trim();
                  if (!title) e.currentTarget.value = chapter.title;
                  else if (title !== chapter.title) change(chapters.map((c, k) => (k === i ? { ...c, title } : c)));
                }} />
            </li>
          ))}
        </ol>
        <button className="button plain" onClick={() => void copy()}>{copied ? "Copied" : "Copy for YouTube"}</button>
      </>
    );
  }
  return <section className="news" aria-label="Chapters"><h2>Chapters</h2>{content}</section>;
}
