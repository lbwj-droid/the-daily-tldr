// Minimal Google Sheets REST client shared by the daily job and the Vercel functions.
// Needs two environment variables: SHEET_ID (from the sheet's URL) and GOOGLE_SA_KEY
// (the service account's JSON key, pasted raw or base64-encoded).
import { JWT } from "google-auth-library";

const API = "https://sheets.googleapis.com/v4/spreadsheets";

export const TABS = {
  // One row per link in recent issues. Edit my_headline, status (hide, lead, pin), section, rank, important, for.
  // arc: the story arc the link belongs to (blank = none); editable live. note: the editor's optional reason for an
  // edit ("already sent on WhatsApp"), read by the next builds as feedback.
  Today: ["date", "id", "section", "rank", "source", "url", "original_headline", "ai_headline", "my_headline", "status", "important", "for", "thumbnail", "arc", "note"],
  // Links the editor drops in for the next issue. Blank issue_date = next issue; blank section = Editor's Picks.
  // thumbnail: an image link (a Drive share link from the uploads folder works).
  // arc: optional story arc for the link (blank = Claude tags it).
  Inbox: ["issue_date", "section", "url", "my_headline", "important", "for", "subscriber", "status", "thumbnail", "arc"],
  // "Notes from the news desk": one row per issue; blank issue_date = next issue.
  // note: an optional explanatory line shown under the teaser. why: the editor's reason, never shown; read as feedback.
  Desk: ["issue_date", "teaser", "url", "status", "note", "why"],
  Style: ["date", "id", "original_headline", "ai_headline", "my_headline"],
  Clicks: ["timestamp", "reader", "date", "section", "headline", "url"],
  // The master list of sources. The editor fills name to notes; each build writes last_checked, items and error.
  Sources: ["name", "link", "role", "language", "tag", "status", "notes", "last_checked", "items", "error"],
  // Story arcs: the running storylines every link is attached to. The editor fills arc to notes; each build writes
  // links, clicks and last_link (counted over the last recap period of issues).
  // primer, primer_headline: an approved explainer for the arc; shown as "Start here" in the first issue that has it,
  // then behind the arc label.
  // so_far_draft: at each recap, Claude's proposed update of so_far for the arcs with links in the period. Never shown
  // to readers; the editor copies it into so_far if he agrees.
  Arcs: ["arc", "side", "status", "so_far", "notes", "links", "clicks", "last_link", "primer", "primer_headline", "so_far_draft"],
  // Readers' questions from the "?" button under each link (api/question.js). The editor uses status (answered).
  Questions: ["timestamp", "reader", "date", "section", "headline", "url", "question", "status"],
  // Issue reminders: one row per phone that turned them on (api/push.js). The sender (api/cron-push.js) writes
  // last_sent and error; status "off" (typed by the editor) stops a row, "gone" means the phone turned them off.
  Push: ["created", "reader", "endpoint", "p256dh", "auth", "status", "last_sent", "error"],
  // Pilot log: one row per issue, added by the build; the editor fills minutes (his curation time) and notes.
  Pilot: ["issue_date", "issue", "minutes", "notes"],
};

export function sheetsConfigured() {
  return Boolean(process.env.SHEET_ID && process.env.GOOGLE_SA_KEY);
}

function parseKey(raw) {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const key = JSON.parse(text);
  return { email: key.client_email, key: key.private_key };
}

let cachedJwt;
export async function authHeader() {
  // Tests talk to a fake Sheet and skip Google sign-in.
  if (process.env.SHEETS_TEST_TOKEN) return { Authorization: `Bearer ${process.env.SHEETS_TEST_TOKEN}` };
  if (!cachedJwt) {
    const { email, key } = parseKey(process.env.GOOGLE_SA_KEY);
    cachedJwt = new JWT({ email, key, scopes: ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/drive.readonly"] });
  }
  const { token } = await cachedJwt.getAccessToken();
  return { Authorization: `Bearer ${token}` };
}

async function call(path, { method = "GET", body } = {}) {
  const res = await fetch(`${API}/${process.env.SHEET_ID}${path}`, {
    method,
    headers: { ...(await authHeader()), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Sheets ${method} ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

const enc = (range) => encodeURIComponent(range);

// Creates any missing tabs and writes their header rows.
export async function ensureTabs(tabs = TABS) {
  const meta = await call("?fields=sheets.properties.title");
  const have = new Set(meta.sheets.map((s) => s.properties.title));
  const missing = Object.keys(tabs).filter((t) => !have.has(t));
  if (missing.length) {
    await call(":batchUpdate", {
      method: "POST",
      body: { requests: missing.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })) },
    });
  }
  for (const t of missing) await writeRows(`${t}!A1`, [tabs[t]]);
}

const DATE_COLUMNS = new Set(["date", "issue_date"]);

// Cells come back unformatted, so a date the Sheet has turned into a real date cell (shown as 25/10/2026, say)
// arrives as a day number and is converted back to YYYY-MM-DD. Header names are trimmed and lower-cased.
// A blank heading in row 1 (deleted by accident, say) falls back to that column's standard name for the tab,
// so one lost heading cannot silently switch off a whole column.
export function normaliseRows(values, tab) {
  const [header = [], ...rows] = values || [];
  const width = Math.max(header.length, ...rows.map((r) => r.length), 0);
  const named = header.map((h) => String(h ?? "").trim().toLowerCase());
  const standard = TABS[tab] || [];
  const keys = Array.from({ length: width }, (_, i) => named[i] || (standard[i] && !named.includes(standard[i]) ? standard[i] : `column_${i + 1}`));
  const cell = (key, v) => {
    if (v === undefined || v === null) return "";
    if (DATE_COLUMNS.has(key) && typeof v === "number") return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400e3).toISOString().slice(0, 10);
    return String(v).trim();
  };
  // _row is the sheet row number, so a row can be updated in place later.
  return rows.map((r, n) => ({ ...Object.fromEntries(keys.map((k, i) => [k, cell(k, r[i])])), _row: n + 2 }));
}

export async function readRows(tab) {
  const data = await call(`/values/${enc(`${tab}!A1:Z`)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  return normaliseRows(data.values, tab);
}

export async function writeRows(range, rows) {
  return call(`/values/${enc(range)}?valueInputOption=RAW`, { method: "PUT", body: { values: rows } });
}

export async function clearTab(tab) {
  return call(`/values/${enc(`${tab}!A2:Z`)}:clear`, { method: "POST", body: {} });
}

export async function appendRows(tab, rows) {
  return call(`/values/${enc(`${tab}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    body: { values: rows },
  });
}

export function toRow(tab, obj) {
  return TABS[tab].map((h) => (obj[h] ?? "").toString());
}

// Adds a dropdown (a warning, not a hard rule) to whole columns of a tab: { header: [allowed values] }.
export async function setDropdowns(tab, columns) {
  const meta = await call("?fields=sheets.properties(title,sheetId)");
  const sheetId = meta.sheets.find((s) => s.properties.title === tab)?.properties.sheetId;
  if (sheetId == null) return;
  const requests = Object.entries(columns).map(([header, values]) => {
    const col = TABS[tab].indexOf(header);
    return {
      setDataValidation: {
        range: { sheetId, startRowIndex: 1, startColumnIndex: col, endColumnIndex: col + 1 },
        rule: { condition: { type: "ONE_OF_LIST", values: values.map((v) => ({ userEnteredValue: v })) }, showCustomUi: true, strict: false },
      },
    };
  });
  await call(":batchUpdate", { method: "POST", body: { requests } });
}

// Column letter for a header in a tab, for single-cell updates.
export function columnOf(tab, header) {
  const i = TABS[tab].indexOf(header);
  if (i < 0) throw new Error(`${tab} has no column ${header}`);
  return String.fromCharCode(65 + i);
}
