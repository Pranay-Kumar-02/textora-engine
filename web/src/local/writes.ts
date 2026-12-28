import { canEncodeAudio } from "mediabunny";
import { canOpen, isWebKit, once } from "./codecs";

/** Has to be done before a video or sound is written. Every player opens AAC, but not every browser can write it. */
export const canWrite: () => Promise<void> = once(async () => {
  await canOpen();
  // Safari's own writer can crash the whole page after a video is saved
  if (!isWebKit && await canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000 })) return;
  (await import("@mediabunny/aac-encoder")).registerAacEncoder();
});
