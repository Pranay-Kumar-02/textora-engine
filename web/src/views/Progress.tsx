import { useEffect, useRef, useState } from "react";
import { api, local, type Job } from "../api";
import { clock, explainFailure, isActive, isYouTube, stageOf, THINGS, titleOf } from "../format";
import { DeleteVideo } from "./DeleteVideo";

interface Props {
  job: Job;
  canSubmit: boolean;
  canDelete: boolean;
  onAdded: (job: Job) => void;
  onDeleted: (job: Job) => void;
  onError: (error: unknown) => void;
}

/** The text as it is being written. */
function Live({ jobId }: { jobId: string }) {
  const lines = local!.linesSoFar(jobId);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [lines.length]);
  if (!lines.length) return null;
  return (
    <ol className="live" ref={list} tabIndex={0} data-lenis-prevent aria-label="The text so far">
      {lines.slice(-200).map(({ start, text }) => <li key={start}><span className="at">{clock(start)}</span><span dir="auto">{text}</span></li>)}
    </ol>
  );
}

/** A video that is still being worked on, or that did not work. */
export function Progress({ job, canSubmit, canDelete, onAdded, onDeleted, onError }: Props) {
  const [busy, setBusy] = useState(false);
  const active = isActive(job);
  const percent = job.progress === null ? null : Math.round(job.progress * 100);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      onError(error);
      setBusy(false);
    }
  };
  const again = () =>
    act(async () => {
      const { language = "auto", stt_model = local ? "quick" : "base", translate, title } = job.metadata;
      onAdded(await api.submit(job.source_uri, { language, stt_model, ...(translate && { translate }) }, title));
    });

  if (!active) {
    return (
      <>
        <a className="back" href="#/">All {THINGS}</a>
        <h1 className="title">{titleOf(job)}</h1>
        <p className="lede">{job.state === "CANCELLED" ? "You stopped this one before it finished." : explainFailure(job)}</p>
        <div className="actions">
          {canSubmit && <button className="button" disabled={busy} onClick={again}>Try again</button>}
          {canDelete && <DeleteVideo job={job} onDeleted={onDeleted} />}
        </div>
        {job.error_message && (
          <details className="help">
            <summary>Technical details</summary>
            <pre>{job.error_message}</pre>
          </details>
        )}
      </>
    );
  }

  return (
    <>
      <a className="back" href="#/">All {THINGS}</a>
      <h1 className="title">{titleOf(job)}</h1>
      <p className="lede" role="status">{stageOf(job)}</p>
      <div className={percent === null ? "meter unknown" : "meter"} role="progressbar" aria-label={stageOf(job)} aria-valuenow={percent ?? undefined}>
        <span style={percent === null ? undefined : { transform: `scaleX(${job.progress})` }} />
      </div>
      <p className="under">
        {percent !== null ? `${percent}% done. ` : ""}
        {job.state === "TRANSCRIBING" && percent === null && !isYouTube(job)
          ? "The first time, the model is downloaded, which can take a few minutes. "
          : ""}
        {local ? "You can use other pages of Textora meanwhile. Keep this tab open." : "You can leave this page. It keeps going."}
      </p>
      {local && <Live jobId={job.id} />}
      {canSubmit && (
        <button className="button plain" disabled={busy} onClick={() => act(() => api.cancel(job.id))}>{busy ? "Stopping" : "Stop"}</button>
      )}
    </>
  );
}
