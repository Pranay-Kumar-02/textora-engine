import assert from "node:assert/strict";
import { test } from "node:test";
import { drop, join, removeFillers, replace, setText, setTime, shift, split, type Draft } from "../src/local/edit";
import { search } from "../src/local/find";
import { fold, FORMATS, readSubtitles, type Written } from "../src/local/formats";
import { linesOf } from "../src/local/lines";
import type { Saved } from "../src/local/store";
import { chaptersOf, cutChapters, passagesOf, statementsOf } from "../src/local/meaning";
import { phrasesFor, phrasesIn, spell } from "../src/local/phrases";
import { wordsOf, type Step } from "../src/local/quick";
import { cutSound, RATE } from "../src/local/sound";
import { cleaned, sentencesOf, spreadOver, translated } from "../src/local/translate";
import { groupVoices, whoSays } from "../src/local/voices";
import { zip } from "../src/local/zip";

const say = (text: string, start = 0, step = 0.4) => text.split(" ").map((w, i) => ({ text: ` ${w}`, start: start + i * step, end: start + i * step + step * 0.9 }));
const draft = (...texts: string[]): Draft => ({ lines: texts.map((text, i) => ({ start: i * 2, end: i * 2 + 1.8, text })), says: texts.map((_, i) => i) });
const texts = (d: Draft) => d.lines.map((l) => l.text);
const write = (id: string, w: Written) => FORMATS.find((f) => f.id === id)!.write(w).text();

test("lines end with sentences, at pauses, and never get too long", () => {
  const lines = linesOf([...say("Hello there. This is one."), ...say("after a pause", 10)]);
  assert.deepEqual(lines.map((l) => l.text), ["Hello there.", "This is one.", "after a pause"]);
  const long = linesOf(say("when a very long sentence goes on, with a comma in the middle of it, it is cut after the comma and not somewhere in the middle of a phrase that belongs together"));
  assert.ok(long.every((l) => l.text.length <= 84), JSON.stringify(long.map((l) => l.text)));
  assert.match(long[0]!.text, /,$/);
  assert.equal(linesOf([]).length, 0);
});

test("subtitles survive being written and read again", async () => {
  const w: Written = { title: "A & B", language: "en", lines: [{ start: 0.5, end: 2.25, text: "One < two & three" }, { start: 3661.5, end: 3663, text: "An hour later" }] };
  for (const id of ["srt", "vtt"]) assert.deepEqual(readSubtitles(await write(id, w)).map(({ start, end, text }) => ({ start, end, text })), w.lines, id);
  assert.match(await write("srt", w), /^1\n00:00:00,500 --> 00:00:02,250\n/);
  assert.match(await write("vtt", w), /^WEBVTT\n\n00:00:00\.500/);
  assert.match(await write("lrc", w), /\[61:01\.50\]An hour later/);
  assert.equal(readSubtitles("no times here").length, 0);
  assert.equal(readSubtitles("1\r\n0:01,5 --> 0:02,0\r\n<i>Hi</i> {\\an8}you\r\n\r\n")[0]!.text, "Hi you");
});

test("names go into the files, and a spreadsheet runs no formula", async () => {
  const w: Written = { title: "T", language: "en", lines: [{ start: 0, end: 1, text: '=1+1 "x"' }], names: ["Ann"] };
  assert.match(await write("srt", w), /Ann: =1\+1/);
  assert.match(await write("vtt", w), /<v Ann>/);
  assert.ok((await write("csv", w)).includes('"Ann","\'=1+1 ""x"""'));
  assert.equal(JSON.parse(await write("json", w)).segments[0].speaker, "Ann");
});

test("a long subtitle is folded in two", () => {
  const rows = fold("a subtitle that is clearly longer than one line can be").split("\n");
  assert.equal(rows.length, 2);
  assert.ok(Math.abs(rows[0]!.length - rows[1]!.length) < 12);
  assert.equal(fold("这是一个没有空格的很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的句子").includes("undefined"), false);
});

test("editing keeps lines and speakers together", () => {
  const d = draft("one two", "three", "four");
  assert.deepEqual(texts(split(d, 0, 3)), ["one", "two", "three", "four"]);
  assert.deepEqual(split(d, 0, 3).says, [0, 0, 1, 2]);
  assert.equal(split(d, 0, 0), d);
  assert.deepEqual(texts(join(d, 1)), ["one two three", "four"]);
  assert.deepEqual(join(d, 1).says, [0, 2]);
  assert.equal(join(d, 1).lines[0]!.end, 3.8);
  assert.deepEqual(drop(d, 1).says, [0, 2]);
  assert.deepEqual(setTime(d, 0, "end", 9).lines[0]!.end, 9);
  assert.equal(setTime(d, 0, "end", 0), d);
  assert.deepEqual(setTime(setTime(d, 0, "end", 9), 0, "start", 8).says, [1, 2, 0]);
  assert.equal(setText({ ...d, lines: [{ ...d.lines[0]!, words: [] }] }, 0, "x").lines[0]!.words!.map((w) => w.text).join(), "x");
  assert.equal(shift(d, -1).lines[0]!.start, 0);
  assert.equal(shift(d, 1).lines[1]!.start, 3);
});

test("replace and remove fillers", () => {
  assert.deepEqual(texts(replace(draft("Rooters and rooters", "crooters"), "rooters", "routers", true).draft), ["routers and routers", "crooters"]);
  assert.equal(replace(draft("$1"), "$1", "$&", false).draft.lines[0]!.text, "$&");
  const { draft: clean, changed } = removeFillers(draft("Um, so this is, uh, a test.", "Uh.", "The umbrella is her own, hmm?", "Uh-huh"), "en");
  assert.deepEqual(texts(clean), ["So this is, a test.", "The umbrella is her own?", "Uh-huh"]);
  assert.equal(changed, 3);
  // Words in other languages that look like these sounds
  const german = draft("Er kommt um acht", "5 mm");
  assert.deepEqual(texts(removeFillers(german, "de").draft), texts(german));
  assert.deepEqual(texts(removeFillers(draft("Er, 5 mm in the ER"), "en").draft), ["Er, 5 mm in the ER"]);
});

test("search finds words close together, quotes and beginnings", () => {
  const saved = { job: { id: "a" }, duration: 9, ...draft("The router reads the address", "Naïve people", "机器学习很有意思"), people: [], language: "en" } as unknown as Saved;
  const count = (q: string) => search([saved], q, {}).moment_count;
  assert.equal(count("router address"), 1);
  assert.equal(count("rout"), 1);
  assert.equal(count("rou"), 0);
  assert.equal(count('"router address"'), 0);
  assert.equal(count('"reads the address"'), 1);
  assert.equal(count("naive"), 1);
  assert.equal(count("学习"), 1);
  assert.equal(count(""), 0);
  const [moment] = search([saved], "address", {}).videos[0]!.moments;
  assert.equal(moment!.snippet.filter((s) => s.match).map((s) => s.text).join(), "address");
  assert.ok(moment!.snippet.map((s) => s.text).join("").startsWith("The router reads the address Naïve"));
});

test("a ZIP has the right sizes", async () => {
  const bytes = new Uint8Array(await zip({ "ä.txt": "hello" }).arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(14, true), 0x3610a686);
  assert.equal(view.getUint32(18, true), 5);
});

test("a translated sentence is spread over its lines", () => {
  const lines = ["We believe that every team", "has to sit in the same office.", "Really?"].map((text, i) => ({ start: i, end: i + 1, text }));
  const sentences = sentencesOf(lines, [0, 0, 1]);
  assert.deepEqual(sentences.map((s) => s.text), ["We believe that every team has to sit in the same office.", "Really?"]);
  const { lines: result, from } = translated(lines, sentences, ["Creemos que cada equipo tiene que sentarse en la misma oficina.", "¿De verdad?"]);
  assert.deepEqual(result.map((l) => l.text), ["Creemos que cada equipo tiene", "que sentarse en la misma oficina.", "¿De verdad?"]);
  assert.deepEqual(from, [0, 1, 2]);
  assert.deepEqual(result.map((l) => l.start), [0, 1, 2]);
  // Fewer words than lines, and a script without spaces
  assert.deepEqual(translated(lines, sentences, ["Sí.", "No."]).lines.map((l) => [l.start, l.end, l.text]), [[0, 2, "Sí."], [2, 3, "No."]]);
  assert.equal(spreadOver("我们认为每个团队都必须坐在同一个办公室里。", [10, 10]).join(""), "我们认为每个团队都必须坐在同一个办公室里。");
  assert.equal(sentencesOf(lines, [0, 1, 1]).length, 3);
  assert.deepEqual([cleaned("Huomenna uudestaan.......", "Again tomorrow."), cleaned("Tal vez...", "Maybe..."), cleaned("Sí.", "Yes."), cleaned(" ", "Yes."), cleaned("- In Ordnung.", "Okay."), cleaned("-5 Grad.", "-5 degrees.")], ["Huomenna uudestaan.", "Tal vez...", "Sí.", "Yes.", "In Ordnung.", "-5 Grad."]);
});

test("passages, statements and chapters", () => {
  const lines = Array.from({ length: 40 }, (_, i) => ({ start: i * 6, end: i * 6 + 5, text: `This is sentence number ${i} of a talk about something.` }));
  const passages = passagesOf(lines);
  assert.equal(passages.map((p) => p.text).join(" "), lines.map((l) => l.text).join(" "));
  const statements = statementsOf(lines, 240);
  assert.equal(statements.length, 40);
  // Two topics, one after the other
  const vectors = statements.map((_, i) => Float32Array.from([i < 20 ? 1 : 0, i < 20 ? 0 : 1, (i % 3) * 0.05]));
  assert.deepEqual(chaptersOf(statements, vectors, 240).map((c) => c.start), [0, 120]);
  assert.deepEqual(cutChapters([0, 5], 10, vectors.slice(0, 2)), []);
});

test("voices that differ become different people", () => {
  const voice = (x: number, i: number) => { const v = Float32Array.from([x, 1 - x, 0.05 * (i % 2)]); const l = Math.hypot(...v); return v.map((a) => a / l); };
  const prints = Array.from({ length: 12 }, (_, i) => voice(i % 3 ? 1 : 0, i));
  const groups = groupVoices(prints);
  assert.equal(new Set(groups).size, 2);
  assert.ok(prints.every((_, i) => groups[i] === groups[i % 3 ? 1 : 0]));
  assert.deepEqual(groupVoices(prints.slice(0, 5)), [0, 0, 0, 0, 0]);
  const speaking = [new Uint8Array(400).fill(1, 0, 100), new Uint8Array(400).fill(1, 200, 400)];
  assert.deepEqual(whoSays([{ start: 2, end: 3 }, { start: 0, end: 1 }, { start: 1.2, end: 1.8 }], speaking), [0, 1, null]);
});

test("the fast model's tokens become words with times", async () => {
  // Tokens 0 to 2 and nothing, then how many moments to go on: 0 to 4
  const vocabulary = ["▁Hel", "lo", "▁you", "<blank>"];
  const say = (token: number, skip: number) => Float32Array.from({ length: 9 }, (_, i) => (i === token || i === 4 + skip ? 20 : 0));
  const plan: Record<string, [number, number]> = { "0 3": [0, 0], "0 0": [1, 2], "2 1": [3, 3], "5 1": [2, 4] };
  const kept: number[] = [];
  const step: Step = async (at, last) => {
    const [token, skip] = plan[`${at} ${last}`]!;
    return { scores: say(token, skip), keep: () => kept.push(token) };
  };
  const heard = await wordsOf(9, vocabulary, step, 10);
  assert.deepEqual(heard.words.map((w) => [w.text, +w.start.toFixed(2)]), [[" Hello", 10], [" you", 10.4]]);
  assert.deepEqual(kept, [0, 1, 2]);
  assert.equal(heard.tokens, 3);
  assert.ok(heard.sure > 0.99);
});

test("the fast model never gets stuck in one moment", async () => {
  let steps = 0;
  const step: Step = async () => { steps++; return { scores: Float32Array.of(9, 0, 9, 0, 0, 0, 0), keep: () => undefined }; };
  await wordsOf(3, ["▁a", "<blank>"], step);
  assert.equal(steps, 30);
});

test("words to expect win when they sound possible, and never from silence", async () => {
  const vocabulary = ["▁Text", "▁text", "ora", "ure", "<blank>"];
  const heard = async (phrases: string[], silent = false) => {
    const step: Step = async (at) => ({ scores: Float32Array.of(...(silent ? [0, 0, 0, 0, 9] : at ? [0, 0, 5, 6, 1] : [5, 5.5, 0, 0, 1]), 0, 9, 0, 0, 0), keep: () => undefined });
    return (await wordsOf(2, vocabulary, step, 0, phrasesFor(phrases, vocabulary))).words.map((w) => w.text).join("");
  };
  assert.equal(await heard([]), " texture");
  assert.equal(await heard(["Textora"]), " textora");
  assert.equal(await heard(["Textora"], true), "");
});

test("words to expect are written the way they were typed", () => {
  const said = (text: string, sure?: number) => text.split(" ").map((w, i) => ({ text: ` ${w}`, start: i, end: i + 1, ...(sure !== undefined && { sure }) }));
  const fixed = (text: string, typed: string, sure?: number) => spell(said(text, sure), phrasesIn(typed)).map((w) => w.text).join("").trim();
  assert.equal(fixed("I use open ai, and text ora's app.", "OpenAI, Textora", 0.99), "I use OpenAI, and Textora's app.");
  assert.equal(fixed("losses at Castul plant in Goodwana.", "Castool; Ngodwana", 0.5), "losses at Castool plant in Ngodwana.");
  assert.equal(fixed("initiatives in Gondwana that", "Ngodwana", 0.5), "initiatives in Gondwana that");
  assert.equal(fixed("absorption at cast tool and large mold", "Castool, Large Mould", 0.5), "absorption at Castool and Large Mould");
  // The model was sure, or doesn't say
  assert.equal(fixed("a better day", "Bettier", 0.99), "a better day");
  assert.equal(fixed("the letter came", "Lettner"), "the letter came");
  assert.equal(fixed("asked Filipe today", "Philippe"), "asked Philippe today");
  assert.equal(fixed("nothing to do", "", 0.2), "nothing to do");
  const times = spell(said("met anna lena today", 0.9), ["Annalena"]);
  assert.deepEqual(times.map((w) => [w.text, w.start, w.end]), [[" met", 0, 1], [" Annalena", 1, 3], [" today", 3, 4]]);
});

test("sound is cut where it is quiet, without losing any, and silence is left out", () => {
  const sound = new Int16Array(70 * RATE).fill(8000);
  sound.fill(0, 17 * RATE, 18 * RATE);
  const parts = cutSound(sound, 20);
  assert.ok(parts[0]![1] >= 17 * RATE && parts[0]![1] <= 18 * RATE, String(parts[0]));
  assert.ok(parts.every(([from, to]) => to - from <= 20.2 * RATE));
  assert.ok(parts.every(([from], i) => i === 0 || from === parts[i - 1]![1]));
  assert.equal(parts.at(-1)![1], sound.length);
  assert.equal(cutSound(new Int16Array(60 * RATE), 20).length, 0);
});
