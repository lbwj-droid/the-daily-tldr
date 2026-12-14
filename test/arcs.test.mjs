// Story arcs pilot: the Arcs tab, recap timing, the per-arc report, the questions endpoint, and dry-run issues.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArcs, matchArc, recapDue, arcReport, NEW_ARC } from "../scripts/lib/arcs.mjs";
import { questionRow } from "../api/question.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const allItems = (e) => [e.lead, ...e.sections.flatMap((s) => s.items)].filter(Boolean);
const rows = (list) => list.map((r, n) => ({ ...r, _row: n + 2 }));

// These tests count arc issues from the first issue built with arcs, as before the 13 Nov restart (startIssue).
const PATCH = { arcs: { maxActive: 8, maxOffArc: 2, recapEvery: 4 } };

function dryRun({ date = "2026-10-30", inbox = {}, out = mkdtempSync(path.join(tmpdir(), "tldr-arcs-")), patch = PATCH } = {}) {
  execFileSync("node", [path.join(root, "test", "make-fixtures.mjs")]);
  writeFileSync(path.join(out, "inbox.json"), JSON.stringify({ inbox: [], desk: [], ...inbox }));
  execFileSync("node", [path.join(root, "scripts", "build-edition.mjs"), "--dry-run", "--out", out, "--inbox", path.join(out, "inbox.json")], { env: { ...process.env, EDITION_DATE: date, SETTINGS_PATCH: JSON.stringify(patch) } });
  return {
    out,
    edition: JSON.parse(readFileSync(path.join(out, "editions", `${date}.json`), "utf8")),
    index: JSON.parse(readFileSync(path.join(out, "index.json"), "utf8")),
    report: JSON.parse(readFileSync(path.join(out, "last-run.json"), "utf8")),
  };
}

const ARCS = [
  { arc: "Data bill", side: "india", status: "", so_far: "Parliament is debating a bill on personal data." },
  { arc: "Ceasefire talks", side: "World", status: "active", so_far: "Negotiators keep meeting in Geneva." },
  { arc: "Old story", side: "india", status: "closed" },
];

test("Arcs tab: blank status is active; watch and closed are known but not sent to Claude; bad rows are named", () => {
  const { active, known, warnings } = parseArcs(
    rows([
      { arc: "Exams", status: "" },
      { arc: "Tariffs", status: "Watch", side: "w" },
      { arc: "Old", status: "closed" },
      { arc: "exams", status: "active" },
      { arc: "new", status: "active" },
      { arc: "Typo", status: "paused" },
      { arc: "" },
      { arc: "Third", status: "active" },
    ]),
    2,
  );
  assert.deepEqual(active.map((a) => a.name), ["Exams", "Third"]);
  assert.deepEqual(known.map((a) => a.name), ["Exams", "Tariffs", "Old", "Third"]);
  assert.equal(known[1].side, "world");
  assert.equal(warnings.length, 3, warnings.join("; "));
  const tooMany = parseArcs(rows([{ arc: "A" }, { arc: "B" }, { arc: "C" }]), 2);
  assert.equal(tooMany.active.length, 2);
  assert.match(tooMany.warnings[0], /more than 2 active arcs/);
});

test("arc names match without regard to case; none and unknown names give no arc", () => {
  const { known } = parseArcs(rows([{ arc: "Exams" }]));
  assert.equal(matchArc(" exams ", known), "Exams");
  assert.equal(matchArc("New story to watch", known), NEW_ARC);
  assert.equal(matchArc("none", known), "");
  assert.equal(matchArc("Something else", known), "");
});

test("the recap runs on every 4th issue counted from the first issue with arcs", () => {
  assert.deepEqual([4, 5, 6, 7, 8, 9, 12].map((n) => recapDue(n, 5, 4)), [false, false, false, false, true, false, true]);
  assert.equal(recapDue(8, null, 4), false, "no arcs yet, no recap");
});

test("the arc report counts links, clicks on arc links and other links, and questions, within the period", () => {
  const editions = [
    { date: "2026-11-09", lead: { url: "https://a.org/1", headline: "A1", arc: "Exams" }, sections: [{ items: [{ url: "https://a.org/2", headline: "B", arc: NEW_ARC }, { url: "https://a.org/3", headline: "C" }] }] },
    { date: "2026-11-13", lead: null, sections: [{ items: [{ url: "https://a.org/4", headline: "A2", arc: "Exams" }] }] },
  ];
  const clicks = [
    { date: "2026-11-09", url: "https://a.org/1" },
    { date: "2026-11-09", url: "https://a.org/3" },
    { date: "2026-11-13", url: "https://a.org/4" },
    { date: "2026-11-02", url: "https://a.org/1" },
  ];
  const r = arcReport([{ name: "Exams", status: "active" }, { name: "Tariffs", status: "watch" }], editions, clicks, [{ date: "2026-11-13" }, { date: "2026-11-02" }]);
  assert.deepEqual(r.arcs, [
    { arc: "Exams", status: "active", links: 2, clicks: 2, last_link: "2026-11-13" },
    { arc: "Tariffs", status: "watch", links: 0, clicks: 0, last_link: "" },
  ]);
  assert.deepEqual(r.links, { total: 4, withArc: 2 });
  assert.deepEqual(r.clicks, { total: 3, onArcLinks: 2, onPrimers: 0, onOtherLinks: 1 });
  assert.equal(r.questions, 1);
});

test("questions: a usable question becomes a Questions row; empty or link-less ones are refused", () => {
  const row = questionRow({ r: "Raph!", date: "2026-11-09", section: "india", headline: "H", url: "https://a.org/x", question: "  Why   now? " }, new Date("2026-11-09T04:00:00Z"));
  assert.deepEqual(row, { timestamp: "2026-11-09T04:00:00.000Z", reader: "raph", date: "2026-11-09", section: "india", headline: "H", url: "https://a.org/x", question: "Why now?", status: "" });
  assert.equal(questionRow({ url: "https://a.org/x", question: " " }), null);
  assert.equal(questionRow({ url: "javascript:alert(1)", question: "Why?" }), null);
  assert.equal(questionRow({ url: "https://a.org/x", question: "=HYPERLINK(1)" }).question, "'=HYPERLINK(1)");
  assert.equal(questionRow({ url: "https://a.org/x", question: "x".repeat(900) }).question.length, 500);
});

test("with no arcs in the Sheet the issue carries no arc labels and no recap", () => {
  const { edition, index } = dryRun();
  assert.ok(!allItems(edition).some((i) => i.arc));
  assert.equal(edition.arcs, undefined);
  assert.equal(edition.recap, undefined);
  assert.equal(index.arcsSince, undefined);
});

test("with arcs, links carry their arc; the editor's typed arc wins; the first arc issue is remembered", () => {
  const inbox = {
    arcs: ARCS,
    inbox: [
      { url: "https://news.example.com/mine", my_headline: "My data link", arc: "DATA bill" },
      { url: "https://news.example.com/typo", my_headline: "Typo arc", arc: "Data bil" },
    ],
  };
  const { edition, index, report } = dryRun({ inbox });
  const items = allItems(edition);
  assert.ok(items.some((i) => i.arc === "Data bill" && !i.manual), "Claude's stand-in tags a data bill story");
  assert.ok(items.some((i) => !i.arc), "stories outside every arc carry none");
  assert.equal(items.find((i) => i.headline === "My data link").arc, "Data bill");
  assert.equal(items.find((i) => i.headline === "Typo arc").arc, undefined);
  assert.ok(report.warnings.some((w) => /arc "Data bil" is not in the Arcs tab/.test(w)));
  assert.deepEqual(edition.arcs.map((a) => a.name), ["Data bill", "Ceasefire talks"], "closed arcs are not listed");
  assert.equal(edition.arcs[0].so_far, "Parliament is debating a bill on personal data.");
  assert.equal(index.arcsSince, 1);
  assert.equal(edition.recap, undefined, "the first arc issue has no recap");
  assert.equal(report.arcReport.arcs[0].links, items.filter((i) => i.arc === "Data bill").length);
});

test("the 4th issue with arcs carries a recap of the arc links of the last 4 issues, with a recall question", () => {
  const out = mkdtempSync(path.join(tmpdir(), "tldr-recap-"));
  mkdirSync(path.join(out, "editions"));
  const old = ["2026-10-19", "2026-10-23", "2026-10-26"];
  old.forEach((d, n) => {
    const item = { id: `x${n}`, url: `https://example.org/old${n}`, headline: `Old ceasefire step ${n + 1}`, original_headline: `Ceasefire step ${n + 1}`, source: "BBC World", arc: "Ceasefire talks" };
    writeFileSync(path.join(out, "editions", `${d}.json`), JSON.stringify({ date: d, issue: n + 1, lead: null, sections: [{ key: "world", items: [item] }] }));
  });
  writeFileSync(path.join(out, "index.json"), JSON.stringify({ lastIssue: 3, arcsSince: 1, editions: old.map((d, n) => ({ date: d, issue: n + 1 })) }));
  const { edition, report } = dryRun({ out, inbox: { arcs: ARCS, clicks: [{ date: "2026-10-23", url: "https://example.org/old1" }] } });
  assert.equal(edition.issue, 4);
  assert.deepEqual(edition.recap.issues, [...old, "2026-10-30"]);
  const ceasefire = edition.recap.arcs.find((r) => r.arc === "Ceasefire talks");
  assert.match(ceasefire.changed, /Ceasefire step 1; Ceasefire step 2; Ceasefire step 3/);
  assert.ok(ceasefire.question && ceasefire.answer);
  assert.equal(report.arcReport.arcs.find((a) => a.arc === "Ceasefire talks").clicks, 1);
  // The proposed so_far update goes to the report (and the Sheet), never into the issue readers see.
  assert.match(report.arcReport.soFarDrafts["Ceasefire talks"], /Ceasefire step 3/);
  assert.ok(!JSON.stringify(edition).includes("so_far_draft"));
});

test("the starting arcs fit the Arcs tab rules: 7 active, names of 40 characters or fewer, no duplicates", () => {
  const seed = JSON.parse(readFileSync(path.join(root, "config", "arcs-seed.json"), "utf8"));
  const { active, warnings } = parseArcs(rows(seed.arcs));
  assert.equal(warnings.length, 0, warnings.join("; "));
  assert.equal(active.length, 7);
  for (const a of seed.arcs) assert.ok(!/—/.test(a.so_far), `${a.arc}: no em dash`);
});

test("primers: a new primer is a Start here link in its arc's section once, then sits behind the arc label", () => {
  const out = mkdtempSync(path.join(tmpdir(), "tldr-primer-"));
  const arcs = [
    { arc: "Data bill", side: "india", status: "active", so_far: "Parliament is debating a data law.", primer: "https://example.org/explainer", primer_headline: "The data bill in 10 minutes" },
    { arc: "AI and society", side: "", status: "active", primer: "not a link" },
  ];
  const first = dryRun({ out, inbox: { arcs } });
  const india = first.edition.sections.find((s) => s.key === "india").items;
  assert.equal(india[0].url, "https://example.org/explainer");
  assert.equal(india[0].pinned, true);
  assert.equal(india[0].primer, true);
  assert.equal(india[0].headline, "The data bill in 10 minutes");
  assert.deepEqual(first.edition.arcs[0].primer, { url: "https://example.org/explainer", headline: "The data bill in 10 minutes", source: "example.org", kind: "article" });
  assert.ok(first.report.warnings.some((w) => /primer "not a link" is not a link/.test(w)));
  assert.equal(first.report.budget.pinned, 1, "the Start here link counts towards the limit");
  assert.ok(!first.report.budget.firstPlaces.includes("india"), "a section the primer already fills needs no first place");

  const again = dryRun({ out, date: "2026-11-02", inbox: { arcs } });
  assert.ok(!allItems(again.edition).some((i) => i.primer), "later issues show it only behind the label");
  assert.equal(again.edition.arcs[0].primer.url, "https://example.org/explainer");
  assert.equal(again.report.budget.pinned, 0);
  assert.deepEqual(again.report.budget.firstPlaces, ["india", "world", "ai"], "with no primer every section keeps its first place");
});

test("restart: with startIssue the recap counts from that issue and older issues stay out of the arc report", () => {
  const out = mkdtempSync(path.join(tmpdir(), "tldr-start-"));
  mkdirSync(path.join(out, "editions"));
  const old = ["2026-10-19", "2026-10-23", "2026-10-26"];
  old.forEach((d, n) => writeFileSync(path.join(out, "editions", `${d}.json`), JSON.stringify({ date: d, issue: n + 4, lead: null, sections: [{ key: "world", items: [{ id: `x${n}`, url: `https://example.org/o${n}`, headline: "Old", source: "BBC", arc: "Ceasefire talks" }] }] })));
  writeFileSync(path.join(out, "index.json"), JSON.stringify({ lastIssue: 6, arcsSince: 5, editions: old.map((d, n) => ({ date: d, issue: n + 4 })) }));
  const { edition, index, report } = dryRun({ out, inbox: { arcs: ARCS }, patch: { arcs: { maxActive: 8, maxOffArc: 2, recapEvery: 4, startIssue: 6 } } });
  assert.equal(edition.issue, 7);
  assert.equal(index.arcsSince, 6);
  assert.equal(edition.recap, undefined, "issue 7 is the 2nd issue from the restart");
  assert.deepEqual(report.arcReport.issues, ["2026-10-26", "2026-10-30"], "issues 6 and 7 only");
});

test("the issue keeps to the 6-link limit set on 9 Nov, with no extra picks", () => {
  const settings = JSON.parse(readFileSync(path.join(root, "config", "settings.json"), "utf8"));
  assert.equal(settings.maxLinks, 6);
  assert.equal(settings.extraMax, 0);
  const { edition } = dryRun({ patch: {} });
  assert.ok(allItems(edition).length <= 6, `${allItems(edition).length} links`);
});

test("hard cap: when the editor's links fill the 6 places, Claude adds nothing and a new primer waits", () => {
  const out = mkdtempSync(path.join(tmpdir(), "tldr-hardcap-"));
  const inbox = Array.from({ length: 6 }, (_, n) => ({ url: `https://news.example.com/h${n}`, my_headline: `Mine ${n}` }));
  const arcs = [{ arc: "Data bill", side: "india", primer: "https://example.org/explainer", primer_headline: "Primer" }];
  const full = dryRun({ out, inbox: { inbox, arcs }, patch: { ...PATCH, maxLinks: 6, hardCap: true } });
  assert.equal(allItems(full.edition).length, 6);
  assert.ok(allItems(full.edition).every((i) => i.manual), "no Claude link, not even India");
  assert.equal(full.edition.lead, null, "no Claude lead either");
  assert.ok(full.report.notes.some((n) => /No room for the primer debut of: Data bill/.test(n)));

  const roomy = dryRun({ out, date: "2026-11-02", inbox: { inbox: inbox.slice(0, 2), arcs }, patch: { ...PATCH, maxLinks: 6, hardCap: true } });
  const items = allItems(roomy.edition);
  assert.ok(items.some((i) => i.primer), "the primer debuts in the next issue with room");
  assert.ok(items.length <= 6, `${items.length} links`);
});

test("Health & Wellness and Strange but true!: the editor's links only, no arc, helpline with health, title works as section", () => {
  const inbox = [
    { section: "Health & Wellness", url: "https://example.org/sleep", my_headline: "Why your sleep debt is real", title: "Sleep debt", status: "" },
    { section: "strange", url: "https://example.org/octopus", my_headline: "An octopus that opens jars", title: "Octopus", status: "" },
  ];
  const { edition, report } = dryRun({ inbox: { inbox, arcs: ARCS } });
  const sec = (k) => edition.sections.find((s) => s.key === k);
  assert.deepEqual(sec("health").items.map((i) => i.url), ["https://example.org/sleep"]);
  assert.equal(sec("health").title, "Health & Wellness");
  assert.equal(sec("health").helpline, true);
  assert.deepEqual(sec("strange").items.map((i) => i.url), ["https://example.org/octopus"]);
  assert.equal(sec("strange").helpline, undefined);
  for (const i of [...sec("health").items, ...sec("strange").items]) assert.equal(i.arc, undefined, "no arc label");
  assert.equal(report.budget.editorLinks, 2, "they count towards the 6-link limit");
  assert.ok(!report.warnings.some((w) => /unknown section/.test(w)));
  const order = edition.sections.map((s) => s.key);
  assert.ok(order.indexOf("world") < order.indexOf("health") && order.indexOf("health") < order.indexOf("strange"));
});
