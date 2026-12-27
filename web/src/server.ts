import { ApiError, getKey, type Artifact, type AskEvent, type AskStatus, type Job, type LearningPath, type Moment, type Repeats, type SearchResult, type SearchStatus, type Session, type Settings, type Speakers, type ThenVsNowEvent } from "./api";

const authHeaders = (): Record<string, string> => {
  const key = getKey();
  return key ? { "X-API-Key": key } : {};
};

function messageFrom(body: unknown, status: number): string {
  const data = body as { detail?: unknown; error?: { message?: string } } | null;
  if (data?.error?.message) return data.error.message;
  if (typeof data?.detail === "string") return data.detail;
  return status >= 500 ? "The server had a problem. Try again in a moment." : "The server did not accept this request.";
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { ...authHeaders(), ...init.headers } });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError("Can't reach the Textora server. Check that it is still running.", 0);
  }
  if (!response.ok) throw new ApiError(messageFrom(await response.json().catch(() => null), response.status), response.status);
  return response;
}

/** Send JSON, and read the reply as one JSON object per line while it arrives. */
async function* stream<T>(path: string, body: object, signal: AbortSignal): AsyncGenerator<T> {
  const response = await request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) if (line) yield JSON.parse(line) as T;
  }
}

const get = <T,>(path: string, signal?: AbortSignal) => request(path, { signal }).then((r) => r.json() as Promise<T>);

const changeSpeakers = (jobId: string, change: object) =>
  request(`/v1/jobs/${encodeURIComponent(jobId)}/speakers`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });

export const api = {
  session: () => get<Session>("/v1/session"),
  jobs: (signal?: AbortSignal) => get<Job[]>("/v1/jobs?limit=100", signal),
  job: (id: string, signal?: AbortSignal) => get<Job>(`/v1/jobs/${encodeURIComponent(id)}`, signal),
  artifacts: (id: string, signal?: AbortSignal) => get<Artifact[]>(`/v1/jobs/${encodeURIComponent(id)}/artifacts`, signal),
  cancel: (id: string) => request(`/v1/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),

  setDate: (id: string, date: string | null) =>
    request(`/v1/jobs/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date }) }),
  remove: (id: string) => request(`/v1/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  mediaLink: async (id: string): Promise<string> => {
    const response = await request(`/v1/jobs/${encodeURIComponent(id)}/media-link`, { method: "POST" });
    return ((await response.json()) as { url: string }).url;
  },

  artifactContent: (jobId: string, artifactId: string, signal?: AbortSignal, withSpeakers = false) =>
    request(`/v1/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(artifactId)}/content${withSpeakers ? "?speakers=true" : ""}`, { signal }),

  speakers: (jobId: string) => get<Speakers>(`/v1/jobs/${encodeURIComponent(jobId)}/speakers`),
  findSpeakers: (jobId: string) => request(`/v1/jobs/${encodeURIComponent(jobId)}/speakers`, { method: "POST" }),
  forgetSpeakers: (jobId: string) => request(`/v1/jobs/${encodeURIComponent(jobId)}/speakers`, { method: "DELETE" }),
  nameSpeaker: (jobId: string, person: number, name: string | null) => changeSpeakers(jobId, { person, name }),
  /** Say who speaks from the first to the last of these segments. */
  assignSpeaker: (jobId: string, lines: [number, number], person: number | "new" | null) => changeSpeakers(jobId, { lines, person }),

  search: (query: string, options: { limit?: number; offset?: number; job_id?: string }, signal?: AbortSignal) =>
    get<SearchResult>(`/v1/search?${new URLSearchParams({ q: query, ...Object.fromEntries(Object.entries(options).map(([k, v]) => [k, String(v)])) })}`, signal),
  searchMeaning: async (query: string, signal?: AbortSignal) =>
    (await get<{ moments: (Moment & { job: Job })[] }>(`/v1/search?${new URLSearchParams({ q: query, mode: "meaning" })}`, signal)).moments,
  repeats: (jobId: string) => get<Repeats>(`/v1/jobs/${jobId}/repeats`),
  learningPath: () => get<LearningPath>("/v1/learning-path"),
  searchStatus: () => get<SearchStatus>("/v1/search/status"),
  downloadSearchModel: () => request("/v1/search/model", { method: "POST" }),

  askStatus: () => get<AskStatus>("/v1/ask/status"),
  downloadAnswerModel: () => request("/v1/ask/model", { method: "POST" }),
  /** The answer arrives sentence by sentence, one JSON object per line. */
  ask: (question: string, jobId: string | null, signal: AbortSignal) =>
    stream<AskEvent>("/v1/ask", { question, job_id: jobId }, signal),
  /** What was said comes first, then each change that is found. */
  thenVsNow: (topic: string, signal: AbortSignal) => stream<ThenVsNowEvent>("/v1/then-vs-now", { topic }, signal),

  submit: async (source: string, settings: Settings, title?: string): Promise<Job> => {
    const response = await request("/v1/jobs", {
      method: "POST",
      // A new key each time, so that trying a failed video again starts a new job
      headers: { "Content-Type": "application/json", "Idempotency-Key": newId() },
      body: JSON.stringify({ source_uri: source, title, ...settings }),
    });
    return ((await response.json()) as { job: Job }).job;
  },

  // XMLHttpRequest, because fetch cannot report upload progress
  upload: (file: File, onProgress: (done: number) => void, signal: AbortSignal): Promise<string> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/v1/uploads?filename=${encodeURIComponent(file.name)}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      for (const [name, value] of Object.entries(authHeaders())) xhr.setRequestHeader(name, value);
      xhr.responseType = "json";
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () =>
        xhr.status === 201
          ? resolve((xhr.response as { upload_id: string }).upload_id)
          : reject(new ApiError(messageFrom(xhr.response, xhr.status), xhr.status));
      xhr.onerror = () => reject(new ApiError("The upload stopped before it finished. Try again.", 0));
      xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
      xhr.send(file);
    }),
};

// crypto.randomUUID only exists on https and localhost, and Textora may run on a home network
function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type Engine = typeof api;

/** What only the version inside the browser can do. */
export const local = null as typeof import("./local/engine").local | null;
