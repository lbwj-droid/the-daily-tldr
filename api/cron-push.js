// GET /api/cron-push: sends the issue reminder to every phone in the Push tab that turned reminders on, once today's
// issue is live. Called by Vercel Cron at 07:31 Dubai on Monday and Friday, and by the Issue workflow after a build
// that finishes after 07:30. Safe to call at any time: it sends nothing unless today's issue is live, and each phone
// gets each issue once (Push tab last_sent).
// ?test=<editor> (an editorReaders name, e.g. lester) sends to the editor's own phones only, for the latest issue,
// even if they already had it. Readers' phones never get a test.
import webpush from "web-push";
import { sheetsConfigured, readRows, writeRows } from "../lib/sheets.mjs";
import { liveIssue, dueRows, notify, dubaiDate } from "../lib/push.mjs";

export default async function handler(req, res) {
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv } = process.env;
  if (!pub || !priv) return res.status(500).json({ sent: 0, reason: "VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY is not set in Vercel" });
  if (!sheetsConfigured()) return res.status(500).json({ sent: 0, reason: "the Google Sheet is not configured" });
  const test = String(req.query?.test || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24);

  // The live site's own index, so the reminder only goes out for an issue readers can actually open.
  const site = process.env.SITE_URL || "https://the-daily-tldr.vercel.app";
  const index = await fetch(`${site}/data/index.json`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  if (!index) return res.status(502).json({ sent: 0, reason: "could not read /data/index.json" });
  if (test && !(index.editorReaders || []).includes(test)) return res.status(403).json({ sent: 0, reason: "tests go to the editor's phones only" });
  const issue = test ? index.editions?.[0] : liveIssue(index);
  if (!issue) return res.status(200).json({ sent: 0, reason: `no live issue for ${dubaiDate()} yet` });

  let rows;
  try {
    rows = await readRows("Push");
  } catch {
    return res.status(200).json({ sent: 0, reason: "no Push tab yet: nobody has turned reminders on" });
  }
  const due = test ? dueRows(rows.map((r) => ({ ...r, last_sent: "" })), issue.date, test) : dueRows(rows, issue.date);

  webpush.setVapidDetails(site, pub, priv);
  const updates = await notify(due, issue, (sub, payload) => webpush.sendNotification(sub, payload, { TTL: 12 * 3600 }));
  for (const u of updates) await writeRows(`Push!F${u.row}:H${u.row}`, [[u.status, u.last_sent, u.error]]);
  const sent = updates.filter((u) => !u.error).length;
  return res.status(200).json({ sent, failed: updates.length - sent, issue: issue.issue, date: issue.date });
}
