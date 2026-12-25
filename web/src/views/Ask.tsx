import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AskStatus, type AnswerSentence, type Job } from "../api";
import { clock, momentLink, titleOf } from "../format";

interface Answer {
  question: string;
  sentences: AnswerSentence[];
  step: "searching" | "waiting" | "reading" | "done" | "stopped";
  excerpts: number;
  reason: "not_found" | "model" | null;
}

// Going back from a video shows the answer again, instead of writing it a second time
const kept = new Map<string, Answer>();
const keyOf = (jobId: string | null, question: string) => `${jobId ?? ""} ${question}`;
export const askLink = (jobId: string | null, question = "") =>
  `#/ask${jobId ? `/in/${jobId}` : ""}${question ? `/${encodeURIComponent(question)}` : ""}`;

function progressOf(answer: Answer): string {
  switch (answer.step) {
    case "searching": return "Looking through your videos";
    case "waiting": return "Another answer is being written. Yours is next.";
    case "stopped": return "Stopped before the answer was finished.";
    default: return `Reading ${answer.excerpts === 1 ? "1 part" : `${answer.excerpts} parts`} of your videos. This can take a while on a slow computer.`;
  }
}

/** The moments an answer came from, by video and in the order they are said. */
function Sources({ sentences }: { sentences: AnswerSentence[] }) {
  const videos = new Map<string, { job: Job; starts: number[] }>();
  for (const { job, start } of sentences) {
    const video = videos.get(job.id) ?? { job, starts: [] };
    if (!video.starts.includes(start)) video.starts.push(start);
    videos.set(job.id, video);
  }
  return (
    <section className="sources" aria-labelledby="sources-title">
      <h3 id="sources-title">Where this was said</h3>
      <ul>
        {[...videos.values()].map(({ job, starts }) => (
          <li key={job.id}>
            <a className="name" href={`#/v/${job.id}`}>{titleOf(job)}</a>
            <span className="times">
              {starts.sort((a, b) => a - b).map((start) => <a key={start} className="at" href={momentLink(job, start)}>{clock(start)}</a>)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AnswerView({ answer, single, onAgain }: { answer: Answer; single: boolean; onAgain: () => void }) {
  const { sentences, step, reason, question } = answer;
  const busy = step !== "done" && step !== "stopped";
  return (
    <section className="answer" aria-labelledby="answer-title" aria-busy={busy}>
      <h2 id="answer-title" dir="auto">{question}</h2>
      <div aria-live="polite">
        {sentences.length > 0 && (
          <p className="said" dir="auto">
            {sentences.map(({ text, job, start }, i) => (
              <span key={i}>{text} <a className="cite" href={momentLink(job, start)} aria-label={`Said at ${clock(start)} in ${titleOf(job)}`}>{clock(start)}</a> </span>
            ))}
          </p>
        )}
        {(busy && !sentences.length) || step === "stopped" ? <p className="soft">{progressOf(answer)}</p> : null}
        {reason === "not_found" && (
          <p className="soft">{single ? "This video doesn't" : "Your videos don't"} seem to answer this. Try other words, or <a href={`#/search/${encodeURIComponent(question.slice(0, 200))}`}>search for them</a>.</p>
        )}
        {reason === "model" && (
          <p className="soft">The answer model couldn't be opened. It can need up to 4 GB of memory to start. Close some programs, then try again.</p>
        )}
      </div>
      {step === "stopped" || reason === "model" ? <button className="button plain" onClick={onAgain}>Try again</button> : null}
      {step === "done" && sentences.length > 0 && (
        <>
          <Sources sentences={sentences} />
          <p className="soft check">A small model wrote this from what was said. Check the moments before you rely on it.</p>
        </>
      )}
    </section>
  );
}

export function Offer({ status, purpose, onDownload }: { status: AskStatus; purpose: string; onDownload: () => void }) {
  const states = [status.model, status.search_model];
  if (states.includes("unsupported")) {
    return <p className="empty">The server needs: <code>pip install "textora-engine[stt]"</code></p>;
  }
  if (states.includes("downloading")) {
    const percent = Math.floor(status.downloaded * 100);
    return (
      <div className="offer" role="status">
        <p>Downloading the answer model{status.model === "downloading" ? `, ${percent}% done` : ""}. You can leave this page, it continues on its own.</p>
        <progress max={1} value={status.model === "downloading" ? status.downloaded : undefined} aria-label="Download" />
      </div>
    );
  }
  return (
    <div className="offer">
      <p>
        {states.includes("failed")
          ? "The answer model couldn't be downloaded. Check the internet connection, then try again."
          : `${purpose} on this computer by a free model. It needs one download of about 1.7 GB, then works without internet. It uses about 2 GB of memory, and up to 4 GB for a moment while it starts.`}
      </p>
      {status.can_download && <button className="button plain" onClick={onDownload}>{states.includes("failed") ? "Try again" : "Download"}</button>}
    </div>
  );
}

interface Props {
  /** Answer from this one video only. */
  jobId: string | null;
  initial: string;
  onError: (error: unknown) => void;
}

export function Ask({ jobId, initial, onError }: Props) {
  const [text, setText] = useState(initial);
  const [answer, setAnswer] = useState<Answer | null>(kept.get(keyOf(jobId, initial)) ?? null);
  const [status, setStatus] = useState<AskStatus | null>(null);
  const [video, setVideo] = useState<Job | null>(null);
  const running = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    return () => running.current?.abort();
  }, []);
  useEffect(() => {
    if (jobId) api.job(jobId).then(setVideo, onError);
  }, [jobId, onError]);

  const ready = status?.model === "ready" && status.search_model === "ready";
  const settled = ready ? status.understood >= status.passages && status.videos >= status.finished_videos
    : status !== null && status.model !== "downloading" && status.search_model !== "downloading";
  const refresh = useCallback(() => api.askStatus().then(setStatus, onError), [onError]);
  useEffect(() => {
    void refresh();
    if (settled) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
    return () => clearInterval(timer);
  }, [settled, refresh]);

  const ask = useCallback(async (question: string) => {
    running.current?.abort();
    const abort = new AbortController();
    running.current = abort;
    history.replaceState(null, "", askLink(jobId, question));
    let now: Answer = { question, sentences: [], step: "searching", excerpts: 0, reason: null };
    const show = (change: Partial<Answer>) => {
      now = { ...now, ...change };
      if (running.current === abort) setAnswer(now);
    };
    show({});
    try {
      for await (const event of api.ask(question, jobId, abort.signal)) {
        if (event.type === "waiting") show({ step: "waiting" });
        else if (event.type === "reading") show({ step: "reading", excerpts: event.excerpts });
        else if (event.type === "sentence") show({ sentences: [...now.sentences, event] });
        else show({ step: "done", reason: event.reason });
      }
      if (now.step !== "done") show({ step: "stopped" });
      else if (now.reason !== "model") kept.set(keyOf(jobId, question), now);
    } catch (error) {
      show({ step: "stopped" });
      if (!abort.signal.aborted) onError(error);
    }
  }, [jobId, onError]);

  // Opened from a link with a question in it
  const opened = useRef(false);
  useEffect(() => {
    if (!ready || opened.current) return;
    opened.current = true;
    if (initial && !kept.has(keyOf(jobId, initial))) void ask(initial);
  }, [ready, initial, jobId, ask]);

  const busy = answer !== null && answer.step !== "done" && answer.step !== "stopped";
  const question = text.trim();
  return (
    <article className="reader search ask">
      <header>
        <a className="back" href={jobId ? `#/v/${jobId}` : "#/"}>{jobId ? "Back to the video" : "All videos"}</a>
        <h1 className="title">{jobId ? "Ask this video" : "Ask your videos"}</h1>
        {video && <p className="soft">{titleOf(video)}</p>}
      </header>

      {status && !ready && <Offer status={status} purpose="Answers are written" onDownload={() => void api.downloadAnswerModel().then(refresh, onError)} />}
      {ready && status.finished_videos === 0 && <p className="empty">There is nothing to ask about yet. <a href="#/">Add a video</a> first.</p>}
      {ready && status.finished_videos > 0 && (
        <form onSubmit={(e) => { e.preventDefault(); if (question && !busy) void ask(question); }}>
          <label htmlFor="ask">Your question</label>
          <div className="joined">
            <input id="ask" ref={input} type="text" maxLength={500} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
            {busy
              ? <button key="stop" type="button" className="button plain" onClick={() => running.current?.abort()}>Stop</button>
              : <button key="ask" className="button" disabled={!question}>Ask</button>}
          </div>
          <p className="soft">Ask in any language. The answer may come in the language of the video.</p>
          {status.understood < status.passages && <p className="soft" role="status">Still getting your videos ready, {Math.floor((status.understood / status.passages) * 100)}% done. Until then some answers may be missing.</p>}
        </form>
      )}
      {answer && <AnswerView answer={answer} single={jobId !== null} onAgain={() => void ask(answer.question)} />}
    </article>
  );
}
