import { ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSource, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec, Input, Mp4OutputFormat, Output, VideoSampleSink } from "mediabunny";
import { barsOf, before, canvasOf, drawClip, loadFont, SHAPES, type Look, type Plan } from "./clip";
import { changeSound, withRoom } from "./make";
import type { Loudness, Part } from "./words";
import { canWrite } from "./writes";

const BITRATE = 7_000_000;
const SOUND = { numberOfChannels: 2, sampleRate: 48000, bitrate: 160_000 };

/** A steady number of pictures per second, close to that of the recording. Captions move even where its picture stands still. */
export const rateFor = (rate: number) => { while (rate > 31) rate /= 2; return rate >= 20 ? rate : 30; };

/** Make the video of a clip. Only its own part of the recording is read, so that it takes as long for a short video as for a long one. */
export async function makeClip(file: Blob, plan: Plan, look: Look, hidden: Part[], loudness: Loudness | null, onProgress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  if (!("VideoEncoder" in window)) throw new Error("This browser can't write videos. A new version of Chrome, Edge, Firefox or Safari can.");
  await Promise.all([loadFont(), canWrite()]);
  using input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const [picture, sound] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
  if ((picture && !(await picture.canDecode())) || (sound && !(await sound.canDecode()))) throw new Error("This browser can't convert this kind of file.");
  const format = new Mp4OutputFormat({ fastStart: "in-memory" });

  // Older phones can't write full HD
  let { width, height }: { width: number; height: number } = SHAPES[look.shape];
  const find = () => getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "av1"], { width, height, bitrate: BITRATE });
  let codec = await find();
  if (!codec) { [width, height] = [(width * 2) / 3, (height * 2) / 3]; codec = await find(); }
  if (!codec) throw new Error("This browser can't write videos. A new version of Chrome, Edge, Firefox or Safari can.");
  const canvas = canvasOf(width, height);
  const pen = canvas.getContext("2d", { alpha: false })!;

  const target = new BufferTarget();
  const output = new Output({ format, target });
  const frames = new CanvasSource(canvas, { codec, bitrate: BITRATE, keyFrameInterval: 2 });
  const fps = rateFor(picture ? (await picture.computePacketStats(120)).averagePacketRate : 30);
  output.addVideoTrack(frames, { frameRate: fps });
  const count = Math.max(1, Math.round(plan.length * fps));
  const from = before(plan.outside, 0);
  const to = plan.outside.at(-1)![0];

  let samples: AudioSampleSource | null = null;
  if (sound) {
    const voice = await getFirstEncodableAudioCodec(["aac", "opus", "mp3"], SOUND);
    if (!voice) throw new Error("This browser can't write sound into a video.");
    const { bitrate, ...transform } = SOUND;
    samples = new AudioSampleSource({ codec: voice, bitrate, transform });
    output.addAudioTrack(samples);
  }
  const stopped = () => { if (signal.aborted) throw new DOMException("Stopped", "AbortError"); };
  let failed = false;

  const draw = async () => {
    const bars = !picture && loudness ? barsOf(loudness, plan) : null;
    const show = async (i: number, frame: Parameters<typeof drawClip>[2]["frame"]) => {
      drawClip(pen, look, { frame, time: (i + 0.5) / fps, plan, bars });
      await frames.add(i / fps, 1 / fps);
      onProgress((i + 1) / count);
      stopped();
    };
    if (!picture) for (let i = 0; i < count && !failed; i++) await show(i, null);
    else {
      const times = Array.from({ length: count }, (_, i) => before(plan.outside, (i + 0.5) / fps));
      let i = 0;
      for await (using sample of new VideoSampleSink(picture).samplesAtTimestamps(times)) {
        if (failed) return;
        await show(i++, sample && { width: sample.displayWidth, height: sample.displayHeight, draw: (p, ...where) => sample.draw(p, ...where) });
      }
    }
    frames.close();
  };
  const speak = async () => {
    if (!sound || !samples) return;
    const change = changeSound(plan.outside, withRoom(hidden));
    for await (using sample of new AudioSampleSink(sound).samples(from, to)) {
      if (failed) return;
      stopped();
      using changed = change(sample);
      if (changed) await samples.add(changed);
    }
    samples.close();
  };

  try {
    stopped();
    await output.start();
    const work = [draw(), speak()].map((w) => w.catch((error: unknown) => { failed = true; throw error; }));
    const ends = await Promise.allSettled(work);
    for (const end of ends) if (end.status === "rejected") throw end.reason;
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => undefined);
    throw error;
  }
  return new Blob([target.buffer!], { type: "video/mp4" });
}
