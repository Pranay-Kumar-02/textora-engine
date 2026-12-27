import assert from "node:assert/strict";
import { test } from "node:test";
import { doStep, newShared, share } from "../src/local/tinyasr/steps.ts";
import { ourCode, SMALL, WHISPER } from "../src/local/known.ts";

test("every small model has a language the browser can name, and none is English", () => {
  const names = new Intl.DisplayNames("en", { type: "language" });
  for (const code of SMALL.keys()) assert.notEqual(names.of(code), code, code);
  assert.equal(SMALL.size, 74);
  assert.equal(SMALL.has("en"), false);
});

test("the names of the language finder become our codes", () => {
  assert.equal(ourCode("hi"), "hi");
  assert.equal(ourCode("zh-Hans"), "zh");
  assert.equal(ourCode("ku-Sorani"), "ckb");
  assert.equal(ourCode("other"), null);
});

test("languages without a small model are left to Whisper", () => {
  for (const code of ["ca", "cy", "sw"]) assert.ok(WHISPER.has(code) && !SMALL.has(code), code);
});

test("every part of a step is done once, and a late thread finds nothing to do", () => {
  const shared = newShared();
  for (const count of [5, 1, 8]) {
    const did: number[] = [];
    doStep(shared, (task, context, part) => { assert.deepEqual([task, context], [7, count]); did.push(part); }, count, 7, count);
    assert.deepEqual(did, Array.from({ length: count }, (_, i) => i));
    share(shared, () => assert.fail("no part is left"));
  }
});
