import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Job, type LearningPath as Found, type PathReason, type VideoPath } from "../api";
import { clock, momentLink, titleOf } from "../format";
import { reducedMotion } from "../motion";

type Jobs = Map<string, Job>;

function Reason({ reason, here, jobs }: { reason: PathReason; here: Job; jobs: Jobs }) {
  const first = jobs.get(reason.job_id);
  const speaker = jobs.get(reason.said_in);
  if (!first || !speaker) return null;
  return (
    <li>
      <a href={momentLink(speaker, reason.start)}>
        <span className="at">{clock(reason.start)}</span>
        <span className="said" dir="auto">{reason.text}</span>
        <span className="from">{speaker.id === here.id ? `Said here, about ${titleOf(first)}` : `Said in ${titleOf(speaker)}, about this video`}</span>
      </a>
    </li>
  );
}

/** Which numbers of a series are not in the library, between two that are. */
function missing(before: string | null | undefined, now: string | null): string | null {
  const [from, to] = [Number(before) + 1, Number(now) - 1];
  // Seasons have numbers such as 2.11, which cannot be counted this way
  if (!before || !now || !Number.isInteger(from) || !Number.isInteger(to) || from > to) return null;
  return from === to ? `Number ${from} isn't in your videos` : `Numbers ${from} to ${to} aren't in your videos`;
}

function Path({ path, jobs, id }: { path: VideoPath; jobs: Jobs; id: string }) {
  const list = useRef<HTMLOListElement>(null);
  useGSAP(() => {
    if (reducedMotion()) return;
    gsap.from(".step", { opacity: 0, y: 12, duration: 0.45, ease: "power2.out", clearProps: "all", stagger: { amount: Math.min(0.5, path.videos.length * 0.06) } });
  }, { scope: list });
  const start = path.videos[0] && jobs.get(path.videos[0].job_id);
  const name = path.name || (path.by === "speech" && start ? `Starting with ${titleOf(start)}` : "Numbered videos");
  return (
    <section aria-labelledby={id}>
      <h2 id={id} dir="auto">{name}</h2>
      <p className="soft">{path.videos.length} videos, {path.by === "numbers" ? "in the order of the numbers in their titles" : "in the order the speaker refers to them"}</p>
      <ol className="path" ref={list}>
        {path.videos.map((step, i) => {
          const job = jobs.get(step.job_id);
          if (!job) return null;
          const gap = missing(path.videos[i - 1]?.number, step.number);
          const [reason, ...more] = step.reasons;
          return (
            <li key={step.job_id} className="step">
              {gap && <p className="gap soft">{gap}</p>}
              <h3><span className="place">{step.number ?? i + 1}</span><a href={`#/v/${job.id}`} dir="auto">{titleOf(job)}</a></h3>
              {reason && <ul className="moments"><Reason reason={reason} here={job} jobs={jobs} /></ul>}
              {more.length > 0 && (
                <details>
                  <summary>{more.length === 1 ? "1 more reason" : `${more.length} more reasons`}</summary>
                  <ul className="moments">{more.map((r) => <Reason key={r.job_id} reason={r} here={job} jobs={jobs} />)}</ul>
                </details>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** finished is how many videos are ready, so that a new one appears here on its own. */
export function LearningPath({ finished, onError }: { finished: number; onError: (error: unknown) => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const refresh = useCallback(() => api.learningPath().then(setFound, onError), [onError]);
  useEffect(() => void refresh(), [finished, refresh]);
  const waiting = found !== null && found.waiting > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  const jobs: Jobs = new Map(found?.videos.map((job) => [job.id, job]));
  const spoken = found?.paths.some((path) => path.by === "speech");
  return (
    <article className="reader search">
      <header>
        <a className="back" href="#/">All videos</a>
        <h1 className="title">Learning path</h1>
        <p className="lede">Your videos in the order to watch them, and why.</p>
      </header>
      {waiting && <p className="soft" role="status">{found.waiting === 1 ? "One video is" : `${found.waiting} videos are`} still being read, so this may change.</p>}
      {found && !found.videos.length && !waiting && <p className="empty">There is nothing to put in order yet. <a href="#/">Add a video</a> first.</p>}
      {found && found.videos.length > 0 && !found.paths.length && (
        <p className="empty">Textora found no order. It looks for numbers in the titles, such as "Part 2", and for sentences such as "in the last video we saw".</p>
      )}
      {spoken && <p className="soft">Where titles have no numbers, Textora goes by what the speaker says, and can be wrong. Open the quoted moment to check.</p>}
      {found?.paths.map((path, i) => <Path key={path.videos.map((v) => v.job_id).join()} id={`path-${i}`} path={path} jobs={jobs} />)}
      {found && found.paths.length > 0 && found.unplaced.length > 0 && (
        <section aria-labelledby="unplaced-title">
          <h2 id="unplaced-title">No order found</h2>
          <p className="soft">Nothing in these videos says what to watch before or after them.</p>
          <ul className="unplaced">
            {found.unplaced.map((id) => jobs.get(id)).map((job) => job && <li key={job.id}><a href={`#/v/${job.id}`} dir="auto">{titleOf(job)}</a></li>)}
          </ul>
        </section>
      )}
    </article>
  );
}
