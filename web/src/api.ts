export type JobState =
  | "QUEUED" | "ACCEPTED" | "DOWNLOADING" | "MODEL_DOWNLOAD" | "MEDIA_VALIDATION" | "AUDIO_EXTRACTION" | "TRANSCRIBING"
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
  metadata: { title?: string; language?: string; stt_model?: string; translate?: boolean; phrases?: string };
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

export type ModelState = SearchStatus["model"];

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

export type AskEvent =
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

export type ThenVsNowEvent =
  | { type: "moments"; moments: TimedMoment[]; videos: Job[] }
  | { type: "waiting" }
  | { type: "comparing"; done: number; total: number }
  | ({ type: "change" } & Change)
  | { type: "done"; compared: number; reason: "not_found" | "dates" | "people" | "long" | "model" | null };

export interface Settings {
  language: string;
  stt_model: string;
  /** Write in English what is said in another language. Only the browser version knows this. */
  translate?: boolean;
  /** Names and words to expect, with commas between them. Only the browser version knows this. */
  phrases?: string;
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

/** The server of an installed Textora, or the browser itself on the public website. See vite.config.ts. */
export { api, local } from "#engine";
