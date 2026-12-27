import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, local, type Job, type Moment, type SearchStatus, type Snippet, type VideoMatch } from "../api";
import { clock, momentLink, THINGS, titleOf } from "../format";
import { reducedMotion } from "../motion";

const PAGE = 20;
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

function Words({ snippet }: { snippet: Snippet }) {
  return <>{snippet.map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : part.text))}</>;
}

/** The whole video as a line, with a mark at each moment, so that it shows where a topic comes up. */
function Strip({ job, duration, starts, fresh }: { job: Job; duration: number; starts: number[]; fresh: string }) {
  const strip = useRef<HTMLDivElement>(null);
  useGSAP(() => {
    if (reducedMotion()) return;
    gsap.from("a", { scaleY: 0, duration: 0.35, ease: "power2.out", stagger: { amount: Math.min(0.4, starts.length * 0.04) } });
  }, { scope: strip, dependencies: [fresh], revertOnUpdate: true });
  if (duration <= 0) return null;
  // The list below has the same links for keyboards and screen readers
  return (
    <div className="strip" ref={strip} aria-hidden="true">
      {starts.map((start, i) => (
        <a key={i} tabIndex={-1} href={momentLink(job, start)} title={clock(start)} style={{ left: `${Math.min(100, (start / duration) * 100)}%` }} />
      ))}
    </div>
  );
}

function Video({ match, query, onError }: { match: VideoMatch; query: string; onError: (error: unknown) => void }) {
  const [all, setAll] = useState<Moment[] | null>(null);
  const [loading, setLoading] = useState(false);
  const moments = all ?? match.moments;
  const showAll = async () => {
    setLoading(true);
    try {
      const { videos } = await api.search(query, { job_id: match.job.id });
      setAll(videos[0]?.moments ?? match.moments);
    } catch (error) {
      onError(error);
    }
    setLoading(false);
  };
  return (
    <section className="hit">
      <h3><a href={`#/v/${match.job.id}`}>{titleOf(match.job)}</a></h3>
      <p className="soft">{count(match.moment_count, "moment", "moments")}{match.duration > 0 && ` in ${clock(match.duration)}`}</p>
      <Strip job={match.job} duration={match.duration} starts={match.starts} fresh={query} />
      <ol className="moments">
        {moments.map((moment, i) => (
          <li key={i}>
            <a href={momentLink(match.job, moment.start)}>
              <span className="at">{clock(moment.start)}</span>
              <span className="said" dir="auto"><Words snippet={moment.snippet} /></span>
            </a>
          </li>
        ))}
      </ol>
      {!all && match.moment_count > match.moments.length && (
        <button className="quiet" disabled={loading} onClick={() => void showAll()}>Show all {match.moment_count} moments</button>
      )}
    </section>
  );
}

function ModelNote({ status, onDownload }: { status: SearchStatus; onDownload: () => void }) {
  if (status.model === "ready") {
    if (status.understood >= status.passages) return null;
    const percent = Math.floor((status.understood / status.passages) * 100);
    return <p className="soft" role="status">Getting your videos ready for this, {percent}% done. Until then some moments may be missing.</p>;
  }
  if (status.model === "downloading") return <p className="soft" role="status">Downloading the search model. You can keep searching by word.</p>;
  if (status.model === "unsupported") {
    return <p className="soft">To find moments that say the same thing in other words, the server needs: <code>pip install "textora-engine[stt]"</code></p>;
  }
  return (
    <div className="offer">
      <p>
        {status.model === "failed"
          ? "The search model couldn't be downloaded or opened. Check the internet connection, then try again."
          : "Textora can also find moments that say the same thing in other words, even in another language. This needs one free download of about 135 MB, then works without internet."}
      </p>
      {status.can_download && <button className="button plain" onClick={onDownload}>{status.model === "failed" ? "Try again" : "Download"}</button>}
    </div>
  );
}

interface Found {
  query: string;
  videos: VideoMatch[];
  video_count: number;
  moment_count: number;
  truncated: boolean;
}

export function Search({ initial, onError }: { initial: string; onError: (error: unknown) => void }) {
  const [text, setText] = useState(initial);
  const [query, setQuery] = useState(initial.trim());
  const [found, setFound] = useState<Found | null>(null);
  const [close, setClose] = useState<{ query: string; moments: (Moment & { job: Job })[] } | null>(null);
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus({ preventScroll: true }), []);

  // Search while typing. The address keeps the query, so that going back from a video returns here
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = text.trim();
      setQuery(next);
      history.replaceState(null, "", `#/search${next ? `/${encodeURIComponent(next)}` : ""}`);
    }, 250);
    return () => clearTimeout(timer);
  }, [text]);

  const settled = status !== null && status.model !== "downloading" && status.videos >= status.finished_videos
    && (status.model !== "ready" || status.understood >= status.passages);
  const refresh = useCallback(() => api.searchStatus().then(setStatus, onError), [onError]);
  useEffect(() => {
    void refresh();
    if (settled) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
    return () => clearInterval(timer);
  }, [settled, refresh]);

  const videosReady = status?.videos;
  useEffect(() => {
    if (!query) return setFound(null);
    const abort = new AbortController();
    api.search(query, { limit: PAGE }, abort.signal).then(setFound, onError);
    return () => abort.abort();
  }, [query, videosReady, onError]);

  const canUnderstand = status?.model === "ready";
  useEffect(() => {
    if (!query || !canUnderstand) return setClose(null);
    const abort = new AbortController();
    api.searchMeaning(query, abort.signal).then((moments) => setClose({ query, moments }), onError);
    return () => abort.abort();
  }, [query, canUnderstand, settled, onError]);

  const more = async () => {
    if (!found) return;
    setLoadingMore(true);
    try {
      const next = await api.search(found.query, { limit: PAGE, offset: found.videos.length });
      setFound((now) => (now?.query === next.query ? { ...next, videos: [...now.videos, ...next.videos] } : now));
    } catch (error) {
      onError(error);
    }
    setLoadingMore(false);
  };

  const download = () => api.downloadSearchModel().then(refresh, onError);
  const meaningFor = close?.query === query ? close.moments : null;

  return (
    <article className="reader search">
      <header>
        <a className="back" href="#/">All {THINGS}</a>
        <h1 className="title">Search your {THINGS}</h1>
      </header>
      <form role="search" onSubmit={(e) => { e.preventDefault(); setQuery(text.trim()); }}>
        <label htmlFor="search">Find where something was said</label>
        <input id="search" ref={input} type="search" maxLength={200} autoComplete="off" spellCheck={false} value={text}
          aria-describedby="search-help" onChange={(e) => setText(e.target.value)} />
        <p id="search-help" className="soft">Put words in "quotes" to find them exactly in that order.</p>
      </form>

      {status?.finished_videos === 0 && <p className="empty">There is nothing to search yet. <a href="#/">{local ? "Add something" : "Add a video"}</a> first.</p>}

      {query && found && (
        <section aria-labelledby="said-title">
          <h2 id="said-title">{`Said in your ${THINGS}`}</h2>
          <p className="soft" role="status">
            {found.video_count
              ? `${found.truncated ? "More than " : ""}${count(found.moment_count, "moment", "moments")} in ${count(found.video_count, THINGS.slice(0, -1), THINGS)}`
              : `These words aren't said together in any ${THINGS.slice(0, -1)}. Check the spelling, or try fewer words.`}
          </p>
          {found.videos.map((match) => <Video key={`${match.job.id} ${found.query}`} match={match} query={found.query} onError={onError} />)}
          {found.videos.length < found.video_count && (
            <button className="button plain" disabled={loadingMore} onClick={() => void more()}>Show more videos</button>
          )}
        </section>
      )}

      {query && status && status.finished_videos > 0 && (
        <section aria-labelledby="close-title">
          <h2 id="close-title">Close in meaning</h2>
          <ModelNote status={status} onDownload={() => void download()} />
          {canUnderstand && meaningFor && (meaningFor.length ? (
            <>
              <p className="soft">Other moments that may be about this, closest first.</p>
              <ol className="moments">
                {meaningFor.map((moment, i) => (
                  <li key={i}>
                    <a href={momentLink(moment.job, moment.start)}>
                      <span className="at">{clock(moment.start)}</span>
                      <span className="said" dir="auto"><Words snippet={moment.snippet} /></span>
                      <span className="from">{titleOf(moment.job)}</span>
                    </a>
                  </li>
                ))}
              </ol>
            </>
          ) : settled && <p className="soft">No other moment comes close to this.</p>)}
        </section>
      )}
    </article>
  );
}
