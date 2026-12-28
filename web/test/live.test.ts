import assert from "node:assert/strict";
import { test } from "node:test";
import { endOf, Live, type Captions } from "../src/local/live";
import { slower } from "../src/local/tap";

const RATE = 16000;
/** A tone for each second that somebody speaks, and nearly nothing in between. */
const sound = (...parts: [voice: boolean, seconds: number][]) => Int16Array.from(parts.flatMap(([voice, seconds]) => Array.from({ length: seconds * RATE }, (_, i) => (voice ? 6000 : 20) * Math.sin(i / 8))));

test("a pause ends a piece, and a long one is cut", () => {
  assert.deepEqual(endOf(sound([false, 3])), { voice: false, end: null });
  assert.deepEqual(endOf(sound([true, 2], [false, 0.3])), { voice: true, end: null });
  const { end } = endOf(sound([true, 2], [false, 1], [true, 2]));
  assert.ok(end! > 2 * RATE && end! < 2.7 * RATE, `${end}`);
  assert.ok(endOf(sound([true, 2], [false, 1], [true, 2], [false, 1], [true, 9])).end! > 5 * RATE);
  const cut = endOf(sound([true, 8], [false, 0.3], [true, 8])).end!;
  assert.ok(cut >= 8 * RATE && cut <= 8.3 * RATE, `${cut}`);
});

test("captions keep what is certain, in the right order and with the right times", async () => {
  const seen: Captions[] = [];
  const pieces: [number, boolean][] = [];
  const live = new Live(async (piece, last) => {
    pieces.push([piece.length, last]);
    return [{ text: " one", start: 0, end: 0.5 }, { text: last ? " two" : ` guess${pieces.length}`, start: 0.5, end: 1 }];
  }, (c) => seen.push(c));
  const all = sound([true, 2], [false, 1], [true, 2], [false, 1]);
  const running = live.run();
  for (let i = 0; i < all.length; i += 1600) { live.push(all.slice(i, i + 1600)); await new Promise((r) => setTimeout(r, 1)); }
  await new Promise((r) => setTimeout(r, 50));
  live.stop();
  await running;
  const { words } = seen.at(-1)!;
  assert.equal(words.map((w) => w.text).join(""), " one two one two");
  assert.ok(words[2]!.start > 2 && words[2]!.start < 3.1, `${words[2]!.start}`);
  assert.ok(seen.some((c) => c.likely.length === 1 && c.maybe.length === 1));
});

test("slower keeps what is heard, whatever the pieces", () => {
  for (const rate of [48000, 44100, 16000]) {
    const at = (hz: number) => Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
    const power = (x: Int16Array) => Math.sqrt(x.subarray(200, -200).reduce((n, v) => n + v * v, 0) / (x.length - 400)) / 32768;
    const whole = slower(rate)(at(1000));
    assert.ok(Math.abs(whole.length - RATE) < 40, `${whole.length}`);
    assert.ok(Math.abs(power(whole) - 0.354) < 0.01, `${rate} ${power(whole)}`);
    if (rate > RATE) assert.ok(power(slower(rate)(at(11000))) < 0.005);
    const smaller = slower(rate);
    const parts: number[] = [];
    for (let i = 0; i < rate; i += 1000) parts.push(...smaller(at(1000).slice(i, i + 1000)));
    assert.deepEqual(parts, [...whole]);
  }
});
