import assert from "node:assert/strict";
import { test } from "node:test";
import { isFiller, join, setText, setWord, shift, split, type Draft } from "../src/local/edit";
import { FORMATS } from "../src/local/formats";
import type { Line } from "../src/local/lines";
import { findPrivate, isCard, maybeNames } from "../src/local/private";
import { after, cutLines, cutTime, fit, HIDDEN, hideLines, isIn, loudnessOf, mark, partOf, pauses, TICK, unmark, wordsIn } from "../src/local/words";

const said = (text: string, start = 0) => text.split(" ").map((w, i) => ({ text: ` ${w}`, start: start + i, end: start + i + 0.8, sure: 0.9 }));
const line = (text: string, start = 0): Line => { const words = said(text, start); return { start, end: words.at(-1)!.end, text, words }; };
const times = (l: Line) => wordsIn(l).map((w) => `${w.text.trim()}@${w.start.toFixed(1)}`).join(" ");

test("words that stay keep their times when a line is corrected", () => {
  const l = line("we met Jon in Paris today");
  assert.equal(times(fit(l, "we met John in Paris today")), "we@0.0 met@1.0 John@2.0 in@3.0 Paris@4.0 today@5.0");
  assert.equal(times(fit(l, "we met in Paris today")), "we@0.0 met@1.0 in@3.0 Paris@4.0 today@5.0");
  assert.equal(times(fit(l, "we met Jon in Paris today again")), "we@0.0 met@1.0 Jon@2.0 in@3.0 Paris@4.0 today@5.0 again@5.8");
  assert.equal(times(fit(l, "we met Jon in Paris todays")).endsWith("Paris@4.0 todays@5.0"), true);
  assert.equal(times(fit(l, "then we met Jon in Paris today")).endsWith("met@1.0 Jon@2.0 in@3.0 Paris@4.0 today@5.0"), true);
  for (const text of ["", "x", "we met Jon in Paris today", "today today", " we met "]) { const next = fit(l, text); assert.equal(wordsIn(next).map((w) => w.text).join("").trim(), text.trim()); }
  assert.equal(fit(l, "we met John in Paris today").words![2]!.sure, undefined);
  assert.equal(fit(l, "we met John in Paris today").words![1]!.sure, 0.9);
});

test("lines without spaces are divided into characters", () => {
  const l: Line = { start: 0, end: 4, text: "我们今天" };
  assert.equal(wordsIn(l).length, 4);
  assert.equal(times(fit(l, "我们明天")), "我@0.0 们@1.0 明@2.0 天@3.0");
  assert.equal(wordsIn({ start: 0, end: 2, text: "నమస్కారం అందరికీ" }).length, 2);
});

test("splitting, joining and correcting keep every word", () => {
  const d: Draft = { lines: [line("one two three four"), line("five six", 10)], says: [0, 1], cuts: [[1, 2]] };
  const two = split(d, 0, 8);
  assert.deepEqual(two.lines.map(times), ["one@0.0 two@1.0", "three@2.0 four@3.0", "five@10.0 six@11.0"]);
  assert.equal(two.lines[1]!.start, 2);
  assert.deepEqual(two.cuts, [[1, 2]]);
  assert.deepEqual(split(d, 0, 9).lines.map((l) => l.text), ["one two t", "hree four", "five six"]);
  assert.equal(times(join(two, 1).lines[0]!), "one@0.0 two@1.0 three@2.0 four@3.0");
  assert.equal(join(two, 1).lines[0]!.text, "one two three four");
  assert.equal(setWord(d, 0, 1, "too").lines[0]!.text, "one too three four");
  assert.equal(setWord(d, 0, 1, "two").lines[0]!.words![1]!.sure, undefined);
  assert.equal(setWord(d, 0, 0, "").lines[0]!.text, "two three four");
  assert.equal(setWord({ lines: [line("one")], says: [null] }, 0, 0, "").lines.length, 0);
  assert.deepEqual(shift(d, 2).cuts, [[3, 4]]);
  assert.equal(times(setText(d, 0, "one three four").lines[0]!), "one@0.0 three@2.0 four@3.0");
});

test("marks join, and come off in parts", () => {
  const words = said("a b c d e");
  let cuts = mark(mark([], partOf(words, 1, 1)), partOf(words, 3, 3));
  assert.equal(cuts.length, 2);
  cuts = mark(cuts, partOf(words, 2, 2));
  assert.equal(cuts.length, 1);
  assert.deepEqual(words.map((w) => isIn(cuts, w)), [false, true, true, true, false]);
  cuts = unmark(cuts, partOf(words, 2, 2), words);
  assert.deepEqual(words.map((w) => isIn(cuts, w)), [false, true, false, true, false]);
  assert.deepEqual(unmark(mark([], partOf(words, 1, 1)), partOf(words, 1, 1), words), []);
});

test("cutting moves everything that comes later", () => {
  const cuts = mark(mark([], [1, 2]), [5, 6]);
  assert.deepEqual([0, 1, 1.5, 2, 4, 5.5, 8].map((t) => after(cuts, t)), [0, 1, 1, 1, 3, 4, 6]);
  assert.equal(cutTime(cuts, 8), 2);
  const { lines, from } = cutLines([line("Um so hello"), line("gone", 5), line("the end", 7)], [[0, 0.95], [5, 6]]);
  assert.deepEqual(lines.map((l) => l.text), ["So hello", "the end"]);
  assert.deepEqual(from, [0, 2]);
  assert.ok(Math.abs(lines[0]!.start) < 1e-9 && Math.abs(lines[1]!.start - 5.05) < 1e-9);
});

test("nothing hidden is left in any format", () => {
  const lines = [line("My number is 98480 22338. Call me"), line("Thanks", 9)];
  const words = lines.flatMap(wordsIn);
  const hidden = mark([], partOf(words, 3, 4));
  const safe = hideLines(lines, hidden);
  assert.equal(safe[0]!.text, `My number is ${HIDDEN}. Call me`);
  assert.equal(safe[1], lines[1]);
  for (const { id, write } of FORMATS.filter((f) => f.id !== "docx")) void write({ title: "x", language: "en", lines: safe }).text().then((t) => assert.ok(!/98480|22338/.test(t), id));
  // Correcting the line around it does not show it again
  assert.ok(!/98480|22338/.test(hideLines([fit(lines[0]!, "My phone number is 98480 22338. Call me")], hidden)[0]!.text));
});

test("private details are found, and years and prices are not", () => {
  const kinds = (text: string, names: string[] = []) => findPrivate(said(text), names).map((f) => `${f.kind}: ${f.text}`);
  assert.deepEqual(kinds("call me on 98480 22338 today"), ["Number: 98480 22338"]);
  assert.deepEqual(kinds("it is nine eight four oh double two three three eight okay"), ["Number: nine eight four oh double two three three eight"]);
  assert.deepEqual(kinds("card 4111 1111 1111 1111 please"), ["Card number: 4111 1111 1111 1111"]);
  assert.deepEqual(kinds("write to jon@example.com or john dot smith at gmail dot com"), ["Email: jon@example.com", "Email: john dot smith at gmail dot com"]);
  assert.deepEqual(kinds("mail jon at gmail.com now"), ["Email: jon at gmail.com"]);
  assert.deepEqual(kinds("mail jon at Gmail. com now"), ["Email: jon at Gmail. com"]);
  assert.deepEqual(kinds("we met at home. It was in May"), []);
  assert.deepEqual(kinds("नंबर नौ आठ सात छह पांच चार है"), ["Number: नौ आठ सात छह पांच चार"]);
  assert.deepEqual(kinds("in 2019 and 2020 we made $1,500,000 or 1,200,000 at 10:30 with one or two people"), []);
  assert.deepEqual(kinds("Ravi met Prya and Priya's friend Srinivas", ["Priya", "srinivaas"]), ["Name: Prya", "Name: Priya's", "Name: Srinivas"]);
  assert.deepEqual(kinds("Anna and Ann ran", ["Ann"]), ["Name: Ann"]);
  assert.equal(isCard("4111111111111112"), false);
  assert.deepEqual(maybeNames(said("Hello there Ravi. We saw Ravi on Monday with Priya's dog"), "en"), ["Ravi", "Priya"]);
});

test("only real silence between words counts as a pause", () => {
  const rate = 1000;
  const sound = Int16Array.from({ length: 6000 }, (_, i) => (i < 1000 || (i >= 3000 && i < 4000) || i >= 4500 ? (i % 2 ? 8000 : -8000) : (i % 2 ? 5 : -5)));
  const loudness = loudnessOf(sound, rate);
  assert.equal(loudness.length, 6 / TICK);
  const found = pauses(loudness, 0.8, []);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0]![0] - 1.15) < 0.02 && Math.abs(found[0]![1] - 2.85) < 0.02);
  assert.equal(pauses(loudness, 0.8, [{ text: "a", start: 1.8, end: 2.2 }]).length, 0);
  // The end of a word often comes a little late
  const late = pauses(loudness, 0.8, [{ text: "a", start: 0.9, end: 1.4 }]);
  assert.ok(late.length === 1 && late[0]![0] === 1.4);
});

test("um is a filler, and words that begin like it are not", () => {
  for (const word of [" Um,", " uh", " mhm."]) assert.equal(isFiller(word, "en"), true, word);
  for (const word of [" umbrella", " her", " I"]) assert.equal(isFiller(word, "en"), false, word);
  assert.equal(isFiller(" um", "de"), false);
});
