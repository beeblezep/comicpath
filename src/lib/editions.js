/* ============================================================
   ComicPath — collected editions that contain each other: a
   volume inside an omnibus, or two volumes and the collection
   that combines them. Only one edition of the same issues is read.
   ============================================================ */

import { CATEGORIES } from './model.js';

// More issues than this in one range is a typo, not a run.
const MAX_RANGE = 500;

// "Batman #635-641, #645-650; Batman Annual #25" → batman#635 … batmanannual#25.
// A run with no series name ("#645-650") belongs to the series before it.
export function issueSet(node) {
  const text = [node.issues, ...(node.collects || []).map((c) => c.issues)].filter(Boolean).join(', ');
  const set = new Set();
  let series = '';
  for (const part of text.split(/[,;]|\band\b/i)) {
    const m = /^(.*?)#\s*(\d+(?:\.\d+)?)(?:\s*[-–]\s*#?\s*(\d+))?/.exec(part.trim());
    if (!m) continue;
    const name = m[1].toLowerCase().replace(/[^a-z0-9]/g, '');
    if (name) series = name;
    if (!series) continue;
    const first = Number(m[2]);
    const last = m[3] ? Number(m[3]) : first;
    if (!Number.isInteger(first) || last < first || last - first > MAX_RANGE) {
      set.add(`${series}#${m[2]}`);
      continue;
    }
    for (let i = first; i <= last; i++) set.add(`${series}#${i}`);
  }
  return set;
}

function within(a, b) {
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

const rank = (n) => CATEGORIES.indexOf(n.category);

// Which of two editions with the same issues, or one inside the other, stays:
// a title already on the map, then a seed, then the bigger one, then the
// higher category, then the one listed first. null keeps both.
function loserOf(part, whole, sizes, fixed, order) {
  const pick = (loseWhole) => (loseWhole ? whole : part);
  if (fixed.has(part.id) || fixed.has(whole.id)) return fixed.has(part.id) && fixed.has(whole.id) ? null : pick(fixed.has(part.id));
  if (part.isSeed || whole.isSeed) return part.isSeed && whole.isSeed ? null : pick(part.isSeed);
  if (sizes.get(whole.id) > sizes.get(part.id)) return part;
  if (rank(part) !== rank(whole)) return pick(rank(part) < rank(whole));
  return pick(order.get(part.id) < order.get(whole.id));
}

/**
 * Finds editions another edition makes redundant. Returns a map from each
 * redundant title's id to the id of the edition read instead. Titles in
 * fixed (already on the map) are never replaced.
 */
export function collectedEditions(nodes, fixed = new Set()) {
  const sets = new Map();
  for (const n of nodes) {
    if (n.anchor) continue;
    const s = issueSet(n);
    if (s.size > 0) sets.set(n.id, s);
  }
  const sizes = new Map([...sets].map(([id, s]) => [id, s.size]));
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  const list = nodes.filter((n) => sets.has(n.id));
  const into = new Map();
  for (const a of list) {
    for (const b of list) {
      if (a === b || into.has(a.id) || into.has(b.id)) continue;
      // Each equal pair is seen twice; the first time decides it.
      if (sizes.get(a.id) > sizes.get(b.id) || !within(sets.get(a.id), sets.get(b.id))) continue;
      const loser = loserOf(a, b, sizes, fixed, order);
      if (loser) into.set(loser.id, loser === a ? b.id : a.id);
    }
  }
  // Vol. 1 → the collection → the omnibus: point each straight at the last.
  const resolve = (id) => (into.has(id) ? resolve(into.get(id)) : id);
  return new Map([...into.keys()].map((id) => [id, resolve(id)]));
}

/**
 * Removes the redundant titles and records each on the edition read instead,
 * which takes the highest category and every seed of the titles it stands for.
 * Returns the nodes left and a dropped entry per title removed.
 */
export function foldEditions(nodes, into) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const dropped = [];
  const out = [];
  for (const n of nodes) {
    if (into.has(n.id)) {
      dropped.push({ kind: 'title', text: n.title, reason: `Its issues are all in "${byId.get(into.get(n.id)).title}", which is on the map instead` });
      continue;
    }
    const folded = nodes.filter((o) => into.get(o.id) === n.id);
    if (folded.length === 0) {
      out.push(n);
      continue;
    }
    const sizes = issueSet(n).size;
    const editions = folded.map((o) => ({ title: o.title, issues: o.issues, relation: issueSet(o).size <= sizes ? 'part' : 'whole' }));
    const top = [n, ...folded].reduce((best, o) => (rank(o) >= 0 && rank(o) < rank(best) ? o : best), n);
    out.push({
      ...n,
      category: top.category,
      seedIds: [...new Set([...(n.seedIds || []), ...folded.flatMap((o) => o.seedIds || [])])],
      editions: [...(n.editions || []), ...editions],
      trace: {
        ...n.trace,
        editions: [...(n.trace?.editions || []), ...folded.map((o) => o.title)],
        ...(top !== n ? { raisedByEdition: { from: n.category, to: top.category, title: top.title } } : {}),
      },
    });
  }
  return { nodes: out, dropped };
}
