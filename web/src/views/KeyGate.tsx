import { useState, type FormEvent } from "react";
import { api, ApiError, setKey } from "../api";
import { android } from "../device";

export function KeyGate({ onKey }: { onKey: () => Promise<void> }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const key = value.trim();
    if (!key) return setError("Paste your key first.");
    // Header values can only hold plain characters, and no key has others
    if (!/^[\x21-\x7e]+$/.test(key)) return setError("That doesn't look like a Textora key. Keys start with tx_.");
    setChecking(true);
    setKey(key);
    try {
      await api.session();
      await onKey();
    } catch (e) {
      setKey(null);
      const refused = e instanceof ApiError && (e.status === 401 || e.status === 403);
      setError(refused ? "This key doesn't work. It may be mistyped or cancelled." : (e as Error).message);
      setChecking(false);
    }
  };

  return (
    <>
      <h1>Enter your key</h1>
      <p className="lede">This Textora server is private. The person who runs it can give you a key.</p>
      <form className="intake" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="key">Your key</label>
          <div className="joined">
            <input id="key" type="password" autoComplete="off" spellCheck={false} value={value} aria-invalid={!!error}
              aria-describedby={error ? "key-error" : undefined} onChange={(e) => { setValue(e.target.value); setError(null); }} />
            <button className="button" disabled={checking}>{checking ? "Checking" : "Open Textora"}</button>
          </div>
        </div>
        {error && <p id="key-error" className="error" role="alert">{error}</p>}
      </form>
      {android && <button className="button plain" onClick={() => android!.connect()}>Scan the code again</button>}
      <details className="help">
        <summary>I run this server</summary>
        <p>Create a key in a terminal, using the same output folder as the server:</p>
        <code>textora-engine keys create --output ./output</code>
      </details>
    </>
  );
}
