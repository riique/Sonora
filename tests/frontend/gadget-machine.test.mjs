import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { GADGET_STATES, stateAfterTimeout } from "../../src/gadget/machine.ts";

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("processing waits for the pipeline while feedback goes away on its own", () => {
  assert.equal(stateAfterTimeout("processing", "auto"), null);
  assert.equal(GADGET_STATES.processing.timeoutMs, null);
  assert.equal(stateAfterTimeout("error", "auto"), "hidden");
  assert.equal(stateAfterTimeout("error", "always"), "idle");
});

test("bar widths agree between CSS, the state table and the native window", async () => {
  const [css, rust] = await Promise.all([read("src/index.css"), read("src-tauri/src/lib.rs")]);
  const native = rust.split("fn gadget_pill_width")[1].split("fn gadget_hit_rect")[0];
  const classes = { appearing: "activity", initializing: "activity", stopping: "activity" };
  for (const [state, { visibility, geometry }] of Object.entries(GADGET_STATES)) {
    if (visibility === "hidden") continue;
    const width = Number(css.match(new RegExp(`\\.sonora-bar--${classes[state] ?? state} \\{ width: (\\d+)px`))[1]);
    const variant = state.split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
    const nativeWidth = Number(native.match(new RegExp(`\\b${variant}\\b[^=]*=> (\\d+)\\.0`))[1]);
    assert.deepEqual(geometry, { width: width + 16, height: 52 }, state);
    assert.equal(nativeWidth, width, state);
  }
});
