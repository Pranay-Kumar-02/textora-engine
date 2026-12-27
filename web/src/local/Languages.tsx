import { useCallback, useEffect, useRef, useState } from "react";
import { local } from "../api";
import { languageName } from "../format";
import { modelsFor, SOURCES, targetsOf } from "./pairs";

const HERE = "textora-translation";
const had = () => new Set((localStorage.getItem(HERE) ?? "").split(" ").filter(Boolean));
const byName = (a: string, b: string) => languageName(a)!.localeCompare(languageName(b)!);

/** The language the text is shown in. Translating happens in the browser. */
export default function Languages({ jobId, onShown, onError }: { jobId: string; onShown: () => void; onError: (error: unknown) => void }) {
  const [state, setState] = useState<{ language: string; shown: string | null; done: string[] } | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  const [working, setWorking] = useState<{ step: "model" | "text"; done: number } | null>(null);
  const here = useRef(true);
  const refresh = useCallback(() => local!.languages(jobId).then((s) => here.current && setState(s), onError), [jobId, onError]);
  useEffect(() => {
    here.current = true;
    void refresh();
    return () => { here.current = false; local!.stopTranslating(); };
  }, [refresh]);
  if (!state || !SOURCES.length) return null;

  if (!state.language || state.language === "unknown") {
    return (
      <div className="in-language">
        <label htmlFor="spoken-language">To translate this, choose the language it is in</label>
        <select id="spoken-language" value="" onChange={(e) => void local!.setLanguage(jobId, e.target.value).then(() => { void refresh(); onShown(); }, onError)}>
          <option value="" disabled>Choose</option>
          {[...SOURCES].sort(byName).map((code) => <option key={code} value={code}>{languageName(code)}</option>)}
        </select>
      </div>
    );
  }
  const targets = targetsOf(state.language).sort(byName);
  if (!targets.length) return null;

  const translate = async (to: string) => {
    setWanted(to);
    setWorking({ step: "model", done: 0 });
    try {
      await local!.translate(jobId, to, (step, done) => {
        if (step === "text") localStorage.setItem(HERE, [...had(), ...modelsFor(state.language, to)].filter((m, i, all) => all.indexOf(m) === i).join(" "));
        if (here.current) setWorking({ step, done });
      });
      if (here.current) { setWanted(null); onShown(); }
    } catch (error) {
      if (here.current && !(error instanceof DOMException && error.name === "AbortError")) onError(error);
    }
    if (here.current) { setWorking(null); void refresh(); }
  };
  const choose = (code: string) => {
    if (code && !state.done.includes(code)) {
      if (modelsFor(state.language, code).every((m) => had().has(m))) void translate(code);
      else setWanted(code);
      return;
    }
    setWanted(null);
    void local!.show(jobId, code || null).then(() => { void refresh(); onShown(); }, onError);
  };
  const missing = wanted ? modelsFor(state.language, wanted).filter((m) => !had().has(m)).length : 0;
  const step = working?.step === "text" ? "Translating" : missing ? "Downloading the translation model" : "Opening the translation model";
  return (
    <div className="in-language">
      <label htmlFor="shown-language">Read it in</label>
      <select id="shown-language" value={wanted ?? state.shown ?? ""} disabled={working !== null} onChange={(e) => choose(e.target.value)}>
        <option value="">{languageName(state.language)}, the original</option>
        {targets.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}
      </select>
      {working ? (
        <>
          <p className="soft" role="status">{step}, {Math.floor(working.done * 100)}% done. Stay on this page.</p>
          <progress max={1} value={working.done} aria-label={step} />
          <button className="button plain" onClick={() => { local!.stopTranslating(); setWanted(null); }}>Stop</button>
        </>
      ) : wanted ? (
        <>
          <p className="soft">Textora translates this on your device. {missing ? `It needs one free download of about ${missing * 110} MB for this language, then works without internet.` : ""}</p>
          <button className="button plain" onClick={() => void translate(wanted)}>{missing ? "Download and translate" : "Translate"}</button>
        </>
      ) : state.shown && <p className="soft">Translated by a small model on your device, so check what matters. Copies and downloads are in this language too.</p>}
    </div>
  );
}
