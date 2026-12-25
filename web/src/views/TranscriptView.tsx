import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Artifact, type Job, type Transcript } from "../api";
import { clock, isYouTube, languageName, paragraphs, titleOf } from "../format";
import { inView, scrollTo } from "../motion";
import { DeleteVideo } from "./DeleteVideo";
import { Player } from "./Player";

const DOWNLOADS: [Artifact["artifact_type"], string, string][] = [
  ["TRANSCRIPT_TXT", "Text", "txt"],
  ["SRT", "Subtitles, SRT", "srt"],
  ["VTT", "Subtitles, VTT", "vtt"],
  ["SEGMENTS_JSON", "Data, JSON", "json"],
];

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Mark the line being spoken, without changing the page's elements, so that it works together with search. */
function markSpoken(paragraph: HTMLElement | null, from = 0, to = 0): void {
  if (!("highlights" in CSS)) return;
  CSS.highlights.delete("spoken");
  if (!paragraph) return;
  const range = new Range();
  const texts = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let started = false;
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    const end = offset + node.length;
    if (!started && from < end) {
      range.setStart(node, from - offset);
      started = true;
    }
    if (started && to <= end) {
      range.setEnd(node, to - offset);
      CSS.highlights.set("spoken", new Highlight(range));
      return;
    }
    offset = end;
  }
}

interface Props {
  job: Job;
  /** The moment to open the text at, in seconds. */
  at: number | null;
  canDelete: boolean;
  onDeleted: (job: Job) => void;
  onError: (error: unknown) => void;
}

export function TranscriptView({ job, at, canDelete, onDeleted, onError }: Props) {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [query, setQuery] = useState("");
  const [match, setMatch] = useState(0);
  const [copied, setCopied] = useState(false);
  const body = useRef<HTMLOListElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [playable, setPlayable] = useState(job.has_media);
  const [time, setTime] = useState(at);
  const unplayable = useCallback(() => setPlayable(false), []);

  useEffect(() => {
    const abort = new AbortController();
    (async () => {
      const files = await api.artifacts(job.id, abort.signal);
      setArtifacts(files);
      const data = files.find((f) => f.artifact_type === "SEGMENTS_JSON");
      if (!data) throw new Error("The transcript file is missing on the server.");
      setTranscript((await (await api.artifactContent(job.id, data.id, abort.signal)).json()) as Transcript);
    })().catch(onError);
    return () => abort.abort();
  }, [job.id, onError]);

  const blocks = useMemo(() => (transcript ? paragraphs(transcript.segments) : []), [transcript]);
  const words = useMemo(() => transcript?.text.split(/\s+/).filter(Boolean).length ?? 0, [transcript]);
  const needle = query.trim();

  const { content, matches } = useMemo(() => {
    let count = 0;
    const pattern = needle ? new RegExp(`(${escapeRegex(needle)})`, "gi") : null;
    const content = blocks.map(({ text }): ReactNode =>
      pattern ? text.split(pattern).map((part, i) => (i % 2 ? <mark key={i} data-match={count++}>{part}</mark> : part)) : text,
    );
    return { content, matches: count };
  }, [blocks, needle]);

  useEffect(() => setMatch(0), [needle]);
  useEffect(() => {
    if (!matches) return;
    const found = body.current?.querySelector<HTMLElement>(`mark[data-match="${match}"]`);
    if (!found) return;
    found.classList.add("current");
    scrollTo(found);
    return () => found.classList.remove("current");
  }, [match, matches, needle]);

  // The last line that started. Before the first one, nothing is marked
  const spoken = useMemo(() => {
    if (time === null) return null;
    const block = blocks.findLastIndex((b) => b.start <= time + 0.05);
    const line = blocks[block]?.lines.findLastIndex((l) => l.start <= time + 0.05) ?? -1;
    return line < 0 ? null : { block, line };
  }, [blocks, time]);
  const [block, line] = [spoken?.block ?? -1, spoken?.line ?? -1];
  useEffect(() => {
    const part = blocks[block]?.lines[line];
    markSpoken(body.current?.children[block]?.querySelector("p") ?? null, part?.from, part?.to);
    return () => markSpoken(null);
  }, [blocks, block, line, content]);

  // Opened from a search: go to the line, and let the video start there
  useEffect(() => {
    const target = at === null ? null : (body.current?.children[blocks.findLastIndex((b) => b.start <= at + 0.05)] as HTMLElement | undefined);
    if (!target) return;
    const frame = requestAnimationFrame(() => scrollTo(target, true));
    return () => cancelAnimationFrame(frame);
  }, [at, blocks]);

  // Follow the video, but leave the page alone when the reader has scrolled somewhere else
  const lastBlock = useRef(-1);
  useEffect(() => {
    const [before, now] = [lastBlock.current, block].map((i) => body.current?.children[i] as HTMLElement | undefined);
    lastBlock.current = block;
    if (now && before && video.current && !video.current.paused && inView(before)) scrollTo(now);
  }, [block]);

  const playFrom = (seconds: number) => {
    if (!video.current) return;
    video.current.currentTime = seconds;
    video.current.play().catch(() => undefined);
  };

  // The server cannot delete a file on Windows while it is still being played
  const closeVideo = () => {
    video.current?.removeAttribute("src");
    video.current?.load();
  };

  const step = (by: number) => matches && setMatch((m) => (m + by + matches) % matches);

  const save = async (artifact: Artifact, extension: string) => {
    try {
      const blob = await (await api.artifactContent(job.id, artifact.id)).blob();
      const url = URL.createObjectURL(blob);
      const anchor = Object.assign(document.createElement("a"), {
        href: url,
        download: `${titleOf(job).replace(/[\\/:*?"<>|]/g, "")}.${extension}`,
      });
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      onError(error);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(transcript!.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onError(new Error("The browser didn't allow copying. Download the text instead."));
    }
  };

  const last = transcript?.segments.at(-1);
  const facts = transcript && [
    `${words.toLocaleString("en")} ${words === 1 ? "word" : "words"}`,
    last && clock(last.end),
    languageName(transcript.language),
  ].filter(Boolean).join(", ");
  const link = (seconds: number) => {
    const url = new URL(job.source_uri);
    url.searchParams.set("t", `${Math.floor(seconds)}s`);
    return url.href;
  };

  return (
    <article className={job.has_media ? "reader with-video" : "reader"}>
      <header>
        <div className="top">
          <a className="back" href="#/">All videos</a>
          <div className="top-actions">
            <a className="back" href={`#/ask/in/${job.id}`}>Ask this video</a>
            {canDelete && <DeleteVideo job={job} onDeleted={onDeleted} onDelete={closeVideo} />}
          </div>
        </div>
        <h1 className="title">{titleOf(job)}</h1>
        <p className="under">{facts ?? "Opening the text"}</p>
      </header>
      {transcript && (
        <>
          <div className="tools">
            <div className="find">
              <label htmlFor="find">Find in this text</label>
              <div className="joined">
                <input id="find" type="search" placeholder="Find" value={query} onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
                <span className="count" role="status">{needle && (matches ? `${match + 1} of ${matches}` : "Not found")}</span>
                <button className="button plain" disabled={!matches} onClick={() => step(-1)} aria-label="Previous match">Previous</button>
                <button className="button plain" disabled={!matches} onClick={() => step(1)} aria-label="Next match">Next</button>
              </div>
            </div>
            <div className="take">
              <button className="button" onClick={copy}>{copied ? "Copied" : "Copy text"}</button>
              {DOWNLOADS.map(([type, name, extension]) => {
                const artifact = artifacts.find((a) => a.artifact_type === type);
                return artifact && (
                  <button key={type} className="button plain" onClick={() => void save(artifact, extension)} aria-label={`Download ${name}`}>{extension.toUpperCase()}</button>
                );
              })}
            </div>
          </div>
          {job.has_media && <Player job={job} video={video} startAt={at} onTime={setTime} onUnplayable={unplayable} />}
          <ol className="text" ref={body} lang={transcript.language === "unknown" ? undefined : transcript.language}>
            {blocks.map(({ start }, i) => (
              <li key={i}>
                {isYouTube(job) ? (
                  <a className="at" href={link(start)} target="_blank" rel="noreferrer" aria-label={`Watch from ${clock(start)} on YouTube`}>{clock(start)}</a>
                ) : playable ? (
                  <button className="at" onClick={() => playFrom(start)} aria-label={`Play from ${clock(start)}`}>{clock(start)}</button>
                ) : <span className="at">{clock(start)}</span>}
                <p dir="auto">{content[i]}</p>
              </li>
            ))}
          </ol>
        </>
      )}
    </article>
  );
}
