import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Output, WavOutputFormat } from "mediabunny";
import { canOpen, openWithOwn } from "./codecs";

/** What all the models listen to: samples for each second, on one channel. */
export const RATE = 16000;

/** Take the sound out of a video or audio file, as one channel. Read in pieces, so that long files fit into memory. */
export async function readSound(file: Blob, onProgress: (done: number) => void): Promise<Int16Array> {
  await canOpen();
  try {
    return await convert(file, onProgress);
  } catch (error) {
    if (!openWithOwn()) throw error;
    return convert(file, onProgress);
  }
}

async function convert(file: Blob, onProgress: (done: number) => void): Promise<Int16Array> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const output = new Output({ format: new WavOutputFormat(), target: new BufferTarget() });
  const conversion = await Conversion.init({ input, output, video: { discard: true }, audio: { numberOfChannels: 1, sampleRate: RATE, codec: "pcm-s16" }, showWarnings: false });
  if (!conversion.isValid) throw new Error("There is no sound in this file that the browser can read.");
  conversion.onProgress = onProgress;
  await conversion.execute();
  const wav = output.target.buffer!;
  const view = new DataView(wav);
  for (let at = 12; at + 8 <= wav.byteLength; at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2)) {
    if (view.getUint32(at) === 0x64617461) return new Int16Array(wav, at + 8, Math.floor(Math.min(view.getUint32(at + 4, true), wav.byteLength - at - 8) / 2));
  }
  throw new Error("The sound could not be read.");
}

// The models hear up to 30 seconds at a time. The cut goes where it is quietest, so that no word is split
const FRAME = RATE / 10;

/** Cut the sound at quiet places. Parts in which nobody can be heard are left out. */
export function cutSound(sound: Int16Array, longest = 29): [number, number][] {
  const loudness = Float32Array.from({ length: Math.ceil(sound.length / FRAME) }, (_, i) => {
    let sum = 0;
    const part = sound.subarray(i * FRAME, (i + 1) * FRAME);
    for (const x of part) sum += x * x;
    return Math.sqrt(sum / part.length) / 32768;
  });
  const parts: [number, number][] = [];
  for (let from = 0; from < loudness.length;) {
    let to = Math.min(loudness.length, from + longest * 10);
    if (to < loudness.length) {
      let quietest = to;
      for (let i = from + Math.round(longest * 5); i < to; i++) if (loudness[i]! <= loudness[quietest]!) quietest = i;
      to = quietest + 1;
    }
    if (loudness.subarray(from, to).some((x) => x > 0.002)) parts.push([from * FRAME, Math.min(sound.length, to * FRAME)]);
    from = to;
  }
  return parts;
}
