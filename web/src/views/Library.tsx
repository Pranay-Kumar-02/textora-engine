import { useState } from "react";
import type { Job } from "../api";
import { isActive, stageOf, titleOf, when } from "../format";

export function Library({ jobs, canSubmit }: { jobs: Job[]; canSubmit: boolean }) {
  const [query, setQuery] = useState("");
  return (
    <section className="library" aria-labelledby="library-title">
      <div className="library-top">
        <h2 id="library-title">Your videos</h2>
        {jobs.filter((job) => job.state === "COMPLETED").length > 1 && (
          <div className="ways">
            <a className="button plain" href="#/path">Learning path</a>
            <a className="button plain" href="#/then-vs-now">Then vs now</a>
          </div>
        )}
        {jobs.some((job) => job.state === "COMPLETED") && (
          <form role="search" className="joined" onSubmit={(e) => { e.preventDefault(); location.hash = `/search/${encodeURIComponent(query.trim())}`; }}>
            <input type="search" maxLength={200} aria-label="Search everything said in your videos" placeholder="Search everything said" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className="button plain">Search</button>
          </form>
        )}
      </div>
      {jobs.length === 0 ? (
        <p className="empty">{canSubmit ? "Nothing here yet. The videos you add will be listed here with their text." : "There are no videos on this server yet."}</p>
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
