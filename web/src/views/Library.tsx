import { useState } from "react";
import { local, type Job } from "../api";
import { saveFile } from "../device";
import { isActive, stageOf, titleOf, when } from "../format";

function DownloadAll({ onError }: { onError: (error: unknown) => void }) {
  return (
    <select aria-label="Download all texts" value="" onChange={(e) => {
      const format = e.target.value;
      void local!.everything(format).then((zip) => saveFile(`Textora ${format}.zip`, zip)).catch(onError);
    }}>
      <option value="" disabled>Download all</option>
      {local!.formats.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>
  );
}

export function Library({ jobs, canSubmit, onError }: { jobs: Job[]; canSubmit: boolean; onError: (error: unknown) => void }) {
  const [query, setQuery] = useState("");
  const finished = jobs.filter((job) => job.state === "COMPLETED").length;
  return (
    <section className="library" aria-labelledby="library-title">
      <div className="library-top">
        <h2 id="library-title">{local ? "Your texts" : "Your videos"}</h2>
        {local && finished > 1 && <div className="ways"><DownloadAll onError={onError} /></div>}
        {!local && finished > 1 && (
          <div className="ways">
            <a className="button plain" href="#/path">Learning path</a>
            <a className="button plain" href="#/then-vs-now">Then vs now</a>
          </div>
        )}
        {finished > 0 && (
          <form role="search" className="joined" onSubmit={(e) => { e.preventDefault(); location.hash = `/search/${encodeURIComponent(query.trim())}`; }}>
            <input type="search" maxLength={200} aria-label="Search everything said in your videos" placeholder="Search everything said" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className="button plain">Search</button>
          </form>
        )}
      </div>
      {jobs.length === 0 ? (
        <p className="empty">{local ? "Nothing here yet. What you add is kept in this browser, and only here." : canSubmit ? "Nothing here yet. The videos you add will be listed here with their text." : "There are no videos on this server yet."}</p>
      ) : (
        <ul>
          {jobs.map((job) => (
            <li key={job.id}>
              <a href={`#/v/${job.id}`}>
                <span className="name">{titleOf(job)}</span>
                <span className={`state ${job.state.toLowerCase()} ${isActive(job) ? "active" : ""}`}>
                  {stageOf(job)}{isActive(job) && job.progress !== null && ` ${Math.round(job.progress * 100)}%`}
                </span>
                <time dateTime={job.created_at}>{when(job.created_at)}</time>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
