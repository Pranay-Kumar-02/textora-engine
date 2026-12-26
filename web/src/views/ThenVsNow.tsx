import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AskStatus, type Change, type Job, type TimedMoment } from "../api";
import { clock, dateSource, day, momentLink, titleOf } from "../format";
import { reducedMotion } from "../motion";
import { Offer } from "./Ask";

interface Found {
  topic: string;
  moments: TimedMoment[];
  videos: Job[];
  changes: Change[];
  step: "searching" | "waiting" | "comparing" | "done" | "stopped";
  /** From 0 to 1. */
  progress: number;
  compared: number;
  reason: "not_found" | "dates" | "people" | "long" | "model" | null;
}

// Going back from a video shows the result again, instead of working it out a second time
const kept = new Map<string, Found>();
/** Names of speakers change what is compared. */
export const forgetComparisons = () => kept.clear();
const topicLink = (topic: string) => `#/then-vs-now${topic ? `/${encodeURIComponent(topic)}` : ""}`;

/** Lets the reader say when a video was made. */
function DateOf({ job, canEdit, onChanged, onError }: { job: Job; canEdit: boolean; onChanged: () => void; onError: (error: unknown) => void }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const { date } = job.made;
  if (!editing) {
    return (
      <p className="made">
        {date ? <><time dateTime={date}>{day(date)}</time> <span className="soft">{dateSource(job)}</span></> : <span className="soft">No date known</span>}
        {canEdit && <button className="quiet" onClick={() => setEditing(true)} aria-label={`${date ? "Change" : "Add"} the date of ${titleOf(job)}`}>{date ? "Change" : "Add a date"}</button>}
      </p>
    );
  }
  const save = async (form: HTMLFormElement) => {
    setSaving(true);
    try {
      await api.setDate(job.id, String(new FormData(form).get("date")) || null);
      onChanged();
    } catch (error) {
      onError(error);
    }
    setSaving(false);
    setEditing(false);
  };
  return (
    <form className="made" onSubmit={(e) => { e.preventDefault(); void save(e.currentTarget); }}>
      <input type="date" name="date" aria-label={`When ${titleOf(job)} was made`} autoFocus max={new Date().toLocaleDateString("sv")}
        defaultValue={date?.length === 10 ? date : ""} required={job.made.from !== "you"} />
      <button className="button plain" disabled={saving}>Save</button>
      <button type="button" className="quiet" onClick={() => setEditing(false)}>Cancel</button>
    </form>
  );
}

function Side({ name, moment, job }: { name: string; moment: TimedMoment; job: Job }) {
  return (
    <a href={momentLink(job, moment.start)}>
      <span className="when">{name}<time dateTime={moment.date!}>{day(moment.date!)}</time></span>
      <span className="said" dir="auto">{moment.text}</span>
      <span className="from">{moment.speaker && `${moment.speaker} in `}{titleOf(job)}, {clock(moment.start)}</span>
    </a>
  );
}

function Changes({ found, jobs }: { found: Found; jobs: Map<string, Job> }) {
  const list = useRef<HTMLUListElement>(null);
  const shown = useRef(0);
  useGSAP(() => {
    const added = gsap.utils.toArray<HTMLElement>(".change", list.current).slice(shown.current);
    shown.current = found.changes.length;
    if (added.length && !reducedMotion()) gsap.from(added, { opacity: 0, y: 12, duration: 0.45, ease: "power2.out", clearProps: "all" });
  }, { scope: list, dependencies: [found.changes.length] });
  return (
    <section aria-labelledby="changes-title">
      <h2 id="changes-title">What may have changed</h2>
      <p className="soft">A small model picked these, and can be wrong. Open both moments before you rely on them. Where both speakers have a name in their videos, only the same person is compared.</p>
      <ul className="changes" ref={list}>
        {found.changes.map(({ before, after }) => {
          const [then, now] = [found.moments[before]!, found.moments[after]!];
          const [first, second] = [jobs.get(then.job_id), jobs.get(now.job_id)];
          return first && second && (
            <li key={`${before} ${after}`} className="change"><Side name="Then" moment={then} job={first} /><Side name="Now" moment={now} job={second} /></li>
          );
        })}
      </ul>
    </section>
  );
}

function noteOf({ step, progress, reason, changes, moments, compared }: Found): string | null {
  switch (step) {
    case "searching": return "Looking through your videos";
    case "waiting": return "An answer is being written with the same model. This comes next.";
    case "comparing": return !progress ? "Comparing what was said. Opening the model can take a while." : `Comparing what was said, ${Math.floor(progress * 100)}% done`;
    case "stopped": return "Stopped before everything was compared.";
  }
  if (reason === "dates") return moments.some((m) => !m.date) ? "To find changes, Textora needs the dates of at least two of these videos." : "Nothing to compare: these videos don't have different dates.";
  if (reason === "people") return "Nothing to compare: the speakers you named are different people.";
  if (reason === "long") return "Not compared: these sentences are too long for the small model.";
  if (reason === "model") return "The model that compares sentences couldn't be opened. It can need up to 4 GB of memory to start. Close some programs, then try again.";
  if (reason === null && !changes.length) return `No change found in ${compared === 1 ? "the one pair" : `${compared} pairs`} of sentences compared. A small model did this, so it can miss some.`;
  return null;
}

interface Props {
  initial: string;
  canEdit: boolean;
  onError: (error: unknown) => void;
}

export function ThenVsNow({ initial, canEdit, onError }: Props) {
  const [text, setText] = useState(initial);
  const [found, setFound] = useState<Found | null>(kept.get(initial) ?? null);
  const [status, setStatus] = useState<AskStatus | null>(null);
  const running = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    return () => running.current?.abort();
  }, []);

  const ready = status?.search_model === "ready" && status.model === "ready";
  // The moments can be shown without the large model, only not compared
  const readable = status?.search_model === "ready";
  const settled = ready ? status.understood >= status.passages && status.videos >= status.finished_videos
    : status !== null && status.model !== "downloading" && status.search_model !== "downloading";
  const refresh = useCallback(() => api.askStatus().then(setStatus, onError), [onError]);
  useEffect(() => {
    void refresh();
    if (settled) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
    return () => clearInterval(timer);
  }, [settled, refresh]);

  const look = useCallback(async (topic: string) => {
    running.current?.abort();
    const abort = new AbortController();
    running.current = abort;
    history.replaceState(null, "", topicLink(topic));
    let now: Found = { topic, moments: [], videos: [], changes: [], step: "searching", progress: 0, compared: 0, reason: null };
    const show = (change: Partial<Found>) => {
      now = { ...now, ...change };
      if (running.current === abort) setFound(now);
    };
    show({});
    try {
      for await (const event of api.thenVsNow(topic, abort.signal)) {
        if (event.type === "moments") show({ moments: event.moments, videos: event.videos });
        else if (event.type === "waiting") show({ step: "waiting" });
        else if (event.type === "comparing") show({ step: "comparing", progress: event.done / event.total });
        else if (event.type === "change") show({ changes: [...now.changes, { before: event.before, after: event.after }] });
        else show({ step: "done", compared: event.compared, reason: event.reason });
      }
      if (now.step !== "done") show({ step: "stopped" });
      else if (now.reason !== "model") kept.set(topic, now);
    } catch (error) {
      show({ step: "stopped" });
      if (!abort.signal.aborted) onError(error);
    }
  }, [onError]);

  // Opened from a link with a topic in it
  const opened = useRef(false);
  useEffect(() => {
    if (!readable || opened.current) return;
    opened.current = true;
    if (initial && !kept.has(initial)) void look(initial);
  }, [readable, initial, look]);

  const topic = text.trim();
  const busy = found !== null && found.step !== "done" && found.step !== "stopped";
  const jobs = new Map(found?.videos.map((job) => [job.id, job]));
  const note = found && !(found.reason === "model" && !ready) && noteOf(found);
  const again = () => { kept.clear(); if (found) void look(found.topic); };
  return (
    <article className="reader search ask">
      <header>
        <a className="back" href="#/">All videos</a>
        <h1 className="title">Then vs now</h1>
        <p className="lede">What your videos say about a topic over time, and where it changed.</p>
      </header>
      {status && !ready && <Offer status={status} purpose="Sentences are compared" onDownload={() => void api.downloadAnswerModel().then(refresh, onError)} />}
      {readable && status.finished_videos === 0 && <p className="empty">There is nothing to compare yet. <a href="#/">Add a video</a> first.</p>}
      {readable && status.finished_videos > 0 && (
        <form onSubmit={(e) => { e.preventDefault(); if (topic && !busy) void look(topic); }}>
          <label htmlFor="topic">Topic</label>
          <div className="joined">
            <input id="topic" ref={input} type="text" maxLength={200} autoComplete="off" placeholder="Such as remote work" value={text} onChange={(e) => setText(e.target.value)} />
            {busy
              ? <button key="stop" type="button" className="button plain" onClick={() => running.current?.abort()}>Stop</button>
              : <button key="look" className="button" disabled={!topic}>Compare</button>}
          </div>
          {status.understood < status.passages && <p className="soft" role="status">Still getting your videos ready, {Math.floor((status.understood / status.passages) * 100)}% done. Until then some moments may be missing.</p>}
        </form>
      )}
      {note && <p className="soft" role="status">{note}</p>}
      {found?.reason === "not_found" && <p className="soft">Your videos don't seem to talk about this. Try other words, or <a href={`#/search/${encodeURIComponent(found.topic)}`}>search for them</a>.</p>}
      {found && (found.step === "stopped" || (found.reason === "model" && ready)) && <button className="button plain" onClick={again}>Try again</button>}
      {found && found.changes.length > 0 && <Changes key={found.topic} found={found} jobs={jobs} />}
      {found && found.moments.length > 0 && (
        <section aria-labelledby="timeline-title">
          <h2 id="timeline-title">What was said, oldest first</h2>
          <ol className="path timeline">
            {[...new Set(found.moments.map((m) => m.job_id))].map((id) => {
              const job = jobs.get(id);
              return job && (
                <li key={id} className={job.made.date ? "step" : "step undated"}>
                  <DateOf job={job} canEdit={canEdit} onChanged={again} onError={onError} />
                  <h3><a href={`#/v/${id}`} dir="auto">{titleOf(job)}</a></h3>
                  <ul className="moments">
                    {found.moments.filter((m) => m.job_id === id).map((m) => (
                      <li key={m.start}><a href={momentLink(job, m.start)}><span className="at">{clock(m.start)}</span><span className="said" dir="auto">{m.text}</span>{m.speaker && <span className="from">{m.speaker}</span>}</a></li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </article>
  );
}
