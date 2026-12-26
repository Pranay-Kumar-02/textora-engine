export type JobState =
  | "QUEUED" | "ACCEPTED" | "DOWNLOADING" | "MEDIA_VALIDATION" | "AUDIO_EXTRACTION" | "TRANSCRIBING"
  | "NORMALIZING" | "LANGUAGE_VALIDATION" | "QUALITY_CHECK" | "VISION_PROCESSING" | "ALIGNMENT"
  | "DEDUPLICATION" | "EXPORTING" | "COMPLETED" | "FAILED" | "RETRYING" | "CANCELLED";

export interface Job {
  id: string;
  source_uri: string;
  state: JobState;
  progress: number | null;
  created_at: string;
  updated_at: string;
  error_code: string | null;
  error_message: string | null;
  has_media: boolean;
  /** When the video was made: "2024-05-31", "2024-05" or "2024", and what says so. */
  made: { date: string | null; from: "you" | "title" | "youtube" | "file" | null };
  metadata: { title?: string; language?: string; stt_model?: string };
}

export interface Session {
  role: string;
  requires_key: boolean;
  can_submit: boolean;
  can_delete: boolean;
  speech_to_text: boolean;
  max_upload_bytes: number;
  upload_extensions: string[];
}

export interface Artifact {
  id: string;
  artifact_type: "TRANSCRIPT_TXT" | "SRT" | "VTT" | "SEGMENTS_JSON" | "MULTIMODAL_JSON";
}

export interface Transcript {
  language: string;
  text: string;
  segments: { start: number; end: number; text: string }[];
}

export type Snippet = { text: string; match: boolean }[];

export interface Moment {
  start: number;
  snippet: Snippet;
}

export interface VideoMatch {
  job: Job;
  duration: number;
  moment_count: number;
  starts: number[];
  moments: Moment[];
}

export interface SearchResult {
  query: string;
  video_count: number;
  moment_count: number;
  truncated: boolean;
  videos: VideoMatch[];
}

export interface SearchStatus {
  model: "unsupported" | "missing" | "downloading" | "failed" | "ready";
  can_download: boolean;
  videos: number;
  finished_videos: number;
  passages: number;
  understood: number;
}

type ModelState = SearchStatus["model"];

/** A sentence that was also said in another video. */
export interface Repeat {
  start: number;
  end: number;
  /** Its place in the text of the video, in characters that are not spaces. */
  from: number;
  to: number;
  text: string;
  also: { job_id: string; start: number; text: string };
}

export interface Repeats {
  model: ModelState;
  can_download: boolean;
  ready: boolean;
  compared: number;
  /** Other videos that are not compared yet. */
  waiting: number;
  sentences: number;
  repeats: Repeat[];
  videos: Job[];
}

/** Why a video comes after another one. */
export interface PathReason {
  /** The video to watch first. */
  job_id: string;
  said_in: string;
  start: number;
  text: string;
}

export interface VideoPath {
  by: "numbers" | "speech";
  name: string;
  videos: { job_id: string; number: string | null; reasons: PathReason[] }[];
}

export interface LearningPath {
  paths: VideoPath[];
  unplaced: string[];
  /** Finished videos whose text is not read yet. */
  waiting: number;
  videos: Job[];
}

export interface Person {
  id: number;
  /** The name someone gave, or "Speaker 1". */
  name: string;
  named: boolean;
  seconds: number;
}

/** Who speaks in a video. */
export interface Speakers {
  model: ModelState;
  /** From 0 to 1. */
  downloaded: number;
  can_edit: boolean;
  /** Whether the video is on the server, so that Textora can listen to it. */
  has_sound: boolean;
  state: "none" | "waiting" | "listening" | "done" | "failed";
  progress: number | null;
  people: Person[];
  /** The person for each segment of the transcript. */
  lines: (number | null)[];
}

export interface AskStatus extends Omit<SearchStatus, "model"> {
  model: ModelState;
  search_model: ModelState;
  /** From 0 to 1. */
  downloaded: number;
}

export interface AnswerSentence {
  text: string;
  start: number;
  job: Job;
}

type AskEvent =
  | { type: "waiting" }
  | { type: "reading"; excerpts: number }
  | ({ type: "sentence" } & AnswerSentence)
  | { type: "done"; found: boolean; reason: "not_found" | "model" | null };

export interface TimedMoment {
  job_id: string;
  date: string | null;
  start: number;
  text: string;
  /** The name someone gave to the person who says this. */
  speaker: string | null;
}

/** Two moments that seem to go against each other, by their place in the list. */
export interface Change {
  before: number;
  after: number;
}

type ThenVsNowEvent =
  | { type: "moments"; moments: TimedMoment[]; videos: Job[] }
  | { type: "waiting" }
  | { type: "comparing"; done: number; total: number }
  | ({ type: "change" } & Change)
  | { type: "done"; compared: number; reason: "not_found" | "dates" | "people" | "long" | "model" | null };

export interface Settings {
  language: string;
  stt_model: string;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// Kept only until the tab closes, so the key does not stay on a shared computer
const KEY = "textora.key";
export const getKey = () => sessionStorage.getItem(KEY);
export const setKey = (key: string | null) =>
  key ? sessionStorage.setItem(KEY, key) : sessionStorage.removeItem(KEY);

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
