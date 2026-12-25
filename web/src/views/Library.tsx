import type { Job } from "../api";
import { isActive, stageOf, titleOf, when } from "../format";

export function Library({ jobs, canSubmit }: { jobs: Job[]; canSubmit: boolean }) {
  return (
    <section className="library" aria-labelledby="library-title">
      <h2 id="library-title">Your videos</h2>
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
