// Text sent to Claude must be well-formed UTF-16: a lone emoji half failed the 4 Dec 2026 build (400 invalid JSON).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clean } from "../scripts/lib/feeds.mjs";

const lone = (s) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

test("trimming never cuts an emoji in half", () => {
  for (let max = 2; max < 12; max++) {
    const out = clean("ab 😀😀😀 cd 🇮🇳 ef", max);
    assert.ok(!lone(out), `max ${max}: ${JSON.stringify(out)}`);
  }
});

test("lone surrogates from feeds or entities are replaced", () => {
  assert.ok(!lone(clean("x &#xD83D; y")));
  assert.ok(!lone(clean("x \uD83D y")));
  assert.equal(clean("ok 😀"), "ok 😀");
});
