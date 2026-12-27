import assert from "node:assert/strict";
import test from "node:test";
import { wavePeaks } from "../../src/lib/peaks.ts";

test("wave keeps the loudest sample of each slice, relative to the loudest one", () => {
  assert.deepEqual(wavePeaks(new Float32Array([0, 0.25, -0.5, 0.125]), 2), [0.5, 1]);
});

test("silence and very short recordings still draw every bar", () => {
  assert.deepEqual(wavePeaks(new Float32Array(8), 4), [0, 0, 0, 0]);
  assert.equal(wavePeaks(new Float32Array([0.5]), 6).length, 6);
});
