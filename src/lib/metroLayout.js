/* ============================================================
   Metro layout — a deterministic grid for the map.
   - One region per seed, left to right; titles shared by two
     seeds sit in a crossover region between them.
   - In each region, the titles on its reading path zigzag down it:
     left to right, then right to left on the next row, so earlier
     titles sit higher. A second path's titles in the same region
     follow on below the first's.
   - Other titles sit in a row just under the title they link to,
     or just over it when they are read before it (e.g. a prequel),
     never where the path turns down to its next row. A title read
     before the one it links to is never to its right, and one read
     after is never to its left, so arrows don't point backwards.
   - The titles an expansion added sit as one block by the title
     that was expanded, in the order the path reads them, inside a
     tray naming it; titles linked to nothing drawn go last.
   - Path lines join card centres and bend around any card in the
     way (e.g. a skipped title), as bypass() does in the reference.
   ============================================================ */

import { readingOrder } from './model.js';

export const CARD_W = 184;
export const CARD_H = 72;
const COL_W = CARD_W + 136;
const ROW_H = CARD_H + 80;
const PAD = 40;
const LABEL_H = 32;
const GROUP_GAP = 56;
const TOP = 96;
const PATH_COLS = 3;
// Spacing of connectors sharing a card's side, and the most of that side they may span.
const PORT_GAP_X = 28;
const PORT_GAP_Y = 16;
const PORT_SPAN = 0.6;

// Region keys in left-to-right order: seed 1, crossovers of 1 & 2, seed 2, …
function groupKeyOf(node, seedIndex) {
  const idx = (node.seedIds || []).map((id) => seedIndex.get(id)).filter((i) => i !== undefined).sort((a, b) => a - b);
  if (idx.length <= 1) return `s${idx[0] ?? 0}`;
  return `x${idx[0]}`;
}

function groupRank(key) {
  const i = Number(key.slice(1));
  return key[0] === 's' ? i * 2 : i * 2 + 1;
}

// Grid rows: band r holds path row r at level 0; rows under it have levels
// 1, 2, … and rows over it -1, -2, …, so a band grows as deep as it needs.
// A row's number sorts by band, then level.
const LEVELS = 100;
const rowOf = (band, level) => band * LEVELS + LEVELS / 2 + level;
const bandOf = (row) => Math.floor(row / LEVELS);
const levelOf = (row) => row - bandOf(row) * LEVELS - LEVELS / 2;
// How wide an expansion's block of titles is before it wraps to another
// row: 2 columns, or 3 once it has more titles than 3 rows of 2 hold.
const familyCols = (n) => Math.min(n, n > 6 ? 3 : 2);
// Room around a block's cards for its tray, and the tray's label under them.
const TRAY_PAD = 14;
export const TRAY_LABEL_H = 22;

/**
 * nodes: the titles to draw; edges: connectors between them; paths: the
 * main lines (ids may include titles that aren't drawn). fullPaths: every
 * path's ids including add-ons, in reading order: an expansion's titles read
 * straight after (or before) the title expanded sit in a tray by it in that
 * order, and any read elsewhere on the path sit by the titles read just
 * before and after them.
 * Returns { pos: Map(id → {x, y}) top-left of each card, regions, families,
 * placements, width, height }. families: each expanded title whose added
 * titles sit as a block by it, as { parentId, ids, dir, x, y, w, h } of the
 * tray around them; dir is 'under' or 'over' the expanded title, and the
 * tray's label is on the side away from it. placements: Map(id → why it sits
 * where it does), for the debug report: { kind: 'line', step }, { kind:
 * 'block', parentId, index, size, dir, moved }, { kind: 'between', parentId,
 * prevId, nextId }, { kind: 'by', linkedId, beside, over, noRoomIn }, or
 * { kind: 'loose', linked }.
 */
export function computeMetroLayout(nodes, edges, paths, seeds, { fullPaths = [] } = {}) {
  const seedIndex = new Map((seeds || []).map((s, i) => [s.id, i]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const neighbours = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    neighbours.get(e.source)?.push(e.target);
    neighbours.get(e.target)?.push(e.source);
  }
  // Titles every edge leads out of: read before all they link to.
  const readFirst = new Set(nodes.map((n) => n.id).filter((id) => neighbours.get(id).length > 0
    && edges.every((e) => e.target !== id)));
  const pathLists = paths.map((p) => p.nodeIds.filter((id) => byId.has(id)));
  const pathOrder = fullPaths.flat();
  const pathRank = new Map();
  pathOrder.forEach((id, i) => { if (!pathRank.has(id)) pathRank.set(id, i); });
  const drawnLists = fullPaths.map((l) => l.filter((id) => byId.has(id)));

  const groups = new Map();
  const order = readingOrder(nodes.map((n) => n.id), nodes, edges, pathLists);
  for (const id of order) {
    const key = groupKeyOf(byId.get(id), seedIndex);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }

  const pos = new Map();
  const regions = [];
  const families = [];
  const placements = new Map();
  let x0 = PAD;
  let height = 0;

  for (const key of [...groups.keys()].sort((a, b) => groupRank(a) - groupRank(b))) {
    const ids = groups.get(key);
    const inGroup = new Set(ids);
    const line = [...new Set(pathLists.flat().filter((id) => inGroup.has(id)))];
    const onLine = new Set(line);
    const cols = Math.max(1, Math.min(PATH_COLS, line.length));
    const pathRows = Math.max(1, Math.ceil(line.length / cols));
    const cell = new Map(); // `${col},${row}` → id, or '' for a cell a block keeps empty
    const at = new Map(); // id → { col, row }
    const place = (id, col, row, why) => {
      cell.set(`${col},${row}`, id);
      at.set(id, { col, row });
      placements.set(id, why);
    };
    const turnCol = (r) => (r % 2 === 0 ? cols - 1 : 0); // where path row r turns down
    // The path runs down through every row between two path rows at the turn.
    const blocked = (col, row) => {
      const band = bandOf(row);
      const level = levelOf(row);
      if (level > 0) return band + 1 < pathRows && col === turnCol(band);
      return level < 0 && band > 0 && col === turnCol(band - 1);
    };
    const free = (col, row) => !cell.has(`${col},${row}`) && !blocked(col, row);
    // The free cell in a row nearest a column, away from where the path turns.
    // side -1 looks only at that column and left of it, +1 only right of it,
    // so a connector never runs right to left against reading order; 0 either
    // way. Columns left of 0 are fine: empty columns are dropped below.
    const placeNear = (id, col, row, side, why) => {
      for (let d = 0; ; d++) {
        // Of two cells as near, the one inside the path's columns.
        let cands = d === 0 ? [col] : col - d >= 0 && col - d < cols ? [col - d, col + d] : [col + d, col - d];
        if (side < 0) cands = d === 0 ? [col] : [col - d];
        if (side > 0) cands = d === 0 ? [col] : [col + d];
        for (const c of cands) {
          if (free(c, row)) { place(id, c, row, why); return; }
        }
      }
    };
    // Next to the first placed title it links to: beside it if that title is
    // off the path, else in the row under it (or over it, for a lead-in).
    // A title read before the one it links to never sits to its right, and
    // one read after never sits to its left.
    const placeBy = (id, over, noRoomIn = null) => {
      const linkedId = neighbours.get(id).filter((nid) => at.has(nid))
        .sort((a, b) => at.get(a).row - at.get(b).row || at.get(a).col - at.get(b).col)[0];
      const linked = at.get(linkedId);
      const before = over || edges.some((e) => e.source === id && e.target === linkedId);
      const side = before ? -1 : 1;
      const beside = levelOf(linked.row) !== 0;
      const why = { kind: 'by', linkedId, beside, over, noRoomIn };
      if (beside) { placeNear(id, linked.col + side, linked.row, side, why); return; }
      placeNear(id, linked.col, linked.row + (over ? -1 : 1), side, why);
    };

    // An expansion's titles read straight after the title it expanded (or
    // straight before it) hang off that title as one block by it, rather than
    // each finding its own cell along a row. Those the path reads elsewhere,
    // only loosely tied to it, sit by the titles read around them. Titles on
    // the path line keep their place on it.
    const expandedFrom = new Map();
    for (const id of ids) {
      if (onLine.has(id)) continue;
      const parent = (byId.get(id).fromIds || []).find((pid) => pid !== id && inGroup.has(pid));
      if (parent) expandedFrom.set(id, parent);
    }
    // Read next to the title expanded: nothing but that expansion's titles
    // between them on a path. A title on no path has no order to keep.
    const readNextTo = (id, pid) => {
      const lists = drawnLists.filter((l) => l.includes(id));
      if (lists.length === 0) return true;
      return lists.some((l) => {
        const [i, j] = [l.indexOf(id), l.indexOf(pid)];
        if (j < 0) return false;
        return l.slice(Math.min(i, j) + 1, Math.max(i, j)).every((x) => expandedFrom.get(x) === pid);
      });
    };
    const parentOf = new Map();
    const elsewhere = [];
    for (const [id, pid] of expandedFrom) {
      if (readNextTo(id, pid)) parentOf.set(id, pid);
      else elsewhere.push(id);
    }
    const rank = (id) => pathRank.get(id) ?? pathOrder.length + ids.indexOf(id);
    // A block sits under the title, or over it when every title in it is read
    // before it; under or over an off-path title it keeps going away from
    // the path. It starts in the title's column and runs in reading order,
    // familyCols wide, at the nearest place it fits whole.
    const placeFamily = (pid) => {
      const kids = ids.filter((id) => parentOf.get(id) === pid && !at.has(id)).sort((a, b) => rank(a) - rank(b));
      if (kids.length === 0) return;
      const p = at.get(pid);
      const before = kids.every((id) => edges.some((e) => e.source === id && e.target === pid));
      const level = levelOf(p.row);
      const vdir = level !== 0 ? Math.sign(level) : before ? -1 : 1;
      const side = before ? -1 : 1;
      // Read before: the last read goes nearest the title.
      if (before) kids.reverse();
      const w = familyCols(kids.length);
      const h = Math.ceil(kids.length / w);
      const cellsAt = (col0, row0) => Array.from({ length: w * h }, (_, i) => ({
        col: col0 + side * (i % w), row: row0 + vdir * Math.floor(i / w),
      }));
      const fits = (cells) => cells.every(({ col, row }) => free(col, row)
        && bandOf(row) === bandOf(p.row) && Math.sign(levelOf(row)) === vdir);
      let cells = null;
      let moved = false;
      for (let t = 0; !cells && t < 60; t++) {
        for (let dl = 0; dl <= t && !cells; dl++) {
          const tried = cellsAt(p.col + side * (t - dl), p.row + vdir * (1 + dl));
          if (fits(tried)) { cells = tried; moved = t > 0; }
        }
      }
      const dir = vdir < 0 ? 'over' : 'under';
      if (!cells) {
        for (const id of kids) placeBy(id, before, pid);
      } else {
        kids.forEach((id, i) => place(id, cells[i].col, cells[i].row, {
          kind: 'block', parentId: pid, index: before ? kids.length - 1 - i : i, size: kids.length, dir, moved,
        }));
        for (const c of cells.slice(kids.length)) cell.set(`${c.col},${c.row}`, '');
        families.push({ parentId: pid, ids: kids, dir, cells, key });
      }
      for (const id of kids) placeFamily(id);
    };

    line.forEach((id, i) => {
      const r = Math.floor(i / cols);
      place(id, r % 2 === 0 ? i % cols : cols - 1 - (i % cols), rowOf(r, 0), { kind: 'line', step: i + 1 });
    });
    for (const id of line) placeFamily(id);

    // A title read before everything it links to (e.g. a prequel) sits over
    // them once the rest are placed. Titles linked to nothing drawn go last,
    // at the bottom of the region, so they don't take the cells by the
    // titles others link to.
    const linkedHere = (id) => neighbours.get(id).some((nid) => inGroup.has(nid));
    const nextToPlaced = (id) => neighbours.get(id).some((nid) => at.has(nid));
    const rest = ids.filter((id) => !at.has(id) && !parentOf.has(id) && !elsewhere.includes(id) && linkedHere(id));
    const leadsIn = rest.filter((id) => readFirst.has(id));
    // A title linked only to one placed after it waits for it.
    const placeLinked = () => {
      for (let progress = true; progress;) {
        progress = false;
        for (const id of rest) {
          if (at.has(id) || readFirst.has(id) || !nextToPlaced(id)) continue;
          placeBy(id, false);
          placeFamily(id);
          progress = true;
        }
      }
    };
    placeLinked();
    // Latest first, so a chain of these runs leftwards in reading order.
    for (const id of leadsIn.reverse()) {
      if (!nextToPlaced(id)) continue;
      placeBy(id, true);
      placeFamily(id);
    }

    // An expansion's title the path reads elsewhere sits between the titles
    // read just before and after it: in the row of whichever of them is off
    // the line (the row under the earlier one if both are on it), as near
    // the columns between them as is free, else a row further out.
    const placeBetween = (id) => {
      const list = drawnLists.find((l) => l.includes(id));
      const i = list.indexOf(id);
      const here = (x) => at.has(x) && inGroup.has(x);
      const prevId = list.slice(0, i).reverse().find(here);
      const nextId = list.slice(i + 1).find(here);
      if (!prevId && !nextId) return;
      const why = { kind: 'between', parentId: expandedFrom.get(id), prevId, nextId };
      if (!prevId || !nextId) {
        const n = at.get(prevId || nextId);
        const side = prevId ? 1 : -1;
        if (levelOf(n.row) !== 0) placeNear(id, n.col + side, n.row, side, why);
        else placeNear(id, n.col, n.row + side, side, why);
        return;
      }
      const a = at.get(prevId);
      const b = at.get(nextId);
      const [la, lb] = [levelOf(a.row), levelOf(b.row)];
      const [baseRow, s] = la !== 0 ? [a.row, Math.sign(la)] : lb !== 0 ? [b.row, Math.sign(lb)] : [a.row + 1, 1];
      const [cmin, cmax] = [Math.min(a.col, b.col), Math.max(a.col, b.col)];
      const mid = (a.col + b.col) / 2;
      // Between them, middle first, then the one nearer the earlier title.
      const between = Array.from({ length: cmax - cmin + 1 }, (_, k) => cmin + k)
        .sort((x, y) => Math.abs(x - mid) - Math.abs(y - mid) || Math.abs(x - a.col) - Math.abs(y - a.col));
      // A row further out between them beats a column off to the side.
      for (let t = 0; t < 60; t++) {
        for (let dl = t; dl >= 0; dl--) {
          const row = baseRow + s * dl;
          if (bandOf(row) !== bandOf(baseRow) || Math.sign(levelOf(row)) !== s) continue;
          const dc = t - dl;
          for (const c of dc === 0 ? between : [cmax + dc, cmin - dc]) {
            if (free(c, row)) { place(id, c, row, why); return; }
          }
        }
      }
    };
    for (const id of [...elsewhere].sort((x, y) => rank(x) - rank(y))) {
      placeBetween(id);
      if (at.has(id)) placeFamily(id);
    }
    // Titles linked only to those can go now.
    placeLinked();
    const lastBand = pathRows - 1;
    for (const id of ids) {
      if (at.has(id)) continue;
      const deepest = Math.max(1, ...[...at.values()].filter((p) => bandOf(p.row) === lastBand).map((p) => levelOf(p.row)));
      placeNear(id, 0, rowOf(lastBand, deepest), 1, { kind: 'loose', linked: linkedHere(id) });
      placeFamily(id);
    }

    // Drop empty rows and columns.
    const usedCols = [...new Set([...at.values()].map((p) => p.col))].sort((a, b) => a - b);
    const usedRows = [...new Set([...at.values()].map((p) => p.row))].sort((a, b) => a - b);
    const colX = new Map(usedCols.map((c, i) => [c, i]));
    const rowY = new Map(usedRows.map((r, i) => [r, i]));

    const inner = { x: x0 + PAD, y: TOP + PAD + LABEL_H };
    const xy = ({ col, row }) => ({ x: inner.x + colX.get(col) * COL_W, y: inner.y + rowY.get(row) * ROW_H });
    for (const [id, p] of at) pos.set(id, xy(p));
    for (const f of families) {
      if (f.key !== key) continue;
      const pts = f.cells.map(xy);
      const left = Math.min(...pts.map((p) => p.x));
      const top = Math.min(...pts.map((p) => p.y));
      const right = Math.max(...pts.map((p) => p.x)) + CARD_W;
      const bottom = Math.max(...pts.map((p) => p.y)) + CARD_H;
      const labelOver = f.dir === 'over' ? TRAY_LABEL_H : 0;
      Object.assign(f, {
        x: left - TRAY_PAD, y: top - TRAY_PAD - labelOver,
        w: right - left + TRAY_PAD * 2, h: bottom - top + TRAY_PAD * 2 + TRAY_LABEL_H,
      });
      delete f.cells;
      delete f.key;
    }
    const w = (usedCols.length - 1) * COL_W + CARD_W + PAD * 2;
    const h = (usedRows.length - 1) * ROW_H + CARD_H + PAD * 2 + LABEL_H;
    const seedIdxs = key[0] === 's' ? [Number(key.slice(1))] : [Number(key.slice(1)), Number(key.slice(1)) + 1];
    regions.push({ key, x: x0, y: TOP, w, h, crossover: key[0] === 'x', seeds: seedIdxs.map((i) => seeds?.[i]).filter(Boolean) });
    x0 += w + GROUP_GAP;
    height = Math.max(height, TOP + h);
  }

  return { pos, regions, families, placements, width: x0 - GROUP_GAP + PAD, height: height + 160 };
}

// Where a tray's label sits: on the side away from the title it was expanded from.
export function trayLabelRect(f) {
  return { x: f.x, y: f.dir === 'over' ? f.y : f.y + f.h - TRAY_LABEL_H, w: f.w, h: TRAY_LABEL_H };
}

/**
 * One connector from an expanded title to its tray, standing for those to
 * each title in it: straight down to the tray's top (or up from its bottom
 * to the title, for a tray over it). It runs a quarter of the card in from
 * the middle, off the path line between card centres, towards the side the
 * tray spreads to. null when the tray isn't straight across from the title
 * or a card is in the way; each title then keeps its own connector.
 */
export function trayTrunk(pos, f) {
  const p = pos.get(f.parentId);
  if (!p) return null;
  const under = f.dir === 'under';
  const lo = Math.max(p.x + 12, f.x + TRAY_PAD);
  const hi = Math.min(p.x + CARD_W - 12, f.x + f.w - TRAY_PAD);
  if (lo > hi) return null;
  const x = Math.min(hi, Math.max(lo, p.x + CARD_W / 2 + (under ? 1 : -1) * (CARD_W / 4)));
  const [y0, y1] = under ? [p.y + CARD_H, f.y] : [f.y + f.h, p.y];
  if (y1 - y0 < 2 * STUB) return null;
  for (const [id, q] of pos) {
    if (id === f.parentId || f.ids.includes(id)) continue;
    if (x > q.x - CLEAR && x < q.x + CARD_W + CLEAR && q.y + CARD_H > y0 && q.y < y1) return null;
  }
  // Either way it runs downwards, from the title to the tray under it or
  // from the tray over it to the title; arrivals stop short for the
  // arrowhead, as port() does.
  return { d: `M ${x} ${y0} L ${x} ${y1 - 6}`, mid: { x, y: (y0 + y1) / 2 } };
}

export function centre(pos, id) {
  const p = pos.get(id);
  return { x: p.x + CARD_W / 2, y: p.y + CARD_H / 2 };
}

/* ── Connectors ─────────────────────────────────────────────
   Each connector is routed rather than drawn straight: it may leave
   and enter any side, and run along the gaps between rows and columns,
   so it bends around cards instead of passing under them. Of the
   possible routes it takes the cheapest: short, few bends, and not
   running along a path line or another connector.               */

const STUB = 14; // shortest straight run out of or into a card
const CLEAR = 10; // room kept around a card a connector passes
const CORNER = 56; // radius of a connector's bends
const BEND_COST = 40;
const HIT_COST = 5000;
const NEAR = 10; // closer than this to a path line or connector runs along it
const BAND_COST = 30; // per sample of a path line run along
const LINE_COST = 20; // per sample of another connector run along
const SAMPLE = 8;
const CELL = 20;

const SIDE_DIR = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
const isAcross = (side) => side === 'top' || side === 'bottom';

// Where a connector meets a card's side, `off` along it from the middle;
// `gap` stops an arrival short for its arrowhead.
function port(p, side, off, gap = 0) {
  if (side === 'top') return { x: p.x + CARD_W / 2 + off, y: p.y - gap };
  if (side === 'bottom') return { x: p.x + CARD_W / 2 + off, y: p.y + CARD_H + gap };
  if (side === 'left') return { x: p.x - gap, y: p.y + CARD_H / 2 + off };
  return { x: p.x + CARD_W + gap, y: p.y + CARD_H / 2 + off };
}

// Drops repeated points and points in the middle of a straight run.
function simplify(pts) {
  const out = [];
  for (const q of pts) {
    const p = out[out.length - 1];
    if (p && p.x === q.x && p.y === q.y) continue;
    const o = out[out.length - 2];
    if (o && ((o.x === p.x && p.x === q.x) || (o.y === p.y && p.y === q.y))) out.pop();
    out.push(q);
  }
  return out;
}

// A route's points from its sides and the gaps it runs along: c is a
// column gap (x), g a row gap (y).
function routePoints(a, b, { from, to, c, g }, off) {
  const s = port(a, from, off.s);
  const t = port(b, to, off.t, 6);
  let pts;
  if (isAcross(from) && isAcross(to)) pts = [s, { x: s.x, y: g }, { x: t.x, y: g }, t];
  else if (!isAcross(from) && !isAcross(to)) pts = [s, { x: c, y: s.y }, { x: c, y: t.y }, t];
  else if (isAcross(from)) pts = c == null ? [s, { x: s.x, y: t.y }, t] : [s, { x: s.x, y: g }, { x: c, y: g }, { x: c, y: t.y }, t];
  else pts = g == null ? [s, { x: t.x, y: s.y }, t] : [s, { x: c, y: s.y }, { x: c, y: g }, { x: t.x, y: g }, t];
  return simplify(pts);
}

// Every run is straight across or down, leaves its card outwards and
// arrives heading into the other.
function validRoute(pts, from, to) {
  if (pts.length < 2) return false;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].x !== pts[i - 1].x && pts[i].y !== pts[i - 1].y) return false;
  }
  const heads = (p, q, [dx, dy]) => Math.sign(q.x - p.x) === dx && Math.sign(q.y - p.y) === dy
    && Math.abs(q.x - p.x) + Math.abs(q.y - p.y) >= STUB;
  const [tx, ty] = SIDE_DIR[to];
  return heads(pts[0], pts[1], SIDE_DIR[from]) && heads(pts[pts.length - 2], pts[pts.length - 1], [-tx, -ty]);
}

function runHitsRect(p, q, r) {
  return Math.max(p.x, q.x) > r.x0 && Math.min(p.x, q.x) < r.x1 && Math.max(p.y, q.y) > r.y0 && Math.min(p.y, q.y) < r.y1;
}

// Points along an SVG path made of M, L and C commands, about `step` apart.
function samplePath(d, step = SAMPLE) {
  const tokens = d.match(/[MLC]|-?[0-9.]+(?:e-?\d+)?/g) || [];
  const out = [];
  let cur = null;
  let cmd = null;
  for (let i = 0; i < tokens.length;) {
    if (/[MLC]/.test(tokens[i])) cmd = tokens[i++];
    const num = () => Number(tokens[i++]);
    if (cmd === 'M') { cur = { x: num(), y: num() }; out.push(cur); continue; }
    if (cmd === 'L') {
      const q = { x: num(), y: num() };
      const n = Math.max(1, Math.ceil(Math.hypot(q.x - cur.x, q.y - cur.y) / step));
      for (let k = 1; k <= n; k++) out.push({ x: cur.x + ((q.x - cur.x) * k) / n, y: cur.y + ((q.y - cur.y) * k) / n });
      cur = q;
      continue;
    }
    if (cmd === 'C') {
      const [c1, c2, q] = [{ x: num(), y: num() }, { x: num(), y: num() }, { x: num(), y: num() }];
      const rough = Math.hypot(c1.x - cur.x, c1.y - cur.y) + Math.hypot(c2.x - c1.x, c2.y - c1.y) + Math.hypot(q.x - c2.x, q.y - c2.y);
      const n = Math.max(1, Math.ceil(rough / step));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        const u = 1 - t;
        out.push({
          x: u * u * u * cur.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * q.x,
          y: u * u * u * cur.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * q.y,
        });
      }
      cur = q;
      continue;
    }
    i++;
  }
  return out;
}

// Path lines and routed connectors as weighted points in a grid, so a route
// can tell how much of its length runs along them.
function makeCrowd() {
  const cells = new Map();
  const add = (pts, cost, pair = null) => {
    for (const p of pts) {
      const key = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push({ x: p.x, y: p.y, cost, pair });
    }
  };
  // own: the pair of cards a straight connector joins; their own stretch of
  // path line doesn't count, since the two draw the same link.
  const along = (p, q, own = null) => {
    let total = 0;
    const x0 = Math.min(p.x, q.x) - NEAR;
    const x1 = Math.max(p.x, q.x) + NEAR;
    const y0 = Math.min(p.y, q.y) - NEAR;
    const y1 = Math.max(p.y, q.y) + NEAR;
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
      for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
        for (const pt of cells.get(`${cx},${cy}`) || []) {
          if (pt.x >= x0 && pt.x <= x1 && pt.y >= y0 && pt.y <= y1 && !(own && pt.pair === own)) total += pt.cost;
        }
      }
    }
    return total;
  };
  return { add, along };
}

function routeCost(pts, rects, endRects, crowd, pair) {
  const own = pts.length === 2 ? pair : null;
  let cost = BEND_COST * (pts.length - 2);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i];
    cost += Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    for (const r of rects) if (runHitsRect(p, q, r)) cost += HIT_COST;
    // Only the first and last runs may touch the cards it joins.
    if (i > 1 && i < pts.length - 1) for (const r of endRects) if (runHitsRect(p, q, r)) cost += HIT_COST;
    cost += crowd.along(p, q, own);
  }
  return cost;
}

// The cheapest route between two cards: from any side to any side, straight
// or along one or two of the gaps between rows and columns.
function bestRoute(a, b, rects, endRects, crowd, pair, blockRects) {
  const lo = (k, span) => Math.min(a[k], b[k]) - span;
  const hi = (k, span, size) => Math.max(a[k], b[k]) + size + span;
  const gapX = (COL_W - CARD_W) / 2;
  const gapY = (ROW_H - CARD_H) / 2;
  const uniq = (vals, min, max) => [...new Set(vals.map(Math.round))].filter((v) => v >= min && v <= max);
  const cs = uniq([
    (a.x + b.x + CARD_W) / 2,
    ...rects.flatMap((r) => [r.x0 + CLEAR - gapX, r.x1 - CLEAR + gapX]),
    a.x - gapX, a.x + CARD_W + gapX, b.x - gapX, b.x + CARD_W + gapX,
    // Just clear of a pill or header, to squeeze past one in a gap.
    ...blockRects.flatMap((r) => [r.x0 - 1, r.x1 + 1]),
  ], lo('x', COL_W), hi('x', COL_W, CARD_W));
  const gs = uniq([
    (a.y + b.y + CARD_H) / 2,
    ...rects.flatMap((r) => [r.y0 + CLEAR - gapY, r.y1 - CLEAR + gapY]),
    a.y - gapY, a.y + CARD_H + gapY, b.y - gapY, b.y + CARD_H + gapY,
    ...blockRects.flatMap((r) => [r.y0 - 1, r.y1 + 1]),
  ], lo('y', ROW_H), hi('y', ROW_H, CARD_H));

  const obstacles = [...rects, ...blockRects];
  const zero = { s: 0, t: 0 };
  let best = null;
  const tryRoute = (tpl) => {
    const pts = routePoints(a, b, tpl, zero);
    if (!validRoute(pts, tpl.from, tpl.to)) return;
    const cost = routeCost(pts, obstacles, endRects, crowd, pair);
    if (!best || cost < best.cost) best = { tpl, cost };
  };
  const sides = Object.keys(SIDE_DIR);
  for (const from of sides) {
    for (const to of sides) {
      if (isAcross(from) && isAcross(to)) for (const g of gs) tryRoute({ from, to, g });
      else if (!isAcross(from) && !isAcross(to)) for (const c of cs) tryRoute({ from, to, c });
      else tryRoute({ from, to });
    }
  }
  // Only when nothing simpler gets clear: two gaps, e.g. up into a row gap,
  // along it, then up a column gap to the card.
  if (best.cost >= HIT_COST) {
    for (const from of sides) {
      for (const to of sides) {
        if (isAcross(from) === isAcross(to)) continue;
        for (const c of cs) for (const g of gs) tryRoute({ from, to, c, g });
      }
    }
  }
  return best.tpl;
}

// A route as a path with rounded bends, and the point halfway along it.
function roundedPath(pts) {
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, q, r] = [pts[i - 1], pts[i], pts[i + 1]];
    const lin = Math.hypot(q.x - p.x, q.y - p.y);
    const lout = Math.hypot(r.x - q.x, r.y - q.y);
    // A run from or to a card is all one bend's; a run between bends is shared.
    const rad = Math.min(CORNER, i === 1 ? lin : lin / 2, i === pts.length - 2 ? lout : lout / 2);
    const u = { x: q.x - ((q.x - p.x) / lin) * rad, y: q.y - ((q.y - p.y) / lin) * rad };
    const v = { x: q.x + ((r.x - q.x) / lout) * rad, y: q.y + ((r.y - q.y) / lout) * rad };
    d += ` L ${u.x} ${u.y} Q ${q.x} ${q.y}, ${v.x} ${v.y}`;
  }
  const end = pts[pts.length - 1];
  d += ` L ${end.x} ${end.y}`;

  const lens = pts.slice(1).map((q, i) => Math.hypot(q.x - pts[i].x, q.y - pts[i].y));
  let half = lens.reduce((sum, l) => sum + l, 0) / 2;
  let mid = pts[0];
  for (let i = 0; i < lens.length; i++) {
    if (half <= lens[i]) {
      const k = lens[i] ? half / lens[i] : 0;
      mid = { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, y: pts[i].y + (pts[i + 1].y - pts[i].y) * k };
      break;
    }
    half -= lens[i];
  }
  return { d, mid };
}

// How far each connector end sits from the middle of its card's side, so that
// connectors sharing a side stay apart. They are ordered so they nest rather
// than cross: those heading off one way first, the nearest turn innermost.
function portOffsets(pos, edges, tpls, pts) {
  const sides = new Map(); // `${id}:${side}` → the connector ends on that side
  edges.forEach((e, i) => {
    const route = pts[i];
    for (const [id, far, side, end, walk] of [
      [e.source, e.target, tpls[i].from, 's', route],
      [e.target, e.source, tpls[i].to, 't', [...route].reverse()],
    ]) {
      const k = isAcross(side) ? 'x' : 'y';
      const o = isAcross(side) ? 'y' : 'x';
      // Where the connector turns off along the side: which way, and how far out.
      const turn = walk.find((p) => p[k] !== walk[0][k]);
      const way = turn ? Math.sign(turn[k] - walk[0][k]) : 0;
      const depth = turn ? Math.abs(turn[o] - walk[0][o]) : 0;
      const key = `${id}:${side}`;
      if (!sides.has(key)) sides.set(key, []);
      sides.get(key).push({ i, end, side, way, at: way < 0 ? depth : -depth, far: centre(pos, far)[k] });
    }
  });

  const offsets = edges.map(() => ({ s: 0, t: 0 }));
  const alone = edges.map(() => ({ s: false, t: false }));
  for (const ends of sides.values()) {
    const across = isAcross(ends[0].side);
    // The sort is stable: two connectors between one pair of cards keep the
    // same order at both ends.
    ends.sort((p, q) => p.way - q.way || (p.way === 0 ? p.far - q.far : p.at - q.at));
    const gap = across
      ? Math.min(PORT_GAP_X, (CARD_W * PORT_SPAN) / Math.max(1, ends.length - 1))
      : Math.min(PORT_GAP_Y, (CARD_H * PORT_SPAN) / Math.max(1, ends.length - 1));
    ends.forEach(({ i, end }, n) => {
      offsets[i][end] = (n - (ends.length - 1) / 2) * gap;
      alone[i][end] = ends.length === 1;
    });
  }

  // A straight connector with its side to itself at one end matches the
  // other end's offset and stays straight.
  edges.forEach((e, i) => {
    if (pts[i].length !== 2) return;
    if (alone[i].s) offsets[i].s = offsets[i].t;
    else if (alone[i].t) offsets[i].t = offsets[i].s;
  });
  return offsets;
}

const pairKey = (u, v) => (u < v ? `${u}|${v}` : `${v}|${u}`);

/**
 * Every edge's connector, as [{ d, mid }] in edge order. bands: the path
 * lines' segments ({ u, v, d } from pathRoute), which connectors keep from
 * running along; blocks: other things to go around, as { x, y, w, h }
 * (region headers, path pills).
 */
export function connectorPaths(pos, edges, bands = [], blocks = []) {
  const rects = [...pos.entries()].map(([id, p]) => ({
    id, x0: p.x - CLEAR, y0: p.y - CLEAR, x1: p.x + CARD_W + CLEAR, y1: p.y + CARD_H + CLEAR,
  }));
  const blockRects = blocks.map((b) => ({ x0: b.x - CLEAR, y0: b.y - CLEAR, x1: b.x + b.w + CLEAR, y1: b.y + b.h + CLEAR }));
  const crowd = makeCrowd();
  for (const { u, v, d } of bands) crowd.add(samplePath(d), BAND_COST, u && pairKey(u, v));

  // Shortest first: long connectors have more ways round what is already drawn.
  const span = (e) => {
    const a = centre(pos, e.source);
    const b = centre(pos, e.target);
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  };
  const order = edges.map((e, i) => i).sort((i, j) => span(edges[i]) - span(edges[j]));
  const tpls = [];
  const zero = { s: 0, t: 0 };
  for (const i of order) {
    const e = edges[i];
    const a = pos.get(e.source);
    const b = pos.get(e.target);
    const others = rects.filter((r) => r.id !== e.source && r.id !== e.target);
    const ends = [a, b].map((p) => ({ x0: p.x, y0: p.y, x1: p.x + CARD_W, y1: p.y + CARD_H }));
    tpls[i] = bestRoute(a, b, others, ends, crowd, pairKey(e.source, e.target), blockRects);
    const pts = routePoints(a, b, tpls[i], zero);
    const samples = [];
    for (let k = 1; k < pts.length; k++) samples.push(...samplePath(`M ${pts[k - 1].x} ${pts[k - 1].y} L ${pts[k].x} ${pts[k].y}`));
    crowd.add(samples, LINE_COST);
  }

  const plain = edges.map((e, i) => routePoints(pos.get(e.source), pos.get(e.target), tpls[i], zero));
  const offsets = portOffsets(pos, edges, tpls, plain);
  return edges.map((e, i) => roundedPath(routePoints(pos.get(e.source), pos.get(e.target), tpls[i], offsets[i])));
}

// One segment of a path line between two card centres. If another card sits
// between them in the same column, the line bows out to the left around it;
// in the same row, it dips under it.
function segment(pos, u, v, cardIds) {
  const a = centre(pos, u);
  const b = centre(pos, v);
  const inWay = (c) => (a.x === b.x
    ? c.x === a.x && c.y > Math.min(a.y, b.y) && c.y < Math.max(a.y, b.y)
    : a.y === b.y && c.y === a.y && c.x > Math.min(a.x, b.x) && c.x < Math.max(a.x, b.x));
  const between = (a.x === b.x || a.y === b.y) && cardIds.some((id) => id !== u && id !== v && inWay(centre(pos, id)));
  if (between && a.x === b.x) {
    const xo = a.x - CARD_W / 2 - 52;
    const m = (a.y + b.y) / 2;
    const h = Math.abs(m - a.y) * 0.55;
    const dir = b.y > a.y ? 1 : -1;
    return ` C ${a.x} ${a.y + dir * h}, ${xo} ${m - dir * h}, ${xo} ${m} C ${xo} ${m + dir * h}, ${b.x} ${b.y - dir * h}, ${b.x} ${b.y}`;
  }
  if (between) {
    const yo = a.y + CARD_H / 2 + (ROW_H - CARD_H) / 2;
    const m = (a.x + b.x) / 2;
    const w = Math.abs(m - a.x) * 0.55;
    const dir = b.x > a.x ? 1 : -1;
    return ` C ${a.x + dir * w} ${a.y}, ${m - dir * w} ${yo}, ${m} ${yo} C ${m + dir * w} ${yo}, ${b.x - dir * w} ${b.y}, ${b.x} ${b.y}`;
  }
  if (a.x === b.x || a.y === b.y) return ` L ${b.x} ${b.y}`;
  const my = (a.y + b.y) / 2;
  return ` C ${a.x} ${my}, ${b.x} ${my}, ${b.x} ${b.y}`;
}

/**
 * The route of a reading path through its kept titles, starting at its pill.
 * Returns { start, segments: [{ u, v, d }] } where u is null for the lead-in.
 */
export function pathRoute(pos, keptIds, allCardIds, pillIndex = 0) {
  if (keptIds.length === 0) return null;
  const first = pos.get(keptIds[0]);
  const start = { x: first.x + CARD_W / 2 + pillIndex * 96, y: first.y - 48 };
  const firstC = centre(pos, keptIds[0]);
  const segments = [{ u: null, v: keptIds[0], d: `M ${start.x} ${start.y + 28} L ${firstC.x} ${firstC.y}` }];
  for (let i = 0; i + 1 < keptIds.length; i++) {
    const u = keptIds[i];
    const c = centre(pos, u);
    segments.push({ u, v: keptIds[i + 1], d: `M ${c.x} ${c.y}${segment(pos, u, keptIds[i + 1], allCardIds)}` });
  }
  return { start, segments };
}

// The whole route as one path, for the animated trace.
export function joinRoute(route) {
  return route.segments.map((s, i) => (i === 0 ? s.d : s.d.replace(/^M [-0-9.]+ [-0-9.]+/, ''))).join('');
}
