import { ALL_FORMATS, AudioSample, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, VideoSample } from "mediabunny";
import { fold } from "./formats";
import type { Line } from "./lines";
import { after, mark, type Part } from "./words";
import { canvasOf } from "./clip";
import { canWrite } from "./writes";

/** What to change in a recording. Cuts and hidden parts have the times of the original, and subtitles those after the cuts. */
export interface Changes { cuts: Part[]; hidden: Part[]; subtitles: Line[] | null }

const FADE = 0.006;
const TONE = 1000;
/** The tone begins earlier and ends later than the words, because their times are not exact. */
const ROOM = 0.15;
export const withRoom = (hidden: Part[]) => hidden.reduce<Part[]>((all, [a, b]) => mark(all, [Math.max(0, a - ROOM), b + ROOM]), []);

/** Make a new recording: parts cut out, private words replaced by a tone, subtitles drawn into the picture. */
export async function make(file: Blob, { cuts, hidden: words, subtitles }: Changes, onProgress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  const hidden = withRoom(words);
  await canWrite();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const picture = await input.getPrimaryVideoTrack();
  if (subtitles && !picture) throw new Error("This file has sound, but no picture to put subtitles on.");
  const draws = picture && (subtitles || cuts.length);
  if (draws && !("VideoEncoder" in window)) throw new Error("This browser can't write videos. A new version of Chrome, Edge, Firefox or Safari can.");
  if (subtitles) await document.fonts.load("600 40px 'Archivo Variable'");
  let canvas: HTMLCanvasElement | null = null;
  const target = new BufferTarget();
  const conversion = await Conversion.init({
    input, output: new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target }), showWarnings: false,
    // A second sound track would still have the private words in it, and the notes in a file can say who and where
    tracks: "primary", ...(hidden.length && { tags: {} }),
    video: !draws ? {} : {
      forceTranscode: true,
      process: (sample) => {
        const { displayWidth: width, displayHeight: height, timestamp: from, duration } = sample;
        const start = after(cuts, from);
        const left = after(cuts, from + duration) - start;
        if (left < Math.min(duration / 2, 0.02)) return null;
        if (!subtitles) {
          const moved = sample.clone();
          moved.setTimestamp(start);
          moved.setDuration(left);
          return moved;
        }
        canvas ??= canvasOf(width, height);
        const pen = canvas.getContext("2d")!;
        sample.draw(pen, 0, 0, width, height);
        const now = start + left / 2;
        const line = subtitles.findLast((l) => l.start <= now);
        if (line && now <= line.end) write(pen, line.text, width, height);
        return new VideoSample(canvas, { timestamp: start, duration: left });
      },
    },
    audio: cuts.length || hidden.length ? { forceTranscode: true, process: changeSound(cuts, hidden) } : {},
  });
  const lost = conversion.discardedTracks.some(({ track }) => track.type === "audio" || track.type === "video");
  if (!conversion.isValid || lost) throw new Error("This browser can't convert this kind of file.");
  conversion.onProgress = onProgress;
  const stop = () => void conversion.cancel();
  signal.addEventListener("abort", stop);
  try {
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
    await conversion.execute();
  } catch (error) {
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return new Blob([target.buffer!], { type: picture ? "video/mp4" : "audio/mp4" });
}

/** How far a moment is from the closest edge of a part that it is in, or -1 when it is in none. */
const within = (parts: Part[], time: number) => { const part = parts.find(([a, b]) => time >= a && time < b); return part ? Math.min(time - part[0], part[1] - time) : -1; };

/** Change sound that comes in pieces. */
export function changeSound(cuts: Part[], hidden: Part[]): (sample: AudioSample) => AudioSample | null {
  let written = 0;
  const edges = cuts.flat();
  return (sample) => {
    const { numberOfFrames: frames, numberOfChannels: channels, sampleRate: rate, timestamp } = sample;
    const end = timestamp + sample.duration;
    const near = (parts: Part[]) => parts.filter(([a, b]) => b > timestamp - FADE && a < end + FADE);
    const [nearCuts, nearHidden, nearEdges] = [near(cuts), near(hidden), edges.filter((e) => e > timestamp - FADE && e < end + FADE)];
    const start = after(cuts, timestamp);
    // Rounding to whole samples must not add up over many cuts
    const at = Math.abs(start - written / rate) < 0.02 ? written / rate : start;
    const data = new Float32Array(frames * channels);
    for (let c = 0; c < channels; c++) sample.copyTo(data.subarray(c * frames, (c + 1) * frames), { planeIndex: c, format: "f32-planar" });
    let kept = 0;
    for (let i = 0; i < frames; i++) {
      const time = timestamp + i / rate;
      if (nearCuts.length && within(nearCuts, time) >= 0) continue;
      const inside = nearHidden.length ? within(nearHidden, time) : -1;
      // Two sounds that don't fit together would click
      const soft = nearEdges.reduce((s, e) => Math.min(s, Math.abs(time - e) / FADE), 1);
      for (let c = 0; c < channels; c++) data[c * frames + kept] = soft * (inside >= 0 ? 0.12 * Math.min(1, inside / FADE) * Math.sin(2 * Math.PI * TONE * time) : data[c * frames + i]!);
      kept++;
    }
    if (!kept) return null;
    written = Math.round(at * rate) + kept;
    const packed = new Float32Array(kept * channels);
    for (let c = 0; c < channels; c++) packed.set(data.subarray(c * frames, c * frames + kept), c * kept);
    return new AudioSample({ data: packed, format: "f32-planar", numberOfChannels: channels, sampleRate: rate, timestamp: at });
  };
}

function write(pen: CanvasRenderingContext2D, text: string, width: number, height: number): void {
  let size = Math.max(14, Math.min(height * 0.055, width * 0.05));
  const rows = fold(text, width > height ? 42 : 26).split("\n");
  const font = () => { pen.font = `600 ${size}px "Archivo Variable", system-ui, sans-serif`; };
  font();
  const widest = Math.max(...rows.map((row) => pen.measureText(row).width));
  if (widest > width * 0.9) { size *= (width * 0.9) / widest; font(); }
  pen.textAlign = "center";
  pen.textBaseline = "alphabetic";
  pen.lineJoin = "round";
  rows.forEach((row, i) => {
    const y = height * 0.94 - (rows.length - 1 - i) * size * 1.25;
    pen.lineWidth = size * 0.22;
    pen.strokeStyle = "rgb(0 0 0 / 85%)";
    pen.strokeText(row, width / 2, y);
    pen.fillStyle = "#fff";
    pen.fillText(row, width / 2, y);
  });
}
