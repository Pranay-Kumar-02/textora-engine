import { useEffect, useRef, useState } from "react";
import { local, type Job } from "../api";
import { saveFile } from "../device";
import { titleOf } from "../format";

/** Everything the text can be taken away as. */
export default function TakeOut({ job, withNames, hasPicture, onError }: { job: Job; withNames: boolean; hasPicture: boolean; onError: (error: unknown) => void }) {
  const [making, setMaking] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const name = titleOf(job).replace(/[\\/:*?"<>|]/g, "");

  useEffect(() => {
    const away = (e: Event) => {
      if (menu.current?.open && (e instanceof KeyboardEvent ? e.key === "Escape" : !menu.current.contains(e.target as Node))) {
        menu.current.open = false;
        if (e instanceof KeyboardEvent) menu.current.querySelector("summary")!.focus();
      }
    };
    addEventListener("pointerdown", away);
    addEventListener("keydown", away);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", away); abort.current?.abort(); };
  }, []);

  const take = async (work: () => Promise<void>) => {
    if (menu.current) menu.current.open = false;
    try {
      await work();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) onError(error);
    }
  };
  const burn = () => take(async () => {
    abort.current = new AbortController();
    setMaking(0);
    try {
      const video = await local!.make(job.id, { cut: false, subtitles: true }, setMaking, abort.current.signal);
      await saveFile(`${name} with subtitles.mp4`, video);
    } finally {
      setMaking(null);
    }
  });

  if (making !== null) {
    return (
      <div className="making" role="status">
        Drawing the subtitles into the video, {Math.round(making * 100)}%
        <button className="quiet" onClick={() => abort.current?.abort()}>Stop</button>
      </div>
    );
  }
  return (
    <details className="menu" ref={menu}>
      <summary className="button plain">Download</summary>
      <ul>
        {local!.formats.map(({ id, name: format, about }) => (
          <li key={id}>
            <button onClick={() => void take(async () => saveFile(`${name}.${id}`, await local!.write(job.id, id, withNames)))}><strong>{format}</strong><span>{about}</span></button>
          </li>
        ))}
        <li><button onClick={() => void take(async () => print())}><strong>Print or PDF</strong><span>Choose "Save as PDF" in the print window</span></button></li>
        {hasPicture && <li><button onClick={() => void burn()}><strong>Video with subtitles</strong><span>MP4 with the text in the picture</span></button></li>}
      </ul>
    </details>
  );
}
