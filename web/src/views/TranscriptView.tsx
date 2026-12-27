import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, local, type Artifact, type Job, type Repeat, type Transcript } from "../api";
import { copyText, saveFile } from "../device";
import { clock, isYouTube, languageName, momentLink, paragraphs, THINGS, titleOf } from "../format";
import { inView, scrollTo } from "../motion";
import { DeleteVideo } from "./DeleteVideo";
import { Player } from "./Player";
import { Speaker, Speakers, useSpeakers } from "./Speakers";
import { useRepeats, WhatsNew } from "./WhatsNew";

// Only in the version that runs inside the browser
const Editor = import.meta.env.MODE !== "public" ? null : lazy(() => import("../local/Editor"));
const Chapters = import.meta.env.MODE !== "public" ? null : lazy(() => import("../local/Chapters"));
const Languages = import.meta.env.MODE !== "public" ? null : lazy(() => import("../local/Languages"));
const TakeOut = import.meta.env.MODE !== "public" ? null : lazy(() => import("../local/TakeOut"));

const DOWNLOADS: [Artifact["artifact_type"], string, string][] = [
  ["TRANSCRIPT_TXT", "Text", "txt"],
  ["SRT", "Subtitles, SRT", "srt"],
  ["VTT", "Subtitles, VTT", "vtt"],
  ["SEGMENTS_JSON", "Data, JSON", "json"],
];

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Find a part of a paragraph's text, which can be spread over several elements. */
function rangeIn(paragraph: HTMLElement, from: number, to: number): Range | null {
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
      return range;
    }
    offset = end;
  }
  return null;
}

/** Mark parts of the text without changing the page's elements, so that it works together with search. */
function highlight(name: "spoken" | "heard", ranges: (Range | null)[]): void {
  if (!("highlights" in CSS)) return;
  const found = ranges.filter((r) => r !== null);
  if (!found.length) return void CSS.highlights.delete(name);
  const marks = new Highlight(...found);
  marks.priority = name === "spoken" ? 1 : 0;
  CSS.highlights.set(name, marks);
}

interface Part { from: number; to: number; repeat: Repeat }

/** Find each repeated sentence in the paragraphs. The server counts characters without spaces. */
function placeRepeats(texts: string[], repeats: Repeat[]): Part[][] {
  let count = 0;
  let next = 0;
  return texts.map((text) => {
    const parts: Part[] = [];
    let from = -1;
    let offset = 0;
    for (const character of text) {
      if (/\S/.test(character)) {
        const repeat = repeats[next];
        if (repeat && count >= repeat.from && from < 0) from = offset;
        count++;
        if (repeat && count === repeat.to) {
          parts.push({ from, to: offset + character.length, repeat });
          from = -1;
          next++;
        }
      }
      offset += character.length;
    }
    // The sentence goes on in the next paragraph
    if (from >= 0) parts.push({ from, to: offset, repeat: repeats[next]! });
    return parts;
  });
}

// Kept while the page is open, so that coming back from another video finds the text as it was
let fadeRepeats = false;
let showSpeakers = true;

function Also({ parts, videos }: { parts: Part[]; videos: Job[] }) {
  const places = new Map(parts.map(({ repeat: { also } }) => [`${also.job_id} ${also.start}`, also]));
  return (
    <ul className="also">
      {[...places].map(([key, also]) => {
        const video = videos.find((v) => v.id === also.job_id);
        return video && (
          <li key={key}>Also said in <a href={momentLink(video, also.start)}>{titleOf(video)}, {clock(also.start)}</a></li>
        );
      })}
    </ul>
  );
}

/** A name that can be changed by clicking it. */
function Title({ job, onError }: { job: Job; onError: (error: unknown) => void }) {
  const [name, setName] = useState(titleOf(job));
  return (
    <h1 className="title">
      <input className="rename" aria-label="Name of this text" maxLength={200} value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onBlur={() => {
          const next = name.trim();
          if (!next) setName(titleOf(job));
          else if (next !== titleOf(job)) local!.rename(job.id, next).catch(onError);
        }} />
    </h1>
  );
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
  const [editing, setEditing] = useState(false);
  const [version, setVersion] = useState(0);
  const leaving = useRef(false);
  const [picture, setPicture] = useState(false);
  const unplayable = useCallback(() => setPlayable(false), []);

  useEffect(() => {
    const abort = new AbortController();
    (async () => {
      const files = await api.artifacts(job.id, abort.signal);
      setArtifacts(files);
      const data = files.find((f) => f.artifact_type === "SEGMENTS_JSON");
      if (!data) throw new Error("The transcript file is missing on the server.");
      setTranscript((await (await api.artifactContent(job.id, data.id, abort.signal)).json()) as Transcript);
      // Not before the new text is here, because the old one may say what was just hidden
      if (leaving.current) { leaving.current = false; setEditing(false); }
    })().catch(onError);
    return () => abort.abort();
  }, [job.id, onError, version]);

  const { speakers, asked, change } = useSpeakers(job.id, onError);
  const [named, setNamed] = useState(showSpeakers);
  const labels = named && speakers?.state === "done" && speakers.people.length && speakers.lines.length === transcript?.segments.length ? speakers : null;
  // Asking again gives the same labels in a new list, and the text should not be built again for that
  const said = JSON.stringify(labels?.lines ?? []);
  const blocks = useMemo(() => (transcript && asked ? paragraphs(transcript.segments, JSON.parse(said) as (number | null)[]) : []), [transcript, asked, said]);
  const { repeats, refresh } = useRepeats(job.id, onError);
  const [marked, setMarked] = useState(fadeRepeats);
  const heard = useMemo(() => placeRepeats(blocks.map((b) => b.text), (marked && repeats?.repeats) || []), [blocks, repeats, marked]);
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
    const paragraph = body.current?.children[block]?.querySelector("p");
    highlight("spoken", [paragraph && part ? rangeIn(paragraph, part.from, part.to) : null]);
    return () => highlight("spoken", []);
  }, [blocks, block, line, content]);
  useEffect(() => {
    highlight("heard", heard.flatMap((parts, i) => {
      const paragraph = body.current?.children[i]?.querySelector("p");
      return paragraph ? parts.map(({ from, to }) => rangeIn(paragraph, from, to)) : [];
    }));
    return () => highlight("heard", []);
  }, [heard, content]);

  // Opened from a search: go to the line, and let the video start there. Only once, not when a speaker is corrected
  const wentTo = useRef<number | null>(null);
  useEffect(() => {
    const target = at === null || wentTo.current === at ? null : (body.current?.children[blocks.findLastIndex((b) => b.start <= at + 0.05)] as HTMLElement | undefined);
    if (!target) return;
    const frame = requestAnimationFrame(() => { wentTo.current = at; scrollTo(target, true); });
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
      const blob = await (await api.artifactContent(job.id, artifact.id, undefined, labels !== null)).blob();
      await saveFile(`${titleOf(job).replace(/[\\/:*?"<>|]/g, "")}.${extension}`, blob);
    } catch (error) {
      onError(error);
    }
  };

  const nameOf = (person: number) => labels?.people.find((p) => p.id === person)?.name;
  const copy = async () => {
    try {
      await copyText(labels ? blocks.map(({ text, person }, i) => (person === null || blocks[i - 1]?.person === person ? text : `${nameOf(person)}: ${text}`)).join("\n\n") : transcript!.text);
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
          <a className="back" href="#/">All {THINGS}</a>
          <div className="top-actions">
            {!local && <a className="back" href={`#/ask/in/${job.id}`}>Ask this video</a>}
            {canDelete && <DeleteVideo job={job} onDeleted={onDeleted} onDelete={closeVideo} />}
          </div>
        </div>
        {local ? <Title job={job} onError={onError} /> : <h1 className="title">{titleOf(job)}</h1>}
        <p className="under">{facts ?? "Opening the text"}</p>
        {transcript && Languages && <Suspense><Languages jobId={job.id} onError={onError} onShown={() => { setVersion((v) => v + 1); void change(async () => undefined); }} /></Suspense>}
        {transcript && speakers && (
          <Speakers jobId={job.id} found={speakers} lines={transcript.segments} length={last?.end ?? 0} shown={named} change={change}
            onShow={(on) => { showSpeakers = on; setNamed(on); }} />
        )}
        {transcript && Chapters && (
          <Suspense>
            <Chapters key={version} jobId={job.id} length={last?.end ?? 0} onError={onError} onGo={(seconds) => {
              if (playable) playFrom(seconds);
              const target = body.current?.children[Math.max(0, blocks.findLastIndex((b) => b.start <= seconds + 0.05))] as HTMLElement | undefined;
              if (target) scrollTo(target);
            }} />
          </Suspense>
        )}
        {transcript && repeats && !local && (
          <WhatsNew found={repeats} length={last?.end ?? 0} marked={marked} onMark={(on) => { fadeRepeats = on; setMarked(on); }}
            onDownload={() => void api.downloadSearchModel().then(refresh, onError)} />
        )}
      </header>
      {transcript && (
        <>
          {!editing && <div className="tools">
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
              {local && <button className="button plain" onClick={() => {
                // Corrections go into the original, and a translation follows it
                void local!.show(job.id, null).then(() => { setVersion((v) => v + 1); setEditing(true); }, onError);
              }}>Edit</button>}
              {TakeOut && <Suspense><TakeOut job={job} withNames={labels !== null} hasPicture={picture} onError={onError} /></Suspense>}
              {!local && DOWNLOADS.map(([type, name, extension]) => {
                const artifact = artifacts.find((a) => a.artifact_type === type);
                return artifact && (
                  <button key={type} className="button plain" onClick={() => void save(artifact, extension)} aria-label={`Download ${name}`}>{extension.toUpperCase()}</button>
                );
              })}
            </div>
          </div>}
          {job.has_media && <Player job={job} video={video} startAt={at} onTime={setTime} onUnplayable={unplayable} onPicture={setPicture} />}
          {editing && Editor ? (
            <Suspense>
              <Editor jobId={job.id} name={titleOf(job).replace(/[\\/:*?"<>|]/g, "")} video={video} hasMedia={job.has_media} canPlay={playable} hasPicture={picture} time={time} onError={onError}
                onPlay={(seconds) => { if (video.current?.paused) video.current.currentTime = seconds; }}
                onDone={() => { leaving.current = true; setVersion((v) => v + 1); }} />
            </Suspense>
          ) : <ol className="text" ref={body} lang={transcript.language === "unknown" ? undefined : transcript.language}>
            {blocks.map(({ start, person, segments }, i) => (
              <li key={i}>
                {isYouTube(job) ? (
                  <a className="at" href={link(start)} target="_blank" rel="noreferrer" aria-label={`Watch from ${clock(start)} on YouTube`}>{clock(start)}</a>
                ) : playable ? (
                  <button className="at" onClick={() => playFrom(start)} aria-label={`Play from ${clock(start)}`}>{clock(start)}</button>
                ) : <span className="at">{clock(start)}</span>}
                {labels && (
                  <Speaker found={labels} person={person} again={i > 0 && blocks[i - 1]!.person === person}
                    onChoose={(chosen) => void change(() => api.assignSpeaker(job.id, segments, chosen))} />
                )}
                <p dir="auto">{content[i]}</p>
                {repeats && heard[i]?.length ? <Also parts={heard[i]} videos={repeats.videos} /> : null}
              </li>
            ))}
          </ol>}
        </>
      )}
    </article>
  );
}
