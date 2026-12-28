import assert from "node:assert/strict";
import { test } from "node:test";
import { barsOf, before, captionsOf, crop, plan, sentenceEnd, upTo } from "../src/local/clip";
import { rateFor } from "../src/local/makeClip";
import type { Line } from "../src/local/lines";
import { after, HIDDEN } from "../src/local/words";

const said = (text: string, start = 0) => text.split(" ").map((w, i) => ({ text: ` ${w}`, start: start + i, end: start + i + 0.8 }));
const line = (text: string, start = 0): Line => { const words = said(text, start); return { start, end: words.at(-1)!.end, text, words }; };
const shown = (lines: Line[]) => captionsOf(lines).map((c) => c.words.map((w) => w.text).join("").trim());

test("captions are short, end with sentences and never overlap", () => {
  const lines = [line("One two. Three four five six seven eight nine ten eleven twelve"), line("Again, this is another line", 20)];
  assert.equal(shown(lines).join(" "), lines.map((l) => l.text).join(" "));
  assert.equal(shown(lines)[0], "One two.");
  assert.ok(shown(lines).every((t) => t.length <= 28));
  const captions = captionsOf(lines);
  captions.forEach((c, i) => { assert.ok(c.end > c.start); if (i) assert.ok(c.start >= captions[i - 1]!.end); });
  assert.deepEqual(captionsOf([]), []);
  assert.ok(shown([{ start: 0, end: 9, text: "我们今天去公园散步然后回家吃饭看电视睡觉" }]).every((t) => t.length <= 14));
});

test("a clip has its own times, without what is cut out or hidden", () => {
  const lines = [line("a b c d e f g h i j")];
  const p = plan(lines, [2, 8], [[4, 5]], [[6, 7]]);
  assert.equal(p.length, 5);
  assert.equal(p.captions.flatMap((c) => c.words).map((w) => w.text.trim()).join(" "), `c d f ${HIDDEN} h`);
  assert.equal(p.captions[0]!.start, 0);
  for (const t of [0, 1, 1.99, 2.5, 4.9]) assert.ok(Math.abs(after(p.outside, before(p.outside, t)) - t) < 1e-9);
  assert.equal(before(p.outside, 0), 2);
  assert.equal(before(p.outside, 2.5), 5.5);
  // A cut over the edge moves the edge
  assert.equal(before(plan(lines, [2, 8], [[1, 3]], []).outside, 0), 3);
  assert.equal(plan(lines, [2, 8], [[7, 9]], []).length, 5);
  assert.equal(plan(lines, [0, 3], [], []).length, 3);
});

test("a length is rounded to the end of a sentence", () => {
  const words = said("a b c d e f g h. i j k l m n o p q r s t. u v w x y z");
  assert.equal(upTo(words, 0, 9), 7);
  assert.equal(upTo(words, 0, 18), 19);
  assert.equal(upTo(words, 20, 60), 25);
  assert.equal(upTo(words, 8, 5), 12);
  assert.equal(upTo(words, 0, 9, [[2, 6]]), 12);
  assert.equal(sentenceEnd(words, 0, 7, 1), 19);
  assert.equal(sentenceEnd(words, 0, 19, -1), 7);
  assert.equal(sentenceEnd(words, 0, 7, -1), 7);
  assert.equal(sentenceEnd(words, 0, 19, 1), 25);
});

test("the picture keeps its proportions, and the bars follow the sound", () => {
  assert.deepEqual(crop(1920, 1080, 1080, 1920, 0.5), [656.25, 0, 607.5, 1080]);
  assert.equal(crop(1920, 1080, 1080, 1920, 1)[0] + 607.5, 1920);
  assert.deepEqual(crop(1080, 1920, 1080, 1920, 0.2), [0, 0, 1080, 1920]);
  const loud = Float32Array.from({ length: 1000 }, (_, i) => (i < 500 ? 0.25 : 1));
  assert.deepEqual(barsOf(loud, plan([line("a b c d e f g h i j")], [0, 10], [], []), 4).map((b) => Math.round(b * 10) / 10), [0.5, 1, 1, 1]);
  assert.deepEqual([25, 60, 50, 5, 23.976, 120].map(rateFor), [25, 30, 25, 30, 23.976, 30]);
});
