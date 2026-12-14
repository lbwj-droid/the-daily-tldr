// 14 Dec 2026: The Deep View's "AI's entry-level job losses have a domino effect" ran in issues 14 and 15.
// It was published 10 Dec 23:28 UTC, inside both builds' windows (the window overlaps the previous build by 6 hours),
// and nothing compared candidates with earlier issues. These tests cover the check that now does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkKey, publishedLinks } from "../scripts/lib/feeds.mjs";

test("tracking parameters, www, fragments and trailing slashes do not make a link new", () => {
  const base = linkKey("https://scroll.in/latest/1097718/delimitation-bill");
  assert.equal(linkKey("https://scroll.in/latest/1097718/delimitation-bill?utm_source=rss&utm_medium=public"), base);
  assert.equal(linkKey("https://www.scroll.in/latest/1097718/delimitation-bill/#top"), base);
  assert.equal(linkKey("https://www.bbc.co.uk/sport/x?at_medium=RSS&at_campaign=rss"), linkKey("https://bbc.co.uk/sport/x"));
  assert.notEqual(linkKey("https://www.youtube.com/watch?v=abc"), linkKey("https://www.youtube.com/watch?v=xyz"));
});

test("every link of an earlier issue is found, wherever it sits", () => {
  const issue = {
    date: "2026-12-11",
    lead: { url: "https://scroll.in/latest/1/lead?utm_source=rss" },
    sections: [{ key: "ai", items: [{ id: "150b90abb8", url: "https://www.thedeepview.com/articles/ai-s-entry-level-job-losses-have-a-domino-effect" }] }],
    desks: [{ url: "https://docs.google.com/document/d/abc/edit" }],
  };
  const seen = publishedLinks([issue, null]);
  assert.ok(seen.has(linkKey("https://www.thedeepview.com/articles/ai-s-entry-level-job-losses-have-a-domino-effect")));
  assert.ok(seen.has(linkKey("https://scroll.in/latest/1/lead")));
  assert.ok(seen.has(linkKey("https://docs.google.com/document/d/abc/edit")));
  assert.ok(!seen.has(linkKey("https://www.technologyreview.com/2026/12/11/1152260/ai-is-infiltrating-ivf/")));
});
