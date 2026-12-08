// Issue reminders: a push notification to each reader who turned them on, once the day's issue is live.
// Subscriptions live in the Sheet's Push tab (one row per phone). The editor can set a row's status to "off".
// Needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in Vercel (a key pair only this site uses to sign its notifications).

const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export const dubaiDate = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(now);

// The Push tab row for a subscription the page sends, or null if it is not a usable one.
export function subscriptionRow(body, now = new Date()) {
  const sub = body?.subscription || {};
  const endpoint = clip(sub.endpoint, 1000);
  const p256dh = clip(sub.keys?.p256dh, 200);
  const auth = clip(sub.keys?.auth, 100);
  if (!/^https:\/\//.test(endpoint) || !/^[A-Za-z0-9_-]+=*$/.test(p256dh) || !/^[A-Za-z0-9_-]+=*$/.test(auth)) return null;
  return {
    created: now.toISOString(),
    reader: clip(body.r, 24).toLowerCase().replace(/[^a-z0-9-]/g, "") || "unknown",
    endpoint,
    p256dh,
    auth,
    status: "on",
    last_sent: "",
    error: "",
  };
}

// Today's issue if it is live: dated today in Dubai and past its publish time. Otherwise null.
export function liveIssue(index, now = new Date()) {
  const today = dubaiDate(now);
  const e = (index?.editions || []).find((x) => x.date === today);
  if (!e) return null;
  if (e.publish_at && Date.parse(e.publish_at) > now.getTime()) return null;
  return e;
}

// The rows to notify for an issue: switched on and not yet told about this issue. `only` limits it to one reader.
export function dueRows(rows, date, only = "") {
  return (rows || []).filter(
    (r) => r.endpoint && !/^(off|gone)$/i.test(r.status || "") && r.last_sent !== date && (!only || r.reader === only),
  );
}

export function message(issue, reader) {
  return {
    title: "The Daily TL;DR",
    body: issue.issue ? `Issue ${issue.issue} is out. Tap to read.` : "A new issue is out. Tap to read.",
    url: reader && reader !== "unknown" ? `/?r=${encodeURIComponent(reader)}` : "/",
  };
}

// Sends one notification per due row with send(subscription, payloadText) and returns the Sheet updates:
// [{row, last_sent, status, error}]. A phone that has turned reminders off answers 404 or 410: marked "gone".
export async function notify(rows, issue, send) {
  const updates = [];
  for (const r of rows) {
    const sub = { endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } };
    try {
      await send(sub, JSON.stringify(message(issue, r.reader)));
      updates.push({ row: r._row, last_sent: issue.date, status: r.status || "on", error: "" });
    } catch (err) {
      const code = err?.statusCode;
      if (code === 404 || code === 410) updates.push({ row: r._row, last_sent: r.last_sent || "", status: "gone", error: `${code} reminders turned off on the phone` });
      else updates.push({ row: r._row, last_sent: r.last_sent || "", status: r.status || "on", error: clip(`${code || ""} ${err?.message || err}`, 200) });
    }
  }
  return updates;
}
