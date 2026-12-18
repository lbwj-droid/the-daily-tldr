// Which Desk notes show for an issue (lib/desk.mjs), shared by the build and the live Sheet edits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deskRowsFor, deskNote, undatedDeskRows, DESK_MAX } from "../lib/desk.mjs";

const rows = [
  { issue_date: "2026-11-30", teaser: "Old note", url: "", status: "used 2026-11-30", _row: 2 },
  { issue_date: "2026-11-30", teaser: "Hidden note", url: "", status: "hide", _row: 3 },
  { issue_date: "2026-11-30", teaser: "", url: "https://example.org/clip", note: "Watch first", status: "", _row: 4 },
  { issue_date: "", teaser: "Undated, unused", url: "", status: "", _row: 5 },
  { issue_date: "", teaser: "Undated, hidden", url: "", status: "Hide", _row: 6 },
  { issue_date: "2026-11-27", teaser: "Another issue", status: "used 2026-11-27", _row: 7 },
  { issue_date: "2026-11-30", teaser: "", url: "", status: "", _row: 8 },
  { issue_date: "2026-11-30", teaser: "Fourth that fits", status: "", _row: 9 },
];

test("desk: every note dated for the issue in Sheet order, skipping hidden, empty, undated and other issues' rows, at most 3", () => {
  assert.equal(DESK_MAX, 3);
  assert.deepEqual(deskRowsFor(rows, "2026-11-30").map((r) => r._row), [2, 4, 9]);
  assert.deepEqual(deskRowsFor(rows, "2026-11-27").map((r) => r._row), [7], "an undated row never shows, on any issue");
  assert.deepEqual(deskRowsFor([], "2026-11-30"), []);
  assert.deepEqual(deskRowsFor(undefined, "2026-11-30"), []);
});

test("desk: a note keeps teaser, link and the line shown under it", () => {
  assert.deepEqual(deskNote(rows[2]), { teaser: "", url: "https://example.org/clip", note: "Watch first" });
  assert.deepEqual(deskNote(rows[0]), { teaser: "Old note", url: undefined, note: undefined });
});

test("desk: an undated note never shows, and is listed for the run report (18 Dec 2026)", () => {
  const captcha = [{ issue_date: "", teaser: "A website will never ask you to paste something to prove you're human!", status: "", _row: 12 }];
  assert.deepEqual(deskRowsFor(captcha, "2026-12-14"), []);
  assert.deepEqual(deskRowsFor(captcha, "2026-12-18"), []);
  assert.deepEqual(undatedDeskRows(rows).map((r) => r._row), [5], "hidden, used and empty rows are not listed");
});
