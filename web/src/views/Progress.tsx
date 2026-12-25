import { useState } from "react";
import { api, type Job } from "../api";
import { explainFailure, isActive, isYouTube, stageOf, titleOf } from "../format";
import { DeleteVideo } from "./DeleteVideo";

interface Props {
  job: Job;
  canSubmit: boolean;
  canDelete: boolean;
  onAdded: (job: Job) => void;
  onDeleted: (job: Job) => void;
  onError: (error: unknown) => void;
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
      const { language = "auto", stt_model = "base", title } = job.metadata;
      onAdded(await api.submit(job.source_uri, { language, stt_model }, title));
    });

  if (!active) {
    return (
      <>
        <a className="back" href="#/">All videos</a>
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
      <a className="back" href="#/">All videos</a>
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
        You can leave this page. It keeps going.
      </p>
      {canSubmit && (
        <button className="button plain" disabled={busy} onClick={() => act(() => api.cancel(job.id))}>{busy ? "Stopping" : "Stop"}</button>
      )}
    </>
  );
}
