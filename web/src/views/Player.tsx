import { useCallback, useEffect, useState, type RefObject } from "react";
import { api, type Job } from "../api";

interface Props {
  job: Job;
  video: RefObject<HTMLVideoElement | null>;
  startAt: number | null;
  onTime: (seconds: number) => void;
  onUnplayable: () => void;
  onPicture: (has: boolean) => void;
}

export function Player({ job, video, startAt, onTime, onUnplayable, onPicture }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => api.mediaLink(job.id).then(setUrl, () => { setFailed(true); onUnplayable(); }), [job.id, onUnplayable]);
  useEffect(() => void load(), [load]);
  // Files from the browser's own storage are held in memory until then
  useEffect(() => () => { if (url?.startsWith("blob:")) URL.revokeObjectURL(url); }, [url]);

  useEffect(() => {
    const element = video.current;
    if (!element || !startAt) return;
    const begin = () => { element.currentTime = startAt; };
    element.addEventListener("loadedmetadata", begin, { once: true });
    return () => element.removeEventListener("loadedmetadata", begin);
  }, [startAt, video]);

  // A link stops working after some hours, or when the server restarts. Continue with a new one
  const recover = () => {
    const element = video.current;
    if (!element) return;
    if (element.currentTime > 0 && element.error?.code !== MediaError.MEDIA_ERR_DECODE) {
      const at = element.currentTime;
      element.addEventListener("loadedmetadata", () => { element.currentTime = at; }, { once: true });
      void load();
    } else {
      setFailed(true);
      onUnplayable();
    }
  };

  if (failed) return <p className="player under">This browser can't play this type of video. The text is complete.</p>;
  return (
    <div className="player">
      <video ref={video} src={url ?? undefined} controls playsInline preload="metadata" aria-label="Uploaded video"
        onLoadedMetadata={(e) => onPicture(e.currentTarget.videoWidth > 0)} onError={recover} onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)} onSeeked={(e) => onTime(e.currentTarget.currentTime)} />
    </div>
  );
}
