// "Notes from the news desk": which Desk rows show for an issue. Shared by the build (scripts/build-edition.mjs) and
// the live Sheet edits (api/overrides.js), so both pick the same notes.
//
// A row shows when it is dated for the issue, or undated with a blank status (the next issue's notes), and has a
// teaser or a link. Status "hide" keeps any row off the page. Rows show in Sheet order, at most DESK_MAX.

export const DESK_MAX = 3;

const clean = (v) => String(v ?? "").trim();

export function deskRowsFor(rows, date, max = DESK_MAX) {
  return (rows || [])
    .filter((r) => {
      const status = clean(r.status).toLowerCase();
      if (status === "hide") return false;
      const due = clean(r.issue_date) === date || (!clean(r.issue_date) && !status);
      return due && (clean(r.teaser) || /^https?:\/\//.test(clean(r.url)));
    })
    .slice(0, max);
}

// What the page needs from a row.
export function deskNote(r) {
  return { teaser: clean(r.teaser), url: clean(r.url) || undefined, note: clean(r.note) || undefined };
}
