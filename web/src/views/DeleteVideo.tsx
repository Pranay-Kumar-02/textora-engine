import { useRef, useState } from "react";
import { api, type Job } from "../api";
import { THINGS, titleOf } from "../format";

interface Props {
  job: Job;
  onDeleted: (job: Job) => void;
  /** Runs right before deleting, to let go of the video file. */
  onDelete?: () => void;
}

export function DeleteVideo({ job, onDeleted, onDelete }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    onDelete?.();
    try {
      await api.remove(job.id);
      onDeleted(job);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <button className="quiet" onClick={() => dialog.current?.showModal()}>Delete</button>
      <dialog ref={dialog} className="dialog" aria-labelledby="delete-title" data-lenis-prevent onClose={() => setError(null)}>
        <h2 id="delete-title">Delete this {THINGS.slice(0, -1)}?</h2>
        <p>
          <strong>{titleOf(job)}</strong> will be removed for good, with its text
          {job.has_media ? " and the uploaded file" : ""}. You can't undo this.
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="joined">
          <button className="button" disabled={busy} onClick={remove}>{busy ? "Deleting" : `Delete ${THINGS.slice(0, -1)}`}</button>
          <button className="button plain" disabled={busy} autoFocus onClick={() => dialog.current?.close()}>Keep it</button>
        </div>
      </dialog>
    </>
  );
}
