import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { api, ApiError, local, getKey, setKey, type Job, type Session } from "./api";
import { DeckView } from "./deck/DeckView";
import { isActive, titleOf } from "./format";
import { returnToPlace } from "./place";
import { Ask } from "./views/Ask";
import { Intake } from "./views/Intake";
import { KeyGate } from "./views/KeyGate";
import { LearningPath } from "./views/LearningPath";
import { Library } from "./views/Library";
import { Progress } from "./views/Progress";
import { Search } from "./views/Search";
import { ThenVsNow } from "./views/ThenVsNow";
import { TranscriptView } from "./views/TranscriptView";

// Only the public website has this. The version with a server never loads it
const loadStudio = import.meta.env.MODE !== "public" ? null : () => import("./local/Studio");
const Studio = loadStudio && lazy(loadStudio);
// Fetched at once, so the buttons are there before the 3D machine is
void loadStudio?.().catch(() => undefined);

/** The public website can be in a subdirectory, and the app is one step below its front page. */
const HOME = local ? "../" : "/";

interface Route {
  jobId: string | null;
  /** The moment to open the video at, in seconds. */
  at: number | null;
  search: string | null;
  path: boolean;
  /** The topic to compare over time. */
  then: string | null;
  /** A YouTube link that another app shared, to fill in. */
  add: string | null;
  /** A question, about all videos or about one. */
  ask: { jobId: string | null; question: string } | null;
}

function readRoute(): Route {
  const [, jobId = null, at] = /^#\/v\/([\w-]+)(?:\/(\d+(?:\.\d+)?))?$/.exec(location.hash) ?? [];
  const search = /^#\/search(?:\/(.*))?$/.exec(location.hash);
  const then = /^#\/then-vs-now(?:\/(.*))?$/.exec(location.hash);
  const add = /^#\/add\/(.*)$/.exec(location.hash);
  const ask = /^#\/ask(?:\/in\/([\w-]+))?(?:\/(.*))?$/.exec(location.hash);
  return {
    jobId,
    at: at ? Number(at) : null,
    path: location.hash === "#/path",
    add: add ? decode(add[1]) : null,
    then: then ? decode(then[1]) : null,
    search: search ? decode(search[1]) : null,
    ask: ask ? { jobId: ask[1] ?? null, question: decode(ask[2]) } : null,
  };
}

function decode(text = ""): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A link that was cut off in the middle of a character
    return "";
  }
}

/** A link from "textora app --phone" signs in. The key is then taken out of the address, so it does not stay in the history. */
function takeKey(): boolean {
  const key = /^#\/key\/(tx_\w+)$/.exec(location.hash)?.[1];
  if (!key) return false;
  setKey(key);
  history.replaceState(null, "", "#/");
  return true;
}
takeKey();

export const openJob = (id: string | null) => {
  location.hash = id ? `/v/${id}` : "/";
};

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [needsKey, setNeedsKey] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [route, setRoute] = useState(readRoute);
  const { jobId } = route;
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

  useEffect(returnToPlace, []);

  useEffect(() => {
    const move = () => {
      if (takeKey()) void start();
      const next = readRoute();
      // The new page has to be there before its place can be found
      flushSync(() => setRoute(next));
      returnToPlace();
    };
    addEventListener("hashchange", move);
    return () => removeEventListener("hashchange", move);
  }, [start]);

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
    document.title = job ? `${titleOf(job)} | Textora` : route.path ? "Learning path | Textora" : route.then !== null ? "Then vs now | Textora" : route.ask ? "Ask | Textora" : route.search !== null ? "Search | Textora" : "Textora";
  }, [job, route.search, route.ask, route.path, route.then]);

  const added = (next: Job, open = true) => {
    setJobs((all) => [next, ...(all ?? []).filter((j) => j.id !== next.id)]);
    if (open) openJob(next.id);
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
          {local && <a href="#/">Your texts</a>}
          {session && !local && <a href="#/ask">Ask</a>}
          {session && <a href="#/search">Search</a>}
          <a href={`${HOME}?about`}>About</a>
          <a href={`${HOME}developer/`}>Developer</a>
          {local && <a href={`${HOME}install/`}>Install</a>}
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
        {route.ask && session ? (
          <Ask key={`${route.ask.jobId} ${route.ask.question}`} jobId={route.ask.jobId} initial={route.ask.question} onError={fail} />
        ) : route.path && session ? (
          <LearningPath finished={jobs?.filter((j) => j.state === "COMPLETED").length ?? 0} onError={fail} />
        ) : route.then !== null && session ? (
          <ThenVsNow key={route.then} initial={route.then} canEdit={session.can_submit} onError={fail} />
        ) : route.search !== null && session ? (
          <Search initial={route.search} onError={fail} />
        ) : reading && job ? (
          <TranscriptView key={`${job.id} ${route.at}`} job={job} at={route.at} canDelete={session?.can_delete ?? false} onDeleted={deleted} onError={fail} />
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
                  session && Studio ? <Suspense><Studio session={session} onAdded={added} /></Suspense> : session && <Intake key={route.add} session={session} initialLink={route.add ?? ""} onAdded={added} />
                )}
              </div>
              <DeckView running={running} progress={running ? (current?.progress ?? null) : null} />
            </section>
            {!jobId && jobs && <Library jobs={jobs} canSubmit={session?.can_submit ?? false} onError={fail} />}
          </>
        )}
      </main>
    </>
  );
}
