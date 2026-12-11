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
     never where the path turns down to its next row.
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

/**
 * nodes: the titles to draw; edges: connectors between them; paths: full
 * path lists (ids may include titles that aren't drawn).
 * Returns { pos: Map(id → {x, y}) top-left of each card, regions, width, height }.
 */
export function computeMetroLayout(nodes, edges, paths, seeds) {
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

  const groups = new Map();
  const order = readingOrder(nodes.map((n) => n.id), nodes, edges, pathLists);
  for (const id of order) {
    const key = groupKeyOf(byId.get(id), seedIndex);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }

  const pos = new Map();
  const regions = [];
  let x0 = PAD;
  let height = 0;

  for (const key of [...groups.keys()].sort((a, b) => groupRank(a) - groupRank(b))) {
    const inGroup = new Set(groups.get(key));
    const line = [...new Set(pathLists.flat().filter((id) => inGroup.has(id)))];
    const cols = Math.max(1, Math.min(PATH_COLS, line.length));
    const pathRows = Math.max(1, Math.ceil(line.length / cols));
    // Grid rows: 3r is the row over path row r, 3r + 1 path row r, 3r + 2 the row under it.
    const cell = new Map(); // `${col},${row}` → id
    const at = new Map(); // id → { col, row }
    const place = (id, col, row) => {
      cell.set(`${col},${row}`, id);
      at.set(id, { col, row });
    };
    const turnCol = (r) => (r % 2 === 0 ? cols - 1 : 0); // where path row r turns down
    const blocked = (col, row) => {
      const r = Math.floor(row / 3);
      if (row % 3 === 2) return r + 1 < pathRows && col === turnCol(r);
      return row % 3 === 0 && r > 0 && col === turnCol(r - 1);
    };
    // The free cell in a row nearest a column, away from where the path turns.
    const placeNear = (id, col, row) => {
      for (let d = 0; ; d++) {
        // Of two cells as near, the one inside the path's columns.
        const pair = col - d >= 0 && col - d < cols ? [col - d, col + d] : [col + d, col - d];
        for (const c of d === 0 ? [col] : pair) {
          if (!cell.has(`${c},${row}`) && !blocked(c, row)) { place(id, c, row); return; }
        }
      }
    };
    // Next to the first placed title it links to: beside it if that title is
    // off the path, else in the row under it (or over it, for a lead-in).
    const placeBy = (id, over) => {
      const linked = neighbours.get(id).map((nid) => at.get(nid)).filter(Boolean)
        .sort((a, b) => a.row - b.row || a.col - b.col)[0];
      if (!linked) { placeNear(id, 0, 3 * (pathRows - 1) + 2); return; }
      if (linked.row % 3 !== 1) { placeNear(id, linked.col + (over ? -1 : 1), linked.row); return; }
      placeNear(id, linked.col, linked.row + (over ? -1 : 1));
    };

    line.forEach((id, i) => {
      const r = Math.floor(i / cols);
      place(id, r % 2 === 0 ? i % cols : cols - 1 - (i % cols), 3 * r + 1);
    });

    // A title read before everything it links to (e.g. a prequel) sits over
    // them once the rest are placed.
    const leadsIn = [];
    for (const id of groups.get(key)) {
      if (at.has(id)) continue;
      if (readFirst.has(id) && neighbours.get(id).some((nid) => inGroup.has(nid))) leadsIn.push(id);
      else placeBy(id, false);
    }
    // Latest first, so a chain of these runs leftwards in reading order.
    for (const id of leadsIn.reverse()) placeBy(id, true);

    // Drop empty rows and columns.
    const usedCols = [...new Set([...at.values()].map((p) => p.col))].sort((a, b) => a - b);
    const usedRows = [...new Set([...at.values()].map((p) => p.row))].sort((a, b) => a - b);
    const colX = new Map(usedCols.map((c, i) => [c, i]));
    const rowY = new Map(usedRows.map((r, i) => [r, i]));

    const inner = { x: x0 + PAD, y: TOP + PAD + LABEL_H };
    for (const [id, p] of at) {
      pos.set(id, { x: inner.x + colX.get(p.col) * COL_W, y: inner.y + rowY.get(p.row) * ROW_H });
    }
    const w = (usedCols.length - 1) * COL_W + CARD_W + PAD * 2;
    const h = (usedRows.length - 1) * ROW_H + CARD_H + PAD * 2 + LABEL_H;
    const seedIdxs = key[0] === 's' ? [Number(key.slice(1))] : [Number(key.slice(1)), Number(key.slice(1)) + 1];
    regions.push({ key, x: x0, y: TOP, w, h, crossover: key[0] === 'x', seeds: seedIdxs.map((i) => seeds?.[i]).filter(Boolean) });
    x0 += w + GROUP_GAP;
    height = Math.max(height, TOP + h);
  }

  return { pos, regions, width: x0 - GROUP_GAP + PAD, height: height + 160 };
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
  ], lo('x', COL_W), hi('x', COL_W, CARD_W));
  const gs = uniq([
    (a.y + b.y + CARD_H) / 2,
    ...rects.flatMap((r) => [r.y0 + CLEAR - gapY, r.y1 - CLEAR + gapY]),
    a.y - gapY, a.y + CARD_H + gapY, b.y - gapY, b.y + CARD_H + gapY,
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
