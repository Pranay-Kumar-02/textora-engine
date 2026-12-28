import { RATE } from "./known";

/** Hands on the sound of a recording while it is made, as the models want it. */

const TAP = `registerProcessor("tap", class extends AudioWorkletProcessor {
  constructor() { super(); this.all = new Float32Array(4096); this.at = 0; }
  process([input]) {
    if (!input.length) return true;
    for (let i = 0; i < input[0].length; i++) {
      let sum = 0;
      for (const channel of input) sum += channel[i];
      this.all[this.at++] = sum / input.length;
      if (this.at === 4096) { this.port.postMessage(this.all); this.at = 0; }
    }
    return true;
  }
});`;

/** Fewer samples for each second. What is too high for them is taken out first, or it would come back as noise. */
export function slower(rate: number, to = RATE): (sound: Float32Array) => Int16Array {
  const step = rate / to;
  const wide = Math.ceil(12 * Math.max(1, step));
  const PLACES = 64;
  const cut = 0.94 / Math.max(1, step);
  const table = Array.from({ length: PLACES + 1 }, (_, place) => {
    const weights = Float32Array.from({ length: 2 * wide }, (_, i) => {
      const x = i - wide + 1 - place / PLACES;
      return (x === 0 ? cut : Math.sin(Math.PI * cut * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * Math.max(-1, Math.min(1, x / wide))));
    });
    const sum = weights.reduce((a, b) => a + b, 0);
    return weights.map((w) => w / sum);
  });
  let kept = new Float32Array(wide);
  /** Where the next sample is, counted from the start of what is kept. */
  let next = wide;
  return (sound) => {
    const all = new Float32Array(kept.length + sound.length);
    all.set(kept);
    all.set(sound, kept.length);
    const out: number[] = [];
    for (; next + wide < all.length; next += step) {
      const whole = Math.floor(next);
      const weights = table[Math.round((next - whole) * PLACES)]!;
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += weights[i]! * all[whole - wide + 1 + i]!;
      out.push(Math.max(-32768, Math.min(32767, Math.round(sum * 32768))));
    }
    const gone = Math.max(0, Math.floor(next) - wide);
    kept = all.slice(gone);
    next -= gone;
    return Int16Array.from(out);
  };
}

export async function tap(context: AudioContext, on: (sound: Int16Array) => void): Promise<AudioNode> {
  const url = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
  try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  const node = new AudioWorkletNode(context, "tap", { numberOfInputs: 1, numberOfOutputs: 1 });
  const smaller = slower(context.sampleRate);
  node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => on(smaller(data));
  return node;
}
