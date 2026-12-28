/** Records the microphone, the sound of a browser tab, or both sides of a call. Nothing leaves the browser. */

import { tap } from "./tap";

export type Source = "voice" | "tab" | "call";

export interface Recording {
  /** How loud it is now, 0 to 1. */
  level: () => number;
  stop: () => Promise<File>;
  cancel: () => void;
}

export const canRecord = !!navigator.mediaDevices && "MediaRecorder" in window;
/** Only browsers that can share the sound of a tab know this setting. The others share just its picture. */
export const canRecordTab = canRecord && "getDisplayMedia" in navigator.mediaDevices && "suppressLocalAudioPlayback" in navigator.mediaDevices.getSupportedConstraints();

export async function record(source: Source, onEnded: () => void, onSound?: (sound: Int16Array) => void): Promise<Recording> {
  const streams: MediaStream[] = [];
  const release = () => streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  const context = new AudioContext();
  try {
    if (source !== "voice") {
      // Browsers only share sound together with a picture. The picture is not kept
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      streams.push(screen);
      if (!screen.getAudioTracks().length) throw new Error("No sound was shared. Choose a browser tab and switch on \"Also share tab audio\". This works in Chrome and Edge.");
    }
    if (source !== "tab") streams.push(await navigator.mediaDevices.getUserMedia({ audio: true }));
    const out = context.createMediaStreamDestination();
    const meter = context.createAnalyser();
    meter.fftSize = 1024;
    const sounds: AudioNode[] = [];
    for (const stream of streams) {
      const node = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      node.connect(out);
      node.connect(meter);
      sounds.push(node);
    }
    if (onSound) {
      // Without it there are no captions, but the recording is made
      const node = await tap(context, onSound).catch((error) => void console.warn(error));
      if (node) {
        for (const it of sounds) it.connect(node);
        // Only what leads somewhere runs. It adds silence
        node.connect(out);
      }
    }
    await context.resume();
    const recorder = new MediaRecorder(out.stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
    recorder.start(1000);
    // The browser's own "Stop sharing" button
    streams[0]!.getTracks().forEach((t) => t.addEventListener("ended", onEnded, { once: true }));
    const samples = new Float32Array(meter.fftSize);
    const end = async () => {
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
      release();
      await context.close();
    };
    return {
      level: () => {
        meter.getFloatTimeDomainData(samples);
        return Math.min(1, Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length) * 5);
      },
      stop: async () => {
        await end();
        const name = `${{ voice: "Recording", tab: "Tab recording", call: "Call" }[source]} ${new Date().toLocaleString("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}`;
        return finish(new Blob(parts, { type: recorder.mimeType }), name);
      },
      cancel: () => void end(),
    };
  } catch (error) {
    release();
    await context.close();
    const { name } = error as Error;
    if (name === "NotAllowedError") throw new Error("The browser didn't get permission to record. You can allow it next to the address of this page.");
    if (name === "NotFoundError") throw new Error("There is no microphone on this device.");
    throw error;
  }
}

/** Browsers write recordings without their length, so that a player can't jump in them. Copying the sound into a new file adds it. */
async function finish(sound: Blob, name: string): Promise<File> {
  const mp4 = sound.type.includes("mp4");
  try {
    const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, WebMOutputFormat } = await import("mediabunny");
    const target = new BufferTarget();
    const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
    const conversion = await Conversion.init({ input: new Input({ source: new BlobSource(sound), formats: ALL_FORMATS }), output, showWarnings: false });
    await conversion.execute();
    sound = new Blob([target.buffer!], { type: sound.type });
  } catch (error) {
    console.warn("The recording is kept as the browser wrote it", error);
  }
  return new File([sound], `${name}.${mp4 ? "m4a" : "webm"}`, { type: sound.type });
}
