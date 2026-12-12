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

test("a dropped connection gets one retry; a site that refuses (HTTP 403) does not", async () => {
  const { fetchAll, isTransient } = await import("../scripts/lib/feeds.mjs");
  assert.equal(isTransient(new Error("fetch failed")), true);
  assert.equal(isTransient(new Error("HTTP 403")), false);
  const rss = `<?xml version="1.0"?><rss><channel><item><title>A story</title><link>https://example.org/a</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
  const calls = {};
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls[url] = (calls[url] || 0) + 1;
    if (url.includes("flaky") && calls[url] === 1) throw new TypeError("fetch failed");
    if (url.includes("refuses")) return new Response("no", { status: 403 });
    return new Response(rss, { status: 200 });
  };
  try {
    const { health } = await fetchAll(
      [{ name: "Flaky", url: "https://flaky.example/rss" }, { name: "Refuses", url: "https://refuses.example/rss" }],
      { retryDelayMs: 0 },
    );
    const by = Object.fromEntries(health.map((h) => [h.source, h]));
    assert.equal(by.Flaky.ok, true);
    assert.equal(by.Flaky.retried, true);
    assert.equal(calls["https://flaky.example/rss"], 2);
    assert.equal(by.Refuses.ok, false);
    assert.equal(calls["https://refuses.example/rss"], 1, "no retry for a refusal");
  } finally {
    globalThis.fetch = real;
  }
});
