import { useCallback, useEffect, useState } from "react";
import { api, type Repeats } from "../api";

/** Compare the video with the others, again and again until all of them are ready. */
export function useRepeats(jobId: string, onError: (error: unknown) => void) {
  const [repeats, setRepeats] = useState<Repeats | null>(null);
  const settled = repeats !== null && (repeats.model === "ready" ? repeats.ready && !repeats.waiting : repeats.model !== "downloading");
  const refresh = useCallback(() => api.repeats(jobId).then(setRepeats, onError), [jobId, onError]);
  useEffect(() => {
    if (settled) return;
    // Ask again only after an answer, because comparing with a very large library takes seconds
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const next = async () => {
      if (!document.hidden) await refresh();
      if (!left) timer = setTimeout(next, 3000);
    };
    void next();
    return () => { left = true; clearTimeout(timer); };
  }, [settled, refresh]);
  return { repeats, refresh };
}

const minutes = (seconds: number) => {
  if (seconds < 50) return "less than a minute";
  const whole = Math.round(seconds / 60);
  return `about ${whole} ${whole === 1 ? "minute" : "minutes"}`;
};

interface Props {
  found: Repeats;
  /** Length of the video, in seconds. */
  length: number;
  marked: boolean;
  onMark: (marked: boolean) => void;
  onDownload: () => void;
}

export function WhatsNew({ found, length, marked, onMark, onDownload }: Props) {
  const { repeats, waiting, compared, model } = found;
  // With a single video there is nothing to compare
  if (model === "unsupported" || (!waiting && !compared)) return null;

  let content;
  if (model === "missing" || model === "failed") {
    content = (
      <>
        <p className="soft">
          {model === "failed"
            ? "The search model couldn't be downloaded or opened. Check the internet connection, then try again."
            : "Textora can show which parts of this video your other videos already say. This needs one free download of about 135 MB, then works without internet."}
        </p>
        {found.can_download && <button className="button plain" onClick={onDownload}>{model === "failed" ? "Try again" : "Download"}</button>}
      </>
    );
  } else if (model === "downloading") {
    content = <p className="soft" role="status">Downloading the search model.</p>;
  } else if (!found.ready) {
    content = <p className="soft" role="status">Comparing this video with your others.</p>;
  } else {
    const seconds = repeats.reduce((sum, r) => sum + r.end - r.start, 0);
    content = (
      <>
        {repeats.length > 0 ? (
          <>
            <p className="soft">
              {repeats.length === 1 ? "One sentence" : `${repeats.length} sentences`} here, {minutes(seconds)}, {repeats.length === 1 ? "was" : "were"} also
              said in your other videos. The bright parts of the line look new.
            </p>
            <div className="fresh" aria-hidden="true">
              {length > 0 && repeats.map((r) => (
                <span key={r.from} style={{ left: `${(r.start / length) * 100}%`, width: `${((r.end - r.start) / length) * 100}%` }} />
              ))}
            </div>
            <button className="button plain" aria-pressed={marked} onClick={() => onMark(!marked)}>{marked ? "Show all text alike" : "Fade what was said before"}</button>
            {marked && <p className="soft">Textora compares by meaning and can be wrong. Follow the links below the text to check.</p>}
          </>
        ) : <p className="soft">Textora found nothing here that your other videos already say.</p>}
        {waiting > 0 && <p className="soft" role="status">{waiting === 1 ? "One other video is" : `${waiting} other videos are`} still being read, so there may be more.</p>}
      </>
    );
  }
  return (
    <section className="news" aria-label="What's new here">
      <h2>What's new here</h2>
      {content}
    </section>
  );
}
