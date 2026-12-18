// "Notes from the news desk": which Desk rows show for an issue. Shared by the build (scripts/build-edition.mjs) and
// the live Sheet edits (api/overrides.js), so both pick the same notes.
//
// A row shows only when its issue_date is the issue's date and it has a teaser or a link. A row with no date never
// shows, on the current issue or any later one (Lester, 18 Dec 2026: an undated note written after issue 15 was out
// showed on issue 15 and again on issue 16). Status "hide" keeps any row off the page. Sheet order, at most DESK_MAX.

export const DESK_MAX = 3;

const clean = (v) => String(v ?? "").trim();

export function deskRowsFor(rows, date, max = DESK_MAX) {
  return (rows || [])
    .filter((r) => {
      if (clean(r.status).toLowerCase() === "hide") return false;
      return clean(r.issue_date) === date && (clean(r.teaser) || /^https?:\/\//.test(clean(r.url)));
    })
    .slice(0, max);
}

// What the page needs from a row.
export function deskNote(r) {
  return { teaser: clean(r.teaser), url: clean(r.url) || undefined, note: clean(r.note) || undefined };
}

// Rows with a teaser or link but no issue_date: never shown, named in the run report so a forgotten date is visible.
export function undatedDeskRows(rows) {
  return (rows || []).filter((r) => {
    if (clean(r.issue_date) || clean(r.status)) return false;
    return clean(r.teaser) || /^https?:\/\//.test(clean(r.url));
  });
}
