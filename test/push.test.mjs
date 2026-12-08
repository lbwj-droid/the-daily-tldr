// Issue reminders: which subscriptions are stored, when a reminder goes out, and to whom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { subscriptionRow, liveIssue, dueRows, notify, message, dubaiDate } from "../lib/push.mjs";

const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "BNc-xyz_123", auth: "a1b2-c3==" } };

test("a phone's subscription becomes a Push row; junk is refused", () => {
  const row = subscriptionRow({ r: "Raph", subscription: sub }, new Date("2026-12-08T10:00:00Z"));
  assert.equal(row.reader, "raph");
  assert.equal(row.status, "on");
  assert.equal(row.endpoint, sub.endpoint);
  assert.equal(subscriptionRow({ subscription: sub }).reader, "unknown");
  assert.equal(subscriptionRow({ subscription: { ...sub, endpoint: "http://insecure" } }), null);
  assert.equal(subscriptionRow({ subscription: { ...sub, keys: { p256dh: "=cmd()", auth: "x" } } }), null);
  assert.equal(subscriptionRow({}), null);
});

test("a reminder goes out only for today's issue in Dubai, after its 07:30 release", () => {
  const index = { editions: [{ date: "2026-12-11", issue: 14, publish_at: "2026-12-11T03:30:00.000Z" }, { date: "2026-12-07", issue: 13 }] };
  assert.equal(liveIssue(index, new Date("2026-12-11T03:29:00Z")), null, "07:29 Dubai: not yet");
  assert.equal(liveIssue(index, new Date("2026-12-11T03:31:00Z")).issue, 14);
  assert.equal(liveIssue(index, new Date("2026-12-10T21:00:00Z")), null, "01:00 Dubai on the 11th is before release");
  assert.equal(liveIssue(index, new Date("2026-12-12T04:00:00Z")), null, "the next day: no new issue, no reminder");
  assert.equal(dubaiDate(new Date("2026-12-10T21:00:00Z")), "2026-12-11");
});

test("each phone gets each issue once; off and gone rows are skipped", () => {
  const rows = [
    { _row: 2, reader: "raph", endpoint: "https://a", status: "on", last_sent: "" },
    { _row: 3, reader: "bethia", endpoint: "https://b", status: "on", last_sent: "2026-12-11" },
    { _row: 4, reader: "mariana", endpoint: "https://c", status: "off", last_sent: "" },
    { _row: 5, reader: "lester", endpoint: "https://d", status: "gone", last_sent: "" },
    { _row: 6, reader: "lester", endpoint: "https://e", status: "", last_sent: "2026-12-07" },
  ];
  assert.deepEqual(dueRows(rows, "2026-12-11").map((r) => r._row), [2, 6]);
  assert.deepEqual(dueRows(rows, "2026-12-11", "lester").map((r) => r._row), [6]);
});

test("sending logs the date; a phone that turned reminders off is marked gone; other errors are kept", async () => {
  const issue = { date: "2026-12-11", issue: 14 };
  const rows = [
    { _row: 2, reader: "raph", endpoint: "https://ok", p256dh: "k", auth: "a", status: "on" },
    { _row: 3, reader: "bethia", endpoint: "https://gone", p256dh: "k", auth: "a", status: "on" },
    { _row: 4, reader: "mariana", endpoint: "https://down", p256dh: "k", auth: "a", status: "on" },
  ];
  const sent = [];
  const updates = await notify(rows, issue, async (s, payload) => {
    if (s.endpoint === "https://gone") throw Object.assign(new Error("Gone"), { statusCode: 410 });
    if (s.endpoint === "https://down") throw Object.assign(new Error("timeout"), { statusCode: 503 });
    sent.push(JSON.parse(payload));
  });
  assert.deepEqual(sent, [{ title: "The Daily TL;DR", body: "Issue 14 is out. Tap to read.", url: "/?r=raph" }]);
  assert.deepEqual(updates[0], { row: 2, last_sent: "2026-12-11", status: "on", error: "" });
  assert.equal(updates[1].status, "gone");
  assert.equal(updates[2].status, "on");
  assert.equal(updates[2].last_sent, "", "a failed send is tried again on the next call");
  assert.match(updates[2].error, /503/);
  assert.equal(message(issue, "unknown").url, "/");
});
