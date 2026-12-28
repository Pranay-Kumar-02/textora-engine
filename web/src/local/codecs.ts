import { AudioSample, CustomAudioDecoder, registerDecoder, type AudioCodec, type EncodedPacket } from "mediabunny";

/**
 * Sound for browsers that can't open it themselves. Safari has no AudioDecoder before version 26, and others don't know every kind of file.
 * What a browser can do itself stays with the browser, and a decoder is loaded only when a file needs it.
 */

interface Pcm { channelData: Float32Array[]; samplesDecoded: number; sampleRate: number }
interface Decoder { ready: Promise<unknown>; free: () => void; decode: (packet: Uint8Array) => Pcm | Promise<Pcm> }

const bytesOf = (data: AllowSharedBufferSource) => (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength) : new Uint8Array(data as ArrayBuffer));

/** Vorbis has three heads. Before them is their number less one, and the length of all but the last. */
function headsOf(all: Uint8Array): Uint8Array[] {
  let at = 1;
  const lengths = [0, 0].map(() => { let length = 0; for (;;) { const byte = all[at++]!; length += byte; if (byte < 255) return length; } });
  return [...lengths, all.length].map((length) => all.subarray(at, at = Math.min(all.length, at + length)));
}

const DECODERS: Partial<Record<AudioCodec, (config: AudioDecoderConfig) => Promise<Decoder>>> = {
  async aac({ description }) {
    const { AACDecoder } = await import("@wasm-audio-decoders/aac");
    const it = new AACDecoder(description && { audioSpecificConfig: bytesOf(description) });
    return { ready: it.ready, free: () => it.free(), decode: (packet) => (description ? it.decodeFrames([packet]) : it.decode(packet)) };
  },
  async mp3() {
    const { MPEGDecoder } = await import("mpg123-decoder");
    const it = new MPEGDecoder({ enableGapless: false });
    return { ready: it.ready, free: () => it.free(), decode: (packet) => it.decodeFrame(packet) };
  },
  async opus({ description, numberOfChannels }) {
    const { OpusDecoder } = await import("opus-decoder");
    const head = description && bytesOf(description);
    // More than two channels come as several streams, and the head of the file says which is which
    const many = head && head[18] ? { channels: head[9]!, streamCount: head[19]!, coupledStreamCount: head[20]!, channelMappingTable: [...head.subarray(21, 21 + head[9]!)] } : { channels: numberOfChannels };
    const it = new OpusDecoder({ ...many, preSkip: 0 });
    return { ready: it.ready, free: () => it.free(), decode: (packet) => it.decodeFrame(packet) };
  },
  async vorbis({ description }) {
    const { OggVorbisDecoder } = await import("@wasm-audio-decoders/ogg-vorbis");
    // It only takes whole Ogg files, but the part of it that reads single packets fits every kind of file
    const it = new OggVorbisDecoder() as unknown as { ready: Promise<unknown>; free: () => void; _decoder: { sendSetupHeader: (head: Uint8Array) => void; initDsp: () => void; decodePackets: (packets: Uint8Array[]) => Pcm } };
    await it.ready;
    const [first, , setup] = headsOf(bytesOf(description!));
    it._decoder.sendSetupHeader(first!);
    it._decoder.sendSetupHeader(setup!);
    it._decoder.initDsp();
    return { ready: it.ready, free: () => it.free(), decode: (packet) => it._decoder.decodePackets([packet]) };
  },
  async flac() {
    const { FLACDecoder } = await import("@wasm-audio-decoders/flac");
    const it = new FLACDecoder();
    return { ready: it.ready, free: () => it.free(), decode: (packet) => it.decodeFrames([packet]) };
  },
};

/** The kinds of sound this browser can't open, by their name in WebCodecs. */
const missing = new Set<string>();
let all = !("AudioDecoder" in globalThis);

class OwnDecoder extends CustomAudioDecoder {
  static override supports(codec: AudioCodec, config: AudioDecoderConfig): boolean {
    return codec in DECODERS && (all || missing.has(codec === "aac" ? config.codec : codec));
  }
  #decoder!: Decoder;
  #first = true;
  async init(): Promise<void> {
    this.#decoder = await DECODERS[this.codec]!(this.config);
    await this.#decoder.ready;
  }
  async decode(packet: EncodedPacket): Promise<void> {
    const { channelData, samplesDecoded, sampleRate } = await this.#decoder.decode(packet.data);
    const frames = samplesDecoded || (this.#first ? Math.round(packet.duration * this.config.sampleRate) : 0);
    // The first part only gets some decoders going. It stays as silence, so that everything after it is on time
    const channels = channelData.length || this.config.numberOfChannels;
    this.#first = false;
    if (!frames) return;
    const data = new Float32Array(frames * channels);
    if (samplesDecoded) channelData.forEach((channel, i) => data.set(channel.subarray(0, frames), i * frames));
    this.onSample(new AudioSample({ data, format: "f32-planar", numberOfChannels: channels, sampleRate: sampleRate || this.config.sampleRate, timestamp: packet.timestamp }));
  }
  flush(): void { /* Each packet is finished when decode is */ }
  close(): void { this.#decoder?.free(); }
}

export const isWebKit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);

/** Has to be done before a file is opened. */
export const canOpen: () => Promise<void> = once(async () => {
  const knows = async (codec: string) => {
    if (!("AudioDecoder" in globalThis)) return false;
    return AudioDecoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2 }).then(({ supported }) => !!supported, () => false);
  };
  for (const name of ["mp4a.40.2", "mp4a.40.5", "mp4a.40.29", "mp4a.67", "mp3", "opus"]) if (!(await knows(name))) missing.add(name);
  // It can only be asked about with a file at hand. Safari says that it knows FLAC, and then can't open it
  if (isWebKit) missing.add("flac");
  registerDecoder(OwnDecoder);
});

/** Some browsers say that they can open a sound, and then can't. Returns whether there is something else to try. */
export function openWithOwn(): boolean {
  if (all) return false;
  return (all = true);
}

export function once(work: () => Promise<void>): () => Promise<void> {
  let done: Promise<void> | null = null;
  // Without internet a part can be missing. The next file tries again
  return () => (done ??= work().catch((error: unknown) => { done = null; throw error; }));
}
