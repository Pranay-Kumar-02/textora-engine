import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Person, type Speakers as Found } from "../api";
import { reducedMotion } from "../motion";
import { forgetComparisons } from "./ThenVsNow";

const isWorking = (found: Found) => found.state === "waiting" || found.state === "listening" || found.model === "downloading";

/** Who speaks in the video. Asks again while that is being worked out. */
export function useSpeakers(jobId: string, onError: (error: unknown) => void) {
  const [speakers, setSpeakers] = useState<Found | null>(null);
  // The text waits for the first answer, so that it doesn't move once names are added
  const [asked, setAsked] = useState(false);
  const working = speakers !== null && isWorking(speakers);
  const refresh = useCallback(() => api.speakers(jobId).then(setSpeakers, onError).finally(() => setAsked(true)), [jobId, onError]);
  useEffect(() => void refresh(), [refresh]);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
    return () => clearInterval(timer);
  }, [working, refresh]);

  /** Send a change, and show what the server makes of it. */
  const change = useCallback(async (send: () => Promise<unknown>) => {
    try {
      await send();
      forgetComparisons();
    } catch (error) {
      onError(error);
    }
    await refresh();
  }, [refresh, onError]);
  return { speakers, asked, change };
}

const share = (seconds: number, all: number) => {
  const percent = Math.round((seconds / all) * 100);
  return percent < 1 ? "under 1%" : `${percent}%`;
};

function People({ found, lines, length, onName }: { found: Found; lines: { start: number; end: number }[]; length: number; onName: (person: Person, name: string) => void }) {
  const list = useRef<HTMLUListElement>(null);
  useGSAP(() => {
    if (!reducedMotion()) gsap.from(".talk > div", { scaleX: 0, transformOrigin: "left", duration: 0.7, ease: "power2.out", stagger: 0.06, clearProps: "all" });
  }, { scope: list });
  const all = found.people.reduce((sum, p) => sum + p.seconds, 0) || 1;
  return (
    <ul className="people" ref={list}>
      {found.people.map((person) => (
        <li key={person.id}>
          {found.can_edit ? (
            <input key={person.name} type="text" maxLength={60} autoComplete="off" placeholder={person.name} defaultValue={person.named ? person.name : ""}
              aria-label={`Name of ${person.name}`}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              onBlur={(e) => {
                const name = e.currentTarget.value.trim();
                if (name !== (person.named ? person.name : "")) onName(person, name);
              }} />
          ) : <span className="name">{person.name}</span>}
          <span className="talk" aria-hidden="true">
            <div>
              {length > 0 && lines.map(({ start, end }, i) => found.lines[i] === person.id && (
                <span key={i} style={{ left: `${(start / length) * 100}%`, width: `${((end - start) / length) * 100}%` }} />
              ))}
            </div>
          </span>
          <span className="soft">{share(person.seconds, all)}</span>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  jobId: string;
  found: Found;
  lines: { start: number; end: number }[];
  /** Length of the video, in seconds. */
  length: number;
  shown: boolean;
  onShow: (shown: boolean) => void;
  change: (send: () => Promise<unknown>) => Promise<void>;
}

export function Speakers({ jobId, found, lines, length, shown, onShow, change }: Props) {
  const { model, state, people, can_edit } = found;
  const [sending, setSending] = useState(false);
  if (state === "none" && (!can_edit || !found.has_sound || model === "unsupported")) return null;

  const send = async (action: () => Promise<unknown>) => {
    setSending(true);
    await change(action);
    setSending(false);
  };
  const start = (label: string) => can_edit && (
    <button className="button plain" disabled={sending} onClick={() => void send(() => api.findSpeakers(jobId))}>{label}</button>
  );

  let content;
  if (state === "done") {
    content = !people.length ? <p className="soft">Textora heard no clear voices in this video.</p> : (
      <>
        <p className="soft">
          {people.length === 1 ? "Textora hears one person here." : `Textora hears ${people.length} people here. It can mix up voices that sound alike.`}
          {can_edit && " Type a name to use it in the text."}
          {can_edit && people.length > 1 && " Two people with the same name become one."}
        </p>
        <People found={found} lines={lines} length={length} onName={(person, name) => void change(() => api.nameSpeaker(jobId, person.id, name || null))} />
        <button className="button plain" aria-pressed={shown} onClick={() => onShow(!shown)}>{shown ? "Hide names in the text" : "Show names in the text"}</button>
        {shown && <p className="soft">{can_edit && "To correct a paragraph, choose another name above it. "}Copied and downloaded text has the names too.</p>}
      </>
    );
  } else if (model === "failed") {
    content = <><p className="soft">The speaker models couldn't be downloaded or opened. Check the internet connection, then try again.</p>{start("Try again")}</>;
  } else if (state === "failed") {
    content = <><p className="soft">Textora couldn't work out who speaks here. The sound of the file may be damaged.</p>{start("Try again")}</>;
  } else if (state === "none" || model === "missing") {
    content = (
      <>
        <p className="soft">
          Textora can tell voices apart and show who says what. That takes a few minutes for each hour of video, on this computer.
          {model === "missing" && " It needs one free download of about 95 MB, then works without internet."}
        </p>
        {start(model === "missing" ? "Download and start" : "Find the speakers")}
      </>
    );
  } else {
    const done = model === "downloading" ? found.downloaded : state === "listening" ? found.progress : null;
    const step = model === "downloading" ? "Downloading the speaker models" : state === "listening" ? "Listening to who speaks" : "Waiting for another video to finish";
    content = (
      <>
        <p className="soft" role="status">{step}{done !== null && `, ${Math.floor(done * 100)}% done`}. You can leave this page, it continues on its own.</p>
        <progress max={1} value={done ?? undefined} aria-label={step} />
        {can_edit && <button className="button plain" disabled={sending} onClick={() => void send(() => api.forgetSpeakers(jobId))}>Stop</button>}
      </>
    );
  }
  return (
    <section className="news" aria-label="Who is speaking">
      <h2>Who is speaking</h2>
      {content}
    </section>
  );
}

/** The name above a paragraph, which can be corrected. */
export function Speaker({ found, person, again, onChoose }: { found: Found; person: number | null; again: boolean; onChoose: (person: number | "new" | null) => void }) {
  const name = found.people.find((p) => p.id === person)?.name ?? "Not known";
  const look = again || person === null ? "who again" : "who";
  if (!found.can_edit) return <span className={look}>{name}</span>;
  return (
    <span className={look}>
      <select value={person ?? ""} aria-label={`Speaker: ${name}. Choose who says this`}
        onChange={(e) => onChoose(e.target.value === "new" ? "new" : e.target.value === "" ? null : Number(e.target.value))}>
        {found.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value="new">Someone else</option>
        <option value="">Not known</option>
      </select>
    </span>
  );
}
