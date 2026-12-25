import { useCallback, useEffect, useState } from "react";
import { api, ApiError, getKey, setKey, type Job, type Session } from "./api";
import { DeckView } from "./deck/DeckView";
import { isActive, titleOf } from "./format";
import { scrollTo } from "./motion";
import { Intake } from "./views/Intake";
import { KeyGate } from "./views/KeyGate";
import { Library } from "./views/Library";
import { Progress } from "./views/Progress";
import { TranscriptView } from "./views/TranscriptView";

const openJobId = () => /^#\/v\/([\w-]+)$/.exec(location.hash)?.[1] ?? null;
export const openJob = (id: string | null) => {
  location.hash = id ? `/v/${id}` : "/";
};

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [needsKey, setNeedsKey] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [jobId, setJobId] = useState(openJobId);
  const [missing, setMissing] = useState<string | null>(null);

  const fail = useCallback((error: unknown) => {
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof ApiError && (error.status === 401 || (error.status === 403 && /key/i.test(error.message)))) {
      setKey(null);
      setSession(null);
      setJobs(null);
      setNeedsKey(true);
    } else setProblem(error instanceof Error ? error.message : "Something went wrong.");
  }, []);

  const start = useCallback(async () => {
    try {
      setSession(await api.session());
      setNeedsKey(false);
      setProblem(null);
    } catch (error) {
      fail(error);
    }
  }, [fail]);

  useEffect(() => void start(), [start]);

  useEffect(() => {
    const move = () => {
      setJobId(openJobId());
      scrollTo(0, true);
    };
    addEventListener("hashchange", move);
    return () => removeEventListener("hashchange", move);
  }, []);

  // Refresh often while something runs, and seldom otherwise. Stops while the tab is hidden
  const anyActive = jobs?.some(isActive) ?? false;
  useEffect(() => {
    if (!session) return;
    const abort = new AbortController();
    let timer = 0;
    const refresh = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      try {
        const next = await api.jobs(abort.signal);
        setJobs(next);
        setProblem(null);
      } catch (error) {
        fail(error);
      }
      if (!abort.signal.aborted) timer = window.setTimeout(refresh, anyActive ? 1000 : 15000);
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [session, anyActive, fail]);

  // A video that is too old for the list is loaded on its own
  const listed = jobs?.find((j) => j.id === jobId) ?? null;
  const [older, setOlder] = useState<Job | null>(null);
  const job = listed ?? (older?.id === jobId ? older : null);
  useEffect(() => {
    if (!jobId || !jobs || job) return;
    const abort = new AbortController();
    api.job(jobId, abort.signal).then(setOlder, (error: unknown) => {
      if (error instanceof ApiError && (error.status === 404 || error.status === 403)) setMissing(jobId);
      else fail(error);
    });
    return () => abort.abort();
  }, [jobId, jobs, job, fail]);

  useEffect(() => {
    document.title = job ? `${titleOf(job)} | Textora` : "Textora";
  }, [job]);

  const added = (next: Job) => {
    setJobs((all) => [next, ...(all ?? []).filter((j) => j.id !== next.id)]);
    openJob(next.id);
  };

  const deleted = (gone: Job) => {
    setJobs((all) => (all ?? []).filter((j) => j.id !== gone.id));
    setOlder(null);
    openJob(null);
  };

  const running = job ? isActive(job) : anyActive;
  const current = job ?? jobs?.find((j) => isActive(j) && j.state !== "QUEUED") ?? null;
  const reading = job?.state === "COMPLETED";

  return (
    <>
      <header className="bar">
        <a className="wordmark" href="#/">Textora</a>
        <nav aria-label="Main">
          <a href="/?about">About Textora</a>
          <a href="/developer/">Developer</a>
          {session?.requires_key && getKey() && (
            <button className="quiet" onClick={() => { setKey(null); setSession(null); setJobs(null); setNeedsKey(true); }}>
              Sign out
            </button>
          )}
        </nav>
      </header>
      {problem && (
        <div className="notice" role="alert">
          <p>{problem}</p>
          <button className="quiet" onClick={() => void start()}>Try again</button>
        </div>
      )}
      <main>
        {reading && job ? (
          <TranscriptView key={job.id} job={job} canDelete={session?.can_delete ?? false} onDeleted={deleted} onError={fail} />
        ) : (
          <>
            <section className="stage">
              <div className="stage-copy">
                {needsKey ? (
                  <KeyGate onKey={start} />
                ) : jobId && missing === jobId ? (
                  <>
                    <h1>This video isn't here</h1>
                    <p className="lede">It may belong to another account, or the link is incomplete.</p>
                    <a className="button" href="#/">Go to your videos</a>
                  </>
                ) : jobId ? (
                  job && <Progress key={job.id} job={job} canSubmit={session?.can_submit ?? false} canDelete={session?.can_delete ?? false} onAdded={added} onDeleted={deleted} onError={fail} />
                ) : (
                  session && <Intake session={session} onAdded={added} />
                )}
              </div>
              <DeckView running={running} progress={running ? (current?.progress ?? null) : null} />
            </section>
            {!jobId && jobs && <Library jobs={jobs} canSubmit={session?.can_submit ?? false} />}
          </>
        )}
      </main>
    </>
  );
}
