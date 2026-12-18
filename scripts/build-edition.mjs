// Builds one issue (Monday and Friday): read the editor's Inbox and Desk tabs, fetch feeds, pick stories within the
// issue's link budget, rewrite and fact-check headlines, publish JSON (shown to readers from goLive, Dubai time),
// and sync the Google Sheet.
// Usage: node scripts/build-edition.mjs [--dry-run] [--out <dir>] [--focus <focus.json>] [--inbox <inbox.json>]
//   --dry-run  reads test/fixtures instead of the internet and skips Claude and Sheets.
//   --inbox    with --dry-run: a JSON file {"inbox": [...], "desk": [...], "arcs": [...], "clicks": [...], "questions": [...]}
//              standing in for the Sheet's tabs of those names.
import { readFile, writeFile, readdir, unlink, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAll, fetchOgImage, fetchYoutubeMeta, fetchVideoSeconds, fetchPageMeta, isHindi, shortId, pruneSiteSeen, linkKey, publishedLinks } from "./lib/feeds.mjs";
import { makeClient, selectStories, rewriteHeadlines, verifyHeadlines, writeRecap } from "./lib/claude.mjs";
import { parseArcs, matchArc, recapDue, arcLinks, arcReport, heuristicRecap, arcsPromptBlock, NEW_ARC } from "./lib/arcs.mjs";
import { validatePicks } from "./lib/picks.mjs";
import { editorFeedback } from "./lib/feedback.mjs";
import { loadFocus, effectiveSections, focusPromptBlock, focusToneBlock } from "./lib/focus.mjs";
import { loadSources, writeSourceHealth, saveCopy } from "./lib/sources.mjs";
import { driveFileId, fileInFolder } from "../lib/drive.mjs";
import { deskRowsFor, deskNote, undatedDeskRows } from "../lib/desk.mjs";
import { sheetsConfigured, ensureTabs, readRows, writeRows, clearTab, appendRows, toRow, columnOf, TABS } from "../lib/sheets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? path.resolve(args[args.indexOf(name) + 1]) : undefined);
const dryRun = args.includes("--dry-run");
const focusPath = arg("--focus");
const inboxPath = arg("--inbox");
const outDir = arg("--out") || path.join(root, "public", "data");

const PRICES = { "claude-opus-5-5": [4, 20], "claude-sonnet-5-5": [2, 10], "claude-haiku-5-5": [0.1, 0.5] };
const readJson = async (p) => JSON.parse(await readFile(path.join(root, p), "utf8"));
const localDate = (tz, d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const usedMark = (date) => `used ${date}`;
const dubaiTime = (settings) => new Intl.DateTimeFormat("en-CA", { timeZone: settings.timezone, dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date()).replace(",", "");

const report = { started: new Date().toISOString(), dryRun, warnings: [], usage: [] };

async function main() {
  const settings = await readJson("config/settings.json");
  // Tests only: a dry run can override top-level settings (for example the link limit) with SETTINGS_PATCH JSON.
  if (dryRun && process.env.SETTINGS_PATCH) Object.assign(settings, JSON.parse(process.env.SETTINGS_PATCH));
  settings.today = process.env.EDITION_DATE || localDate(settings.timezone);
  const useSheets = !dryRun && sheetsConfigured();
  // Sources come from the Sheet's Sources tab (the master list), or from the saved copy if the Sheet cannot be read.
  const sourceList = await loadSources(root, { useSheets });
  const regularSources = sourceList.sources;
  report.sourcesFrom = sourceList.from;
  report.warnings.push(...sourceList.warnings);
  if (sourceList.notes.length) report.notes = [...(report.notes || []), ...sourceList.notes];
  report.date = settings.today;

  // The issue window runs from the previous issue to now, so a Monday issue covers the weekend.
  const index = await readFile(path.join(outDir, "index.json"), "utf8").then(JSON.parse).catch(() => null);
  const editions = index?.editions || (index?.dates || []).map((date) => ({ date }));
  const previous = editions.filter((e) => e.date < settings.today).sort((a, b) => b.date.localeCompare(a.date))[0];
  const previousAt = previous ? Date.parse(previous.generated_at || `${previous.date}T05:30:00${settings.utcOffset}`) : null;
  const lookbackHours = clamp(previousAt ? (Date.now() - previousAt) / 3600e3 + 6 : 96, settings.minLookbackHours, settings.maxLookbackHours);
  const windowText = previous ? `the stories since the previous issue on ${previous.date}` : "the stories of the last few days";
  const issue = editions.find((e) => e.date === settings.today)?.issue || (index?.lastIssue || 0) + 1;
  report.issue = issue;
  report.lookbackHours = Math.round(lookbackHours);

  // Focus topics live today get their own sections, ahead of the regular ones.
  const focus = await loadFocus(root, settings.today, focusPath);
  const sections = effectiveSections(settings.sections, focus);
  report.focus = focus.active.map((f) => ({ key: f.key, title: f.title, day: f.day, of: f.days }));
  const sources = [...regularSources, ...focus.active.flatMap((f) => (f.sources || []).map((s) => ({ ...s, focus: f.key })))];

  // 1. The editor's links and notes for this issue (Sheet Inbox and Desk tabs).
  let todayRows = [];
  let inboxRows = [];
  let deskRows = [];
  let styleExamples = [];
  let arcRows = [];
  let clickRows = [];
  let questionRows = [];
  let pilotRows = [];
  if (useSheets) {
    try {
      await ensureTabs();
      [todayRows, inboxRows, deskRows] = await Promise.all([readRows("Today"), readRows("Inbox"), readRows("Desk")]);
      styleExamples = await syncStyle(todayRows);
    } catch (err) {
      report.warnings.push(`Google Sheet read failed: ${err.message}`);
    }
    // The pilot tabs are optional: a failure here leaves the issue as it would be without story arcs.
    try {
      [arcRows, clickRows, questionRows, pilotRows] = await Promise.all(["Arcs", "Clicks", "Questions", "Pilot"].map((t) => readRows(t).catch(() => [])));
      // The Arcs, Inbox and Desk heading rows are rewritten each build, so columns added later (primer, thumbnail,
      // arc, why) get their headings.
      await writeRows("Arcs!A1", [TABS.Arcs]);
      await writeRows("Inbox!A1", [TABS.Inbox]);
      await writeRows("Desk!A1", [TABS.Desk]);
    } catch (err) {
      report.warnings.push(`Could not read the Arcs, Clicks, Questions or Pilot tab: ${err.message}`);
    }
  } else if (dryRun && inboxPath) {
    const fixture = JSON.parse(await readFile(inboxPath, "utf8"));
    const rows = (list) => (list || []).map((r, n) => ({ status: "", ...r, _row: n + 2 }));
    inboxRows = rows(fixture.inbox);
    deskRows = rows(fixture.desk);
    arcRows = rows(fixture.arcs);
    clickRows = rows(fixture.clicks);
    questionRows = rows(fixture.questions);
  } else if (!dryRun) report.notes = [...(report.notes || []), "Google Sheet not configured yet (SHEET_ID / GOOGLE_SA_KEY missing); issue published without it"];

  // The first time (no issue built with arcs yet and an empty Arcs tab), the tab is filled from config/arcs-seed.json.
  if (useSheets && !index?.arcsSince && !arcRows.some((r) => String(r.arc || "").trim())) {
    try {
      arcRows = await seedArcs();
      if (arcRows.length) report.notes = [...(report.notes || []), `Arcs tab filled with ${arcRows.length} starting arcs from config/arcs-seed.json`];
    } catch (err) {
      report.warnings.push(`Could not fill the Arcs tab from config/arcs-seed.json: ${err.message}`);
    }
  }

  // Story arcs (Sheet Arcs tab). With no active arc the issue is built exactly as before.
  const arcConfig = { maxActive: 8, maxOffArc: 2, recapEvery: 4, ...(settings.arcs || {}) };
  const arcs = parseArcs(arcRows, arcConfig.maxActive);
  report.warnings.push(...arcs.warnings);
  // startIssue (settings.arcs) restarts the count: recaps and the arc report start from that issue.
  const arcsSince = arcConfig.startIssue || index?.arcsSince || (arcs.active.length ? issue : null);
  report.arcs = { active: arcs.active.map((a) => a.name), since: arcsSince };
  const manual = await collectManual(inboxRows, deskRows, sections, settings, arcs.known);

  // 2. Fetch every feed.
  const ytCachePath = path.join(root, "config", "youtube-ids.json");
  const ytCache = await readFile(ytCachePath, "utf8").then(JSON.parse).catch(() => ({}));
  const readFixture = dryRun ? (s) => readFile(path.join(root, "test", "fixtures", `${shortId(s.name)}.${s.kind === "site" ? "html" : "xml"}`), "utf8") : undefined;
  const siteSeenPath = path.join(root, "config", "site-seen.json");
  const siteSeen = dryRun ? {} : await readFile(siteSeenPath, "utf8").then(JSON.parse).catch(() => ({}));
  const { items, health } = await fetchAll(sources, { ytCache, readFixture, siteSeen, youtubeKey: process.env.YOUTUBE_API_KEY });
  if (!dryRun) {
    await writeFile(ytCachePath, JSON.stringify(ytCache, null, 2) + "\n");
    await writeFile(siteSeenPath, JSON.stringify(pruneSiteSeen(siteSeen), null, 2) + "\n");
  }
  report.feeds = health.sort((a, b) => a.source.localeCompare(b.source));
  if (sourceList.from !== "copy") {
    await saveCopy(root, sourceList.all);
    try {
      await writeSourceHealth(sourceList.rows, health, dubaiTime(settings));
    } catch (err) {
      report.warnings.push(`Could not write source health to the Sheet: ${err.message}`);
    }
  }
  const failed = health.filter((h) => !h.ok).length;
  report.emptyFeeds = health.filter((h) => h.ok && h.items === 0).map((h) => h.source);
  if (failed / sources.length > 0.3) report.warnings.push(`${failed} of ${sources.length} feeds failed`);
  // Every failing source is named in the notes (no email, the run still passes), so a source that breaks quietly
  // shows up in each issue check instead of only when over 30% fail. Switch it off in the Sources tab to silence it.
  const failing = health.filter((h) => !h.ok);
  if (failing.length) report.notes = [...(report.notes || []), `Sources failing this run: ${failing.map((h) => `${h.source} (${h.error})`).join("; ")}`];
  const recovered = health.filter((h) => h.ok && h.retried).map((h) => h.source);
  if (recovered.length) report.notes = [...(report.notes || []), `Worked on a second try: ${recovered.join(", ")}`];

  // 3. Keep recent, unique, linkable candidates that the editor has not already placed.
  const cutoff = dryRun ? 0 : Date.now() - lookbackHours * 3600e3;
  const focusCutoff = dryRun ? 0 : Date.now() - Math.max(lookbackHours, ...focus.active.map((f) => f.lookbackHours || 0)) * 3600e3;
  const isFocusMatch = (i) => focus.active.some((f) => f.matches(i));
  const paywalled = (url) => settings.paywalledDomains.some((d) => new URL(url).hostname.replace(/^www\./, "").endsWith(d));
  const manualUrls = new Set(manual.all.map((m) => m.url));
  // Links the readers already had in the kept issues (archiveIssues, 8) are never picked again.
  const shownBefore = publishedLinks(await previousEditions(settings.today, settings.archiveIssues || 8));
  const repeats = items.filter((i) => i.url && shownBefore.has(linkKey(i.url)));
  if (repeats.length) report.notes = [...(report.notes || []), `Skipped ${new Set(repeats.map((i) => linkKey(i.url))).size} links already shown in earlier issues`];
  const seenUrl = new Set();
  const seenTitle = new Set();
  const perSource = {};
  let candidates = items
    .filter((i) => i.title && /^https?:\/\//.test(i.url) && !i.isShort && i.published && !manualUrls.has(i.url) && !shownBefore.has(linkKey(i.url)))
    .filter((i) => Date.parse(i.published) >= cutoff || (Date.parse(i.published) >= focusCutoff && isFocusMatch(i)))
    .sort((a, b) => b.published.localeCompare(a.published))
    .filter((i) => {
      const t = i.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (seenUrl.has(i.url) || seenTitle.has(t)) return false;
      perSource[i.source] = (perSource[i.source] || 0) + 1;
      if (perSource[i.source] > settings.maxItemsPerFeed) return false;
      seenUrl.add(i.url);
      seenTitle.add(t);
      return true;
    });

  // Videos longer than maxVideoMinutes are dropped; YouTube feeds carry no length, so each watch page is checked.
  if (!dryRun) {
    const videos = candidates.filter((c) => c.kind === "video");
    // Videos read through the YouTube API already carry their length; only feed-sourced ones need a page check.
    await pool(videos.filter((v) => v.seconds == null), 8, async (v) => (v.seconds = await fetchVideoSeconds(v.url)));
    const tooLong = videos.filter((v) => v.seconds && v.seconds > settings.maxVideoMinutes * 60);
    report.videosDroppedTooLong = tooLong.length;
    report.videosLengthUnknown = videos.filter((v) => v.seconds == null).length;
    candidates = candidates.filter((c) => !tooLong.includes(c));
  }
  candidates = candidates.map((i, n) => ({ ...i, cid: `c${n + 1}`, paywalled: paywalled(i.url), focusOnly: Date.parse(i.published) < cutoff, hindi: isHindi(i) }));
  report.candidates = candidates.length;
  report.focusCoverage = Object.fromEntries(focus.active.map((f) => [f.key, candidates.filter((c) => f.matches(c)).length]));
  if (candidates.length < 30) throw new Error(`Only ${candidates.length} candidate items; feeds look broken, keeping the previous issue`);
  const byCid = new Map(candidates.map((c) => [c.cid, c]));

  // 4. The link budget: maxLinks in total, counting the lead, the editor's links and pinned starter links.
  // Without hardCap, Claude always keeps at least one section link (India first), even when the editor's links fill
  // the issue. With hardCap (from 13 Nov 2026) the limit is absolute for Claude: when the editor's links fill it,
  // Claude adds nothing, not even a lead; only the editor's own links may take an issue past it.
  // Primers: an arc's approved explainer is a "Start here" link in the first issue that has it (it counts towards the
  // limit), and afterwards sits behind the arc label (it does not). Under hardCap a primer waits for an issue with room.
  const focusPins = focus.active.reduce((n, f) => n + (f.pins || []).length, 0);
  const roomForPrimers = settings.hardCap ? Math.max(0, settings.maxLinks - manual.all.length - focusPins - (manual.lead ? 0 : 1)) : Infinity;
  const primers = await loadPrimers(arcs.active, sections, settings.today, roomForPrimers);
  if (primers.waiting.length) report.notes = [...(report.notes || []), `No room for the primer debut of: ${primers.waiting.join(", ")}; it waits for the next issue`];
  const pinCount = focusPins + primers.pins.length;
  const room = settings.maxLinks - manual.all.length - pinCount;
  const needLead = !manual.lead && (!settings.hardCap || room > 0);
  const budget = Math.max(settings.hardCap ? 0 : 1, room - (needLead ? 1 : 0));
  // Section maxima are Claude's own quota: the editor's links placed in India or World come on top of it, and only the
  // issue-wide budget squeezes Claude's share.
  const caps = sections.filter((s) => s.max > 0);
  // Sections that take their first place before any section takes a second (settings.firstPlaces; Lester, 14 Dec 2026:
  // World keeps one place). A section that already has a link in this issue (the editor's or a primer) is left out.
  const firstPlaces = (settings.firstPlaces || []).filter((k) => caps.some((s) => s.key === k) && !(manual.bySection[k] || []).length && !primers.pins.some((p) => p.section === k));
  report.budget = { maxLinks: settings.maxLinks, editorLinks: manual.all.length, pinned: pinCount, claudeLinks: budget, claudeLead: needLead, firstPlaces };
  if (manual.all.length + pinCount > settings.maxLinks) report.warnings.push(`The editor's links and pinned links (${manual.all.length + pinCount}) exceed the ${settings.maxLinks}-link limit; all were kept`);

  // 5. Pick the stories.
  const client = dryRun ? null : makeClient();
  let selection = { picks: [] };
  if (dryRun) selection = heuristicSelect(candidates, caps, focus, needLead, arcs.active);
  else if (budget > 0 || needLead) {
    const editorial = (await readFile(path.join(root, "prompts", "editorial.md"), "utf8")) + focusPromptBlock(focus, settings) + (await sectionBriefs(sections)) + arcsPromptBlock(arcs.active, arcConfig.maxOffArc);
    // The editor's edits to recent issues (hides, moves, promotions, his own and hand-added links) steer this pick.
    const feedback = editorFeedback(await previousEditions(settings.today, settings.feedbackIssues ?? 4), todayRows, clickRows, { deskRows });
    report.feedback = feedback.counts;
    const res = await selectStories({ client, settings, editorial, candidates, sections: caps, budget, needLead, manual: manual.all, windowText, arcs: arcs.active, extraMax: settings.extraMax || 0, feedback: feedback.text, firstPlaces });
    report.usage.push({ step: "select", model: res.model, ...res.usage });
    selection = res.data;
  }
  const picks = validatePicks(selection, byCid, settings, caps, budget, needLead, arcs.active, settings.extraMax || 0, firstPlaces);
  report.extraPicks = picks.filter((p) => p.extra).map((p) => `${p.section}: ${p.title}`);
  // The editor's links without an arc of his own take the arc Claude tagged them with.
  for (const t of selection.editor_arcs || []) {
    const m = manual.all[t.link - 1];
    if (m && m.arc === undefined) m.arc = matchArc(t.arc, arcs.active);
  }

  // 6. Rewrite headlines (Claude's picks, plus the editor's links that came without a headline), then fact-check them.
  const toRewrite = [...picks, ...manual.all.filter((m) => !m.headline && m.title)];
  let rewritten = {};
  if (!dryRun && toRewrite.length) {
    const voice = (await readFile(path.join(root, "prompts", "voice.md"), "utf8")) + focusToneBlock(focus) + (await sectionBriefs(sections, true));
    const res = await rewriteHeadlines({ client, settings, voice, styleExamples, picks: toRewrite });
    report.usage.push({ step: "rewrite", model: res.model, ...res.usage });
    rewritten = Object.fromEntries(res.data.headlines.map((h) => [h.item_id, h.headline]));

    const pairs = toRewrite.filter((p) => rewritten[p.cid]).map((p) => ({ ...p, headline: rewritten[p.cid] }));
    const check = await verifyHeadlines({ client, settings, pairs });
    report.usage.push({ step: "verify", model: check.model, ...check.usage });
    report.factCheck = [];
    // Everything the fact-check saw, so a headline it passed can be audited later (4 Dec: a name it passed could not be traced).
    report.factCheckInputs = pairs.map((p) => ({ original: p.title, summary: p.summary || "", rewrite: p.headline, supported: check.data.results.find((r) => r.item_id === p.cid)?.supported ?? null }));
    for (const r of check.data.results) {
      if (r.supported || !rewritten[r.item_id]) continue;
      report.factCheck.push({ rejected: rewritten[r.item_id], original: toRewrite.find((p) => p.cid === r.item_id)?.title, problem: r.problem });
      delete rewritten[r.item_id];
    }
  }
  const plain = (t, max) => String(t || "").replace(/\s*—\s*/g, ": ").replace(/\s+/g, " ").trim().slice(0, max);
  const tidy = (h, fallback) => {
    const s = (h || "").replace(/\s*—\s*/g, ": ").replace(/\s+/g, " ").trim();
    return s && s.length <= 120 ? s : fallback;
  };

  // 7. Pinned starter links from config/focus.json, and this issue's new primers.
  const pinsBySection = {};
  for (const p of primers.pins) (pinsBySection[p.section] ||= []).push(p);
  for (const f of focus.active) {
    pinsBySection[f.key] = [];
    for (const pin of f.pins || []) {
      const meta = dryRun ? { url: pin.url, title: "", source: "YouTube" } : (await fetchYoutubeMeta(pin.url)) || { url: pin.url, title: "", source: new URL(pin.url).hostname };
      const title = pin.headline || meta.title || "Start here";
      pinsBySection[f.key].push({ id: shortId(meta.url), section: f.key, rank: 0, headline: title, original_headline: title, url: meta.url, source: meta.source, kind: /youtube\.com/.test(meta.url) ? "video" : "article", thumbnail: meta.image, pinned: true });
    }
  }

  // 8. Assemble the issue.
  const toItem = (p, section, rank) => ({
    id: p.id,
    section,
    rank,
    headline: p.headline || tidy(rewritten[p.cid], p.title || p.source),
    original_headline: p.title || undefined,
    url: p.url,
    source: p.source,
    tag: p.tag || undefined,
    kind: p.kind,
    thumbnail: p.thumb || undefined,
    // An image the editor chose shows wherever the link sits, not only on the first link of a section.
    sheetImage: p.manual && p.thumb ? true : undefined,
    helpline: p.helpline || undefined,
    important: p.important || undefined,
    for: p.for || undefined,
    subscriber: p.subscriber || undefined,
    manual: p.manual || undefined,
    arc: p.arc || undefined,
    extra: p.extra || undefined,
  });
  const autoLead = picks.find((p) => p.isLead);
  const leadSource = manual.lead || autoLead;
  const sectionItems = (key) => [
    ...(pinsBySection[key] || []),
    ...(manual.bySection[key] || []),
    ...picks.filter((p) => !p.isLead && p.section === key),
  ];
  const allSections = [
    ...(manual.picks.length ? [{ key: "picks", title: settings.picksTitle, editor: true }] : []),
    ...sections,
  ];
  const edition = {
    date: settings.today,
    issue,
    publish_at: new Date(`${settings.today}T${settings.goLive}:00${settings.utcOffset}`).toISOString(),
    generated_at: new Date().toISOString(),
    window_hours: Math.round(lookbackHours),
    desk: manual.desks[0] || null,
    desks: manual.desks,
    lead: leadSource ? { ...toItem(leadSource, "lead", 0), home: leadSource.section !== "lead" ? leadSource.section : undefined } : null,
    sections: [],
  };
  // Every arc is listed (with its "story so far" line), so a label the editor types in the Today tab later also works.
  if (arcs.known.length) edition.arcs = arcs.known.filter((a) => a.status !== "closed").map((a) => ({ name: a.name, side: a.side || undefined, so_far: a.so_far || undefined, primer: primers.byArc[a.name] }));
  for (const s of allSections) {
    const list = s.key === "picks" ? manual.picks : sectionItems(s.key);
    edition.sections.push({
      key: s.key,
      title: s.title,
      ...(s.editor ? { editor: true } : {}),
      // The helpline shows whenever this section has a link (Health & Wellness).
      ...(s.helpline ? { helpline: true } : {}),
      ...(s.focus ? { focus: true, day: s.day, days: s.days } : {}),
      items: list.map((p, n) => (p.pinned ? p : toItem(p, s.key, n + 1))),
    });
  }

  // Thumbnails for the lead and the top link of each section.
  const needsThumb = [edition.lead, ...edition.sections.map((s) => s.items[0])].filter((i) => i && !i.thumbnail);
  await Promise.all(
    needsThumb.map(async (i) => {
      const src = [leadSource, ...picks, ...manual.all].find((p) => p && p.url === i.url);
      i.thumbnail = src?.image || (dryRun ? undefined : (await fetchOgImage(i.url)) || undefined);
    }),
  );

  const linkCount = (edition.lead ? 1 : 0) + edition.sections.reduce((n, s) => n + s.items.length, 0);
  report.links = linkCount;
  const allLinks = [edition.lead, ...edition.sections.flatMap((s) => s.items)].filter(Boolean);
  report.arcLinks = Object.fromEntries([...arcs.active.map((a) => a.name), NEW_ARC, "none"].map((k) => [k, allLinks.filter((i) => (i.arc || "none") === k).length]));

  // The fortnightly recap and the per-arc report, over this issue and the ones before it in the recap period.
  // Issues before the start issue are left out of recaps and the arc report.
  const period = arcs.known.length ? (await recentEditions(edition, arcConfig.recapEvery)).filter((e) => !arcsSince || !e.issue || e.issue >= arcsSince) : [];
  let soFarDrafts = null;
  if (arcs.active.length && recapDue(issue, arcsSince, arcConfig.recapEvery)) {
    const links = arcLinks(period).filter((l) => arcs.active.some((a) => a.name === l.arc));
    try {
      let recap;
      if (dryRun) recap = heuristicRecap(arcs.active, links);
      else if (links.length) {
        const res = await writeRecap({ client, settings, arcs: arcs.active, links });
        report.usage.push({ step: "recap", model: res.model, ...res.usage });
        recap = res.data;
      }
      const kept = (recap?.arcs || []).filter((r) => links.some((l) => l.arc === r.arc) && r.changed && r.question && r.answer);
      if (kept.length) edition.recap = { issues: period.map((e) => e.date).sort(), arcs: kept.map((r) => ({ arc: r.arc, changed: plain(r.changed, 400), question: plain(r.question, 200), answer: plain(r.answer, 160) })) };
      // Proposed so_far updates go to the Sheet (Arcs so_far_draft) and the report only, never into the issue.
      soFarDrafts = Object.fromEntries(kept.filter((r) => r.so_far_draft).map((r) => [r.arc, plain(r.so_far_draft, 700)]));
    } catch (err) {
      report.warnings.push(`Recap skipped: ${err.message}`);
    }
  }
  if (arcs.known.length) {
    report.arcReport = arcReport(arcs.known, period, clickRows, questionRows);
    if (soFarDrafts) report.arcReport.soFarDrafts = soFarDrafts;
    if (edition.recap) report.arcReport.pilotMinutes = pilotRows.filter((r) => report.arcReport.issues.includes(r.issue_date)).map((r) => ({ issue_date: r.issue_date, minutes: r.minutes, notes: r.notes || undefined }));
  }
  const retained = await publish(edition, settings, index, arcsSince);

  // 9. Mirror the issue into the Sheet and mark the editor's rows as used.
  if (useSheets) {
    try {
      await syncToday(todayRows, edition, retained);
      await markUsed(manual, settings.today);
      if (report.arcReport) await writeArcReport(arcs.known, report.arcReport);
      if (soFarDrafts) await writeSoFarDrafts(arcs.active, soFarDrafts);
      if (arcsSince) await logPilot(pilotRows, edition);
    } catch (err) {
      report.warnings.push(`Google Sheet write failed: ${err.message}`);
    }
  }
  report.warnings.push(...manual.warnings);
  if (manual.notes.length) report.notes = [...(report.notes || []), ...manual.notes];
  report.picks = Object.fromEntries(edition.sections.map((s) => [s.key, s.items.length]));
  report.picksDetail = picks.map((p) => ({ section: p.isLead ? "lead" : p.section, path: p.path, story: p.story, source: p.source, hindi: p.hindi || undefined }));
  report.lead = edition.lead?.headline;
}

// Reads the Inbox and Desk rows due for this issue and turns them into items (title, source and image fetched from the link).
// knownArcs: the Arcs tab's arcs; an Inbox arc the tab does not name is ignored with a warning.
async function collectManual(inboxRows, deskRows, sections, settings, knownArcs = []) {
  const today = settings.today;
  const due = (r) => {
    const status = String(r.status || "").trim();
    return (!status || status === usedMark(today)) && (!r.issue_date || r.issue_date <= today);
  };
  const keys = new Set(sections.map((s) => s.key));
  const out = { lead: null, picks: [], bySection: {}, all: [], usedRows: [], warnings: [], notes: [], desks: [], deskRows: [] };
  let n = 0;
  for (const r of inboxRows.filter((x) => due(x) && /^https?:\/\//.test(String(x.url || "").trim()))) {
    let section = String(r.section || "").trim().toLowerCase().replace(/[^a-z]/g, "");
    if (!section || section.startsWith("editor") || section === "pick") section = "picks";
    // A section's title works as well as its key ("Health & Wellness" is health).
    section = sections.find((s) => s.title.toLowerCase().replace(/[^a-z]/g, "") === section)?.key || section;
    if (section !== "picks" && section !== "lead" && !keys.has(section)) {
      out.warnings.push(`Inbox row ${r._row}: unknown section "${r.section}", put in ${settings.picksTitle}`);
      section = "picks";
    }
    if (section === "lead" && out.lead) {
      out.warnings.push(`Inbox row ${r._row}: a second lead story; kept for the next issue`);
      continue;
    }
    if (section === "picks" && out.picks.length >= settings.picksMax) {
      out.warnings.push(`Inbox row ${r._row}: ${settings.picksTitle} already has ${settings.picksMax} links; kept for the next issue`);
      continue;
    }
    const url = String(r.url).trim();
    // A Google Doc from the uploads folder is the editor's own page: its Doc title is the headline unless he wrote one.
    const own = !dryRun && driveFileId(url) ? await fileInFolder(driveFileId(url)) : null;
    const meta = dryRun
      ? { title: r.title || "", source: new URL(url).hostname.replace(/^www\./, ""), image: "", kind: /youtube/.test(url) ? "video" : "article", url }
      : own
        ? { title: "", ownTitle: own.name, source: settings.siteName, image: "", kind: "article", url }
        : await fetchPageMeta(url);
    const thumbnail = /^https?:\/\//.test(String(r.thumbnail || "").trim()) ? String(r.thumbnail).trim() : "";
    const yes = (v) => /^(y|yes|true|1|x)$/i.test(String(v || "").trim());
    const item = {
      cid: `m${++n}`,
      id: shortId(meta.url || url),
      url: meta.url || url,
      title: meta.title,
      summary: "",
      source: meta.source,
      kind: meta.kind,
      image: thumbnail || meta.image,
      thumb: thumbnail || undefined,
      headline: String(r.my_headline || "").trim() || meta.ownTitle || (meta.title ? "" : meta.source),
      important: yes(r.important),
      for: String(r.for || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || undefined,
      subscriber: yes(r.subscriber),
      manual: true,
      section,
      isLead: section === "lead",
    };
    // An arc typed in the Inbox wins; "none" keeps the link out of every arc; blank lets Claude tag it.
    const typedArc = String(r.arc || "").trim();
    // Sections that are not arcs (settings noArc, e.g. Health & Wellness) never get an arc unless the editor types one.
    if (!typedArc && sections.find((s) => s.key === section)?.noArc) item.arc = "";
    if (typedArc) {
      item.arc = matchArc(typedArc, knownArcs);
      if (!item.arc && !/^(none|-)$/i.test(typedArc)) out.warnings.push(`Inbox row ${r._row}: arc "${typedArc}" is not in the Arcs tab; link shown without an arc`);
    }
    if (!item.headline && !item.title) out.warnings.push(`Inbox row ${r._row}: could not read a title for ${url}; add my_headline`);
    out.all.push(item);
    out.usedRows.push(r);
    if (section === "lead") out.lead = item;
    else if (section === "picks") out.picks.push(item);
    else (out.bySection[section] ||= []).push(item);
  }
  // Up to 3 Desk notes dated for this issue, in Sheet order, skipping rows marked hide (lib/desk.mjs).
  out.deskRows = deskRowsFor(deskRows, today);
  for (const r of undatedDeskRows(deskRows)) {
    out.notes.push(`Desk row ${r._row ?? "?"} has no issue_date, so it is not shown: "${String(r.teaser || r.url).slice(0, 60)}"`);
  }
  out.desks = out.deskRows.map((r) => {
    const n = deskNote(r);
    return { ...n, teaser: n.teaser || "Notes from the news desk" };
  });
  return out;
}

// The briefs of regular sections that have one (settings.sections[].brief), for the select prompt; toneOnly keeps
// just each brief's Tone part, for the headline prompt.
async function sectionBriefs(sections, toneOnly = false) {
  const out = [];
  for (const s of sections.filter((x) => x.brief)) {
    let text = (await readFile(path.join(root, s.brief), "utf8")).trim();
    if (toneOnly) text = (text.split(/^## Tone\s*$/m)[1] || "").trim();
    if (text) out.push(`### ${s.title} (section ${s.key})\n\n${text}`);
  }
  if (!out.length) return "";
  return (toneOnly ? "\n\n## Section tone\n\nThese rules apply to that section's items only.\n\n" : "\n\n## Section briefs\n\nEach brief steers its own section only. The Leave out rules always apply.\n\n") + out.join("\n\n");
}

// Dry-run stand-in for Claude: sorts candidates into sections by source and keywords, within the same caps.
function heuristicSelect(candidates, caps, focus, needLead, arcs = []) {
  const neutralSection = { "BBC Entertainment": "culture", Soompi: "culture", "Know Your Meme": "culture", "Carbon Brief": "world", "Mongabay India": "india" };
  const indiaWords = /india|delhi|mumbai|modi|bjp|congress|rahul|kerala|bihar|tamil|karnataka|maharashtra|rupee|lok sabha|data bill|data protection|exam|metro|night-bus/i;
  const pool = candidates.filter((c) => c.role !== "detect" && !c.paywalled);
  const keys = new Set(caps.map((s) => s.key));
  const sectionFor = (c) => {
    const f = focus.active.find((x) => x.matches(c));
    if (f) return f.key;
    if (c.focusOnly) return null;
    return c.role === "neutral" ? neutralSection[c.source] || "world" : indiaWords.test(c.title + c.summary) ? "india" : "world";
  };
  const picks = pool
    .map((c) => ({ item_id: c.cid, section: sectionFor(c), story: c.title.slice(0, 60), path: "consensus", helpline: false }))
    .filter((p) => p.section);
  // Arcs: an item whose title shares a word of 4+ letters with an arc's name belongs to that arc.
  for (const p of picks) {
    const c = candidates.find((x) => x.cid === p.item_id);
    const words = (s) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4);
    p.arc = arcs.find((a) => words(a.name).some((w) => words(c.title).includes(w)))?.name || "none";
  }
  const lead = needLead ? picks.find((p) => p.section === "india") || picks[0] : null;
  return { lead, picks: picks.filter((p) => p !== lead && keys.has(p.section)), editor_arcs: [] };
}

async function pool(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// Writes the issue and index.json, keeping the last archiveIssues issues. Returns the dates kept.
async function publish(edition, settings, index, arcsSince) {
  const editionsDir = path.join(outDir, "editions");
  await mkdir(editionsDir, { recursive: true });
  await writeFile(path.join(editionsDir, `${edition.date}.json`), JSON.stringify(edition, null, 2) + "\n");
  const known = Object.fromEntries((index?.editions || []).map((e) => [e.date, e]));
  known[edition.date] = { date: edition.date, issue: edition.issue, publish_at: edition.publish_at, generated_at: edition.generated_at };
  const dates = (await readdir(editionsDir)).map((f) => f.replace(/\.json$/, "")).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
  const keep = dates.slice(0, settings.archiveIssues);
  for (const d of dates.slice(settings.archiveIssues)) await unlink(path.join(editionsDir, `${d}.json`));
  const list = keep.map((d) => known[d] || { date: d });
  await writeFile(
    path.join(outDir, "index.json"),
    JSON.stringify(
      {
        latest: keep[0],
        editions: list,
        dates: keep,
        lastIssue: Math.max(edition.issue, index?.lastIssue || 0),
        // The first issue built with story arcs; recaps count from it.
        arcsSince: arcsSince || undefined,
        siteName: settings.siteName,
        footerNote: settings.footerNote,
        // Reader names whose page shows every reader's personal links (the editor's own icon).
        editorReaders: settings.editorReaders || undefined,
        helpline: settings.helpline,
        goLive: settings.goLive,
        timezone: settings.timezone,
      },
      null,
      2,
    ) + "\n",
  );
  return keep;
}

// Copies rows the editor rewrote into the Style tab and returns the 30 most recent corrections.
async function syncStyle(todayRows) {
  const style = await readRows("Style");
  const have = new Set(style.map((r) => r.id));
  const fresh = todayRows.filter((r) => r.my_headline && r.ai_headline && !have.has(r.id));
  if (fresh.length) await appendRows("Style", fresh.map((r) => toRow("Style", r)));
  return [...style, ...fresh].reverse().slice(0, 30);
}

async function syncToday(existing, edition, retained) {
  const kept = new Set(retained);
  const edited = (r) => r.my_headline || r.status || r.important || r.for || !r.ai_headline;
  const pinned = (r) => String(r.status || "").trim().toLowerCase() === "pin";
  const keep = existing.filter((r) => pinned(r) || (kept.has(r.date) && (r.date !== edition.date || edited(r))));
  const keptIds = new Set(keep.filter((r) => r.date === edition.date).map((r) => r.id));
  const items = [edition.lead, ...edition.sections.flatMap((s) => s.items)].filter(Boolean);
  const fresh = items
    .filter((i) => !keptIds.has(i.id))
    .map((i) => ({
      date: edition.date,
      id: i.id,
      section: i.section,
      rank: i.rank,
      source: i.source,
      url: i.url,
      original_headline: i.original_headline || "",
      ai_headline: i.manual ? "" : i.headline,
      my_headline: i.manual ? i.headline : "",
      status: "",
      important: i.important ? "yes" : "",
      for: i.for || "",
      thumbnail: i.thumbnail || "",
      arc: i.arc || "",
      note: "",
    }));
  const rows = [...fresh, ...keep].map((r) => toRow("Today", r));
  await clearTab("Today");
  await writeRows("Today!A1", [TABS.Today]);
  if (rows.length) await writeRows("Today!A2", rows);
}

// Published issues before `date`, newest first, at most `count`, read from the kept issue files.
async function previousEditions(date, count) {
  const dir = path.join(outDir, "editions");
  const files = (await readdir(dir).catch(() => [])).map((f) => f.replace(/\.json$/, "")).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < date).sort().reverse();
  const out = [];
  for (const d of files.slice(0, count)) out.push(await readFile(path.join(dir, `${d}.json`), "utf8").then(JSON.parse).catch(() => null));
  return out.filter((e) => e?.date);
}

// This issue plus the issues before it, `count` in all.
async function recentEditions(edition, count) {
  return [edition, ...(await previousEditions(edition.date, count - 1))];
}

// The active arcs' primers: { pins: "Start here" items for primers this issue shows first, byArc: {arc: primer} }.
// The date each primer was first shown is kept in <data>/primers.json, so a rebuild on the same day shows it again.
// room: how many primers may debut in this issue; the rest keep their debut for a later issue.
async function loadPrimers(arcs, sections, today, room = Infinity) {
  const file = path.join(outDir, "primers.json");
  const seen = await readFile(file, "utf8").then(JSON.parse).catch(() => ({}));
  const keys = new Set(sections.map((s) => s.key));
  const out = { pins: [], byArc: {}, waiting: [] };
  for (const a of arcs.filter((x) => x.primer)) {
    const meta = dryRun ? { url: a.primer, title: "", source: new URL(a.primer).hostname.replace(/^www\./, ""), kind: /youtu/.test(a.primer) ? "video" : "article" } : await fetchPageMeta(a.primer).catch(() => ({ url: a.primer, title: "", source: new URL(a.primer).hostname }));
    const primer = { url: meta.url || a.primer, headline: a.primer_headline || meta.title || "Start here", source: meta.source, kind: meta.kind };
    out.byArc[a.name] = primer;
    if (seen[primer.url] && seen[primer.url] !== today) continue;
    if (out.pins.length >= room) {
      out.waiting.push(a.name);
      continue;
    }
    seen[primer.url] = today;
    // Its section: the arc's side, or AI & Society for an arc on both sides when that section is on, else India.
    const section = a.side && keys.has(a.side) ? a.side : keys.has("ai") && /\bai\b/i.test(a.name) ? "ai" : keys.has("india") ? "india" : sections[0]?.key;
    out.pins.push({ id: shortId(primer.url), section, rank: 0, headline: primer.headline, original_headline: primer.headline, url: primer.url, source: primer.source, kind: primer.kind, thumbnail: meta.image || undefined, pinned: true, primer: true, arc: a.name });
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(file, JSON.stringify(seen, null, 2) + "\n");
  return out;
}

// Writes the starting arcs into the empty Arcs tab and returns them as rows.
async function seedArcs() {
  const seed = await readJson("config/arcs-seed.json").catch(() => ({ arcs: [] }));
  const list = seed.arcs || [];
  if (list.length) await writeRows("Arcs!A2", list.map((a) => toRow("Arcs", a)));
  return list.map((a, n) => ({ ...a, _row: n + 2 }));
}

// At a recap, writes each active arc's proposed so_far into Arcs so_far_draft, and blanks the drafts of active arcs
// with none this time, so the column always holds the latest recap's proposals.
async function writeSoFarDrafts(arcs, drafts) {
  const col = columnOf("Arcs", "so_far_draft");
  for (const a of arcs) if (a._row) await writeRows(`Arcs!${col}${a._row}`, [[drafts[a.name] || ""]]);
}

// Writes links, clicks and last_link into each arc's row of the Arcs tab.
async function writeArcReport(arcs, rep) {
  const first = columnOf("Arcs", "links");
  const last = columnOf("Arcs", "last_link");
  for (const a of arcs) {
    const r = rep.arcs.find((x) => x.arc === a.name);
    if (r && a._row) await writeRows(`Arcs!${first}${a._row}:${last}${a._row}`, [[String(r.links), String(r.clicks), r.last_link]]);
  }
}

// Adds this issue's row to the Pilot tab (the editor fills in his minutes), unless it is already there.
async function logPilot(rows, edition) {
  if (rows.some((r) => r.issue_date === edition.date)) return;
  await appendRows("Pilot", [toRow("Pilot", { issue_date: edition.date, issue: edition.issue })]);
}

async function markUsed(manual, date) {
  const col = columnOf("Inbox", "status");
  for (const r of manual.usedRows) await writeRows(`Inbox!${col}${r._row}`, [[usedMark(date)]]);
  for (const r of manual.deskRows) {
    await writeRows(`Desk!${columnOf("Desk", "issue_date")}${r._row}`, [[date]]);
    await writeRows(`Desk!${columnOf("Desk", "status")}${r._row}`, [[usedMark(date)]]);
  }
}

async function writeReport() {
  report.finished = new Date().toISOString();
  report.estimatedCostUsd = Number(
    report.usage
      .reduce((sum, u) => {
        const [i, o] = PRICES[u.model] || PRICES["claude-opus-5-5"];
        return sum + ((u.input_tokens || 0) * i + (u.output_tokens || 0) * o) / 1e6;
      }, 0)
      .toFixed(4),
  );
  const dir = dryRun ? outDir : path.join(root, "reports");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "last-run.json"), JSON.stringify(report, null, 2) + "\n");
}

main()
  .then(async () => {
    await writeReport();
    console.log(`Issue ${report.issue} (${report.date}): ${report.candidates} candidates, ${report.links} links ${JSON.stringify(report.picks)}, est. $${report.estimatedCostUsd}`);
    for (const w of report.warnings) console.log(`WARNING: ${w}`);
  })
  .catch(async (err) => {
    report.fatal = String(err.stack || err);
    await writeReport().catch(() => {});
    console.error(`FAILED: ${err.message}`);
    process.exit(1);
  });
