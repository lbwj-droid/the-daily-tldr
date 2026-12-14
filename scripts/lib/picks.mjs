// Checks Claude's picks against the issue's rules: known items only, no paywalls or Shorts, the Hindi cap, the
// independent-path cap, each section's maximum and the issue's link budget.
// extraMax: picks Claude marks `extra` (a story readers must not miss) may run beyond the section maximum and the
// budget, up to this many per issue. The Hindi and independent-path caps still apply to them.
// firstPlaces: sections that take their first place, in this order, before any section takes a second (Lester, 14 Dec
// 2026: World keeps one place, so a tight issue drops India's second pick instead of leaving World empty). The build
// passes only the sections with no link in the issue yet; one the editor or a primer already fills follows the
// listed order.
import { matchArc } from "./arcs.mjs";

export function validatePicks(selection, byCid, settings, caps, budget, needLead, arcs = [], extraMax = 0, firstPlaces = []) {
  const used = new Set();
  const out = [];
  let independent = 0;
  let hindi = 0;
  let extras = 0;
  const take = (p, isLead) => {
    const item = byCid.get(p.item_id);
    if (!item || used.has(item.cid) || item.paywalled || item.isShort) return false;
    const section = caps.find((s) => s.key === p.section);
    if (!section && !isLead) return false;
    if (item.focusOnly && !section?.focus) return false;
    if (item.hindi && hindi >= settings.hindiMax) return false;
    // Focus briefs may let single-source items in, so the cap on that path applies to regular sections only.
    if (!isLead && p.path === "independent" && !section.focus && independent >= settings.independentPathMax) return false;
    const rank = out.filter((o) => !o.isLead && o.section === p.section).length + 1;
    const regular = out.filter((o) => !o.isLead && !o.extra).length;
    const full = !isLead && (rank > section.max || regular >= budget);
    const extra = full && p.extra === true && extras < extraMax;
    if (full && !extra) return false;
    if (!isLead && p.path === "independent" && !section.focus) independent++;
    if (item.hindi) hindi++;
    if (extra) extras++;
    used.add(item.cid);
    out.push({ ...item, section: p.section, rank: isLead ? 0 : rank, isLead, helpline: p.helpline, story: p.story, path: p.path, arc: matchArc(p.arc, arcs) || undefined, extra: extra || undefined });
    return true;
  };
  if (needLead && selection.lead) take(selection.lead, true);
  // Sections fill in their listed order (India before World), so a tight budget squeezes the later sections first.
  // Extra picks are considered last, so they never take a regular place.
  const order = (p) => caps.findIndex((s) => s.key === p.section) + (p.extra ? 100 : 0);
  const sorted = [...(selection.picks || [])].sort((a, b) => order(a) - order(b));
  // First places, in firstPlaces order: each named section's best valid regular pick goes ahead of every second pick.
  const taken = new Set();
  for (const key of firstPlaces.filter((k) => caps.some((c) => c.key === k))) {
    const p = sorted.find((x) => x.section === key && !x.extra && take(x, false));
    if (p) taken.add(p);
  }
  for (const p of sorted) if (!taken.has(p)) take(p, false);
  return out;
}
