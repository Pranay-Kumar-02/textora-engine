import { local, type Job, type Transcript } from "./api";

const FINISHED = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
export const isActive = (job: Job) => !FINISHED.has(job.state);

const YOUTUBE = /^https:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//;
export const isYouTube = (job: Job) => YOUTUBE.test(job.source_uri);

export const titleOf = (job: Job) =>
  job.metadata.title?.replaceAll("_", " ") ?? (isYouTube(job) ? "YouTube video" : job.source_uri);

/** The website also takes sound and subtitles, so it speaks of texts. */
export const THINGS = local ? "texts" : "videos";

export const momentLink = (job: Job, start: number) => `#/v/${job.id}/${start}`;

export function stageOf(job: Job): string {
  switch (job.state) {
    case "QUEUED": return "Waiting to start";
    case "RETRYING": return "Trying again";
    case "DOWNLOADING": return "Getting the captions from YouTube";
    case "MODEL_DOWNLOAD": return "Getting the speech model";
    case "AUDIO_EXTRACTION": return "Taking the sound out of the video";
    case "TRANSCRIBING":
      if (job.progress !== null) return "Turning speech into text";
      return isYouTube(job) ? "Starting" : "Loading the speech model";
    case "COMPLETED": return "Ready";
    case "FAILED": return "Didn't work";
    case "CANCELLED": return "Stopped";
    default: return "Starting";
  }
}

export function explainFailure(job: Job): string {
  switch (job.error_code) {
    case "NO_TRANSCRIPT":
      return "This video has no captions to read. If you have the video file, upload it and Textora will listen to it instead.";
    case "LANGUAGE_MISMATCH":
      return "The video isn't in the language you chose. Try again with the language set to Detect.";
    case "QUALITY_FAILURE":
      return "Textora couldn't find enough clear speech in this video.";
    case "RATE_LIMITED":
      return "YouTube is limiting requests from your network. Wait a few minutes, then try again.";
    case "SOURCE_NOT_FOUND":
      return "YouTube says this video is private, removed or doesn't exist. Check the link.";
    case "NETWORK_ERROR":
      return isYouTube(job)
        ? "Textora couldn't reach YouTube. Check the internet connection, then try again."
        : local
        ? "The speech model couldn't be downloaded. Check the internet connection, then try again. After the first time it works offline."
        : "The speech model isn't on this computer yet. Connect to the internet once to download it, then try again. After that it works offline.";
    case "MEDIA_CORRUPT":
      return "Textora couldn't read sound from this file. It may be damaged, or have no sound.";
    default:
      return "Textora couldn't finish this video.";
  }
}

export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const [h, m, r] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), String(s % 60).padStart(2, "0")];
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function when(iso: string): string {
  const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (minutes > -1) return "just now";
  if (minutes > -60) return relative.format(minutes, "minute");
  if (minutes > -1440) return relative.format(Math.round(minutes / 60), "hour");
  if (minutes > -10080) return relative.format(Math.round(minutes / 1440), "day");
  return new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
}

/** "2024-05-31", "2024-05" or "2024" in words. */
export function day(date: string): string {
  const [year, month, dayOfMonth] = date.split("-").map(Number);
  return new Date(year!, (month ?? 1) - 1, dayOfMonth ?? 1).toLocaleDateString("en", {
    year: "numeric", ...(month && { month: "short" }), ...(dayOfMonth && { day: "numeric" }),
  });
}

export function dateSource(job: Job): string {
  switch (job.made.from) {
    case "you": return "set by you";
    case "title": return "from its title";
    case "youtube": return "published on YouTube";
    case "file": return "from the video file";
    default: return "";
  }
}

const languages = new Intl.DisplayNames(["en"], { type: "language" });
export function languageName(code: string): string | null {
  if (!code || code === "unknown") return null;
  try {
    return languages.of(code) ?? code;
  } catch {
    return code;
  }
}

export interface Paragraph {
  start: number;
  text: string;
  /** Where each spoken line is in the text, and from when it is heard. */
  lines: { start: number; from: number; to: number }[];
  /** The first and the last of its segments. */
  segments: [number, number];
  person: number | null;
}

/** Join short caption lines into paragraphs, ending at a sentence where there is one, and where someone else speaks. */
export function paragraphs(segments: Transcript["segments"], people: (number | null)[] = []): Paragraph[] {
  const result: Paragraph[] = [];
  let open = false;
  for (const [i, { start, text }] of segments.entries()) {
    const last = result.at(-1);
    const person = people[i] ?? null;
    if (open && last && last.person === person) last.text += " ";
    else result.push({ start, text: "", lines: [], segments: [i, i], person });
    const current = result.at(-1)!;
    const from = current.text.length;
    current.text += text.trim();
    current.segments[1] = i;
    current.lines.push({ start, from, to: current.text.length });
    const ended = /[.!?…。！？]["'”’)]?$/.test(text.trim());
    open = !((ended && current.text.length > 280) || current.text.length > 700);
  }
  return result;
}
