// GET  /api/push  -> {publicKey}: the key the page needs to turn reminders on.
// POST /api/push  {r, subscription}: stores a phone's reminder subscription in the Push tab (one row per phone).
import { sheetsConfigured, readRows, appendRows, writeRows, ensureTabs, toRow, TABS } from "../lib/sheets.mjs";
import { subscriptionRow } from "../lib/push.mjs";

export default async function handler(req, res) {
  const publicKey = process.env.VAPID_PUBLIC_KEY || "";
  if (req.method === "GET") return res.status(200).json({ publicKey });
  if (req.method !== "POST") return res.status(405).end();
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ ok: false });
    }
  }
  const row = subscriptionRow(body);
  if (!row || !publicKey) return res.status(400).json({ ok: false });
  if (!sheetsConfigured()) return res.status(200).json({ ok: true, stored: false });
  try {
    await ensureTabs({ Push: TABS.Push });
    const rows = await readRows("Push");
    const have = rows.find((r) => r.endpoint === row.endpoint);
    if (!have) await appendRows("Push", [toRow("Push", row)]);
    else if (have.reader !== row.reader || /^gone$/i.test(have.status)) {
      // Same phone again: keep the editor's "off" and the send log; update the reader and revive a "gone" row.
      const status = /^off$/i.test(have.status) ? have.status : "on";
      await writeRows(`Push!B${have._row}`, [[row.reader]]);
      await writeRows(`Push!F${have._row}`, [[status]]);
    }
  } catch (err) {
    console.error(err);
    return res.status(502).json({ ok: false });
  }
  return res.status(200).json({ ok: true, stored: true });
}
