/* ============================================================
   Debug report — why the map looks the way it does: each title's
   category, each connection's direction, and each title's place
   on or off the reading paths. Reads the trace recorded on the
   graph as it was built, plus the reader's changes. Pure functions;
   map/DebugView renders.
   ============================================================ */

import { CATEGORIES, categoryMeta, isAddOn, isCrossover, nodeSeeds, normalizeCategory, normalizeTitle } from './model.js';

const NO_TRACE = 'Not recorded: this part of the map was built before tracing existed. Run the search again to get it.';

const EDGE_TYPE_MEANING = {
  'leads-to': 'reading order: the source comes before the target',
  prerequisite: 'required background: the source is needed for the target',
  'branches-from': 'side story: the target spins off from the source',
  crossover: 'event tie-in between the two',
  prequel: 'set before the target, even if published after it',
};

const EDGE_ORIGIN = {
  'crossover-link': 'Added by linkSeeds: every crossover gets a connection from each of its seeds. The model did not ask for it.',
  'seed-link': "Added by linkSeeds: a seed with no connections is linked to that seed's first title. The model did not ask for it.",
  'orphan-link': 'Added by validateGraph: this title had no connections, so it hangs off its seed. The model did not ask for it.',
  'expansion-link': 'Added by mergeExpansion: the model left this new title unconnected, so it hangs off the title that was expanded.',
  'new-seed-link': 'Added by mergeExpansion: the model left this title of a new seed unconnected, so it hangs off that seed.',
  'path-link': 'Added by linkPathSteps: these essential titles are read one after the other on a path, but the model only linked them through add-ons in between. The model did not ask for it.',
};

// Direction here always means the edge as drawn: source is read before target.
export function edgeKey(e) {
  return `${e.source}->${e.target}`;
}

function firstYear(node) {
  return parseInt(node?.year, 10) || null;
}

function requestOf(graph, trace) {
  return trace?.request === undefined ? null : graph.trace?.requests?.[trace.request] || null;
}

/* ── Category ─────────────────────────────────────────────── */

// Each step is { label, text, source } where source says who decided it:
// 'model' (the LLM's answer) or 'rule' (our code changing or forcing it).
export function explainCategory(node, graph) {
  const t = node.trace;
  const steps = [];
  if (t?.synthetic) {
    steps.push(t.request > 0
      ? { label: 'mergeExpansion', source: 'rule', text: `Stands in for the seed "${node.title}", which an expansion started and no returned title matches. Seed anchors are always essential and never drawn.` }
      : { label: 'validateGraph', source: 'rule', text: `Stands in for the seed "${node.title}", which no returned title matches. Seed anchors are always essential and never drawn.` });
    return steps;
  }

  if (!t) {
    steps.push({ label: 'Model', source: 'none', text: NO_TRACE });
  } else {
    const raw = t.modelCategory;
    const mapped = normalizeCategory(raw);
    if (raw === null || raw === undefined || raw === '') {
      steps.push({ label: 'Model', source: 'rule', text: `The model gave no category, so normalizeCategory defaulted it to ${mapped}.` });
    } else if (CATEGORIES.includes(String(raw).toLowerCase().trim())) {
      steps.push({ label: 'Model', source: 'model', text: `The model returned "${raw}".` });
    } else {
      steps.push({ label: 'Model', source: 'rule', text: `The model returned "${raw}", which normalizeCategory read as ${mapped}.` });
    }
    steps.push(t.categoryWhy
      ? { label: 'Model’s reason', source: 'model', text: t.categoryWhy }
      : { label: 'Model’s reason', source: 'none', text: 'The model gave no reason for this category.' });
  }

  if (node.isSeed) {
    const was = t ? normalizeCategory(t.modelCategory) : null;
    steps.push({
      label: 'validateGraph',
      source: 'rule',
      text: was === 'essential'
        ? 'This title matches a seed by name, which forces essential. It already was.'
        : `This title matches a seed by name, which forces essential${was ? ` (overriding ${was})` : ''}.`,
    });
  }
  if (t?.editions?.length) {
    const raised = t.raisedByEdition;
    steps.push({
      label: 'foldEditions',
      source: 'rule',
      text: `Stands in for ${t.editions.map((x) => `"${x}"`).join(', ')}: one of the two collects the other's issues in full, so only this edition is read.${raised ? ` Raised from ${raised.from} to ${raised.to}, the category of "${raised.title}".` : ''}`,
    });
  }
  if (t?.demotedBy?.length) {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    steps.push({
      label: 'demotePrequels',
      source: 'rule',
      text: `Changed from ${t.demotedFrom || 'essential'} to optional: it is a prequel to ${t.demotedBy.map((id) => byId.get(id)?.title || id).join(', ')}, and prequels are optional reading.`,
    });
  }
  return steps;
}

// The instructions the model had when it chose this title's category.
export function categoryRules(node, graph) {
  return requestOf(graph, node.trace)?.rules || [];
}

/* ── Connections ──────────────────────────────────────────── */

export function explainEdge(e, graph, byId) {
  const name = (id) => byId.get(id)?.title || id;
  const t = e.trace;
  const steps = [];

  if (!t) {
    steps.push({ label: 'Origin', source: 'none', text: NO_TRACE });
  } else if (t.origin === 'model') {
    const fixedType = t.modelType && t.modelType !== e.type ? ` ("${t.modelType}" is not a known type, so it became ${e.type})` : '';
    steps.push({ label: 'Model', source: 'model', text: `The model returned ${t.modelSource} → ${t.modelTarget} as ${e.type}${fixedType}: ${EDGE_TYPE_MEANING[e.type]}.` });
    steps.push(t.why
      ? { label: 'Model’s reason', source: 'model', text: t.why }
      : { label: 'Model’s reason', source: 'none', text: e.label ? `No reason given, only the label "${e.label}".` : 'The model gave no reason for this order.' });
  } else {
    steps.push({ label: 'Origin', source: 'rule', text: EDGE_ORIGIN[t.origin] || t.origin });
  }

  if (t?.editions?.length) {
    steps.push({ label: 'foldEditions', source: 'rule', text: `The model named ${t.editions.map((x) => `"${x}"`).join(' and ')}, which is collected in full in another edition, so this connection points at that edition instead.` });
  }

  const flips = t?.flips || [];
  if (flips.length > 0) {
    steps.push({
      label: 'orientEdges',
      source: 'rule',
      text: `Direction reversed${flips.length > 1 ? ` ${flips.length} times` : ''}: path ${flips.join(', ')} lists these titles the other way round, and connections are turned to match the first path holding both.`,
    });
  }

  const pathNotes = (graph.paths || []).flatMap((p) => {
    const a = p.nodeIds.indexOf(e.source);
    const b = p.nodeIds.indexOf(e.target);
    if (a < 0 || b < 0) return [];
    return [{ pathId: p.id, agrees: a < b, text: `Path ${p.id} has ${name(e.source)} at step ${a + 1} and ${name(e.target)} at step ${b + 1}` }];
  });
  for (const n of pathNotes) {
    steps.push({ label: 'Path', source: n.agrees ? 'none' : 'rule', text: n.agrees ? `${n.text}, which agrees.` : `${n.text}, which contradicts this connection.` });
  }
  if (pathNotes.length === 0) {
    steps.push({ label: 'Path', source: 'none', text: 'No path holds both titles, so this connection is the only thing ordering them.' });
  }

  const ya = firstYear(byId.get(e.source));
  const yb = firstYear(byId.get(e.target));
  if (ya && yb) {
    steps.push({
      label: 'Published',
      source: 'none',
      text: ya > yb
        ? `${name(e.source)} (${ya}) came out after ${name(e.target)} (${yb}) but is read first.`
        : `${name(e.source)} ${ya}, ${name(e.target)} ${yb}.`,
    });
  }

  return {
    key: edgeKey(e),
    source: e.source,
    target: e.target,
    type: e.type,
    kind: e.kind,
    origin: t?.origin || 'unknown',
    reason: t?.why || '',
    flipped: flips.length > 0,
    contradicted: pathNotes.some((n) => !n.agrees),
    steps,
  };
}

/* ── Reading paths ────────────────────────────────────────── */

// Why a title is or isn't drawn on the canvas, in hiddenIds' order.
export function canvasState(node, state, hidden, byId) {
  if (!hidden.has(node.id)) return { shown: true, text: 'Shown' };
  if (node.anchor) return { shown: false, text: 'Hidden: seed anchor, its region stands for it' };
  if (!state.showSkipped && node.category === 'skip' && !state.adds?.[node.id] && !(node.fromIds || []).some((id) => state.collapsed[id])) {
    return { shown: false, text: 'Hidden: category is skip and "show skipped" is off' };
  }
  if (!state.showSkipped && state.removed[node.id]) return { shown: false, text: 'Hidden: you removed it from the map' };
  const parent = (node.fromIds || []).map((id) => byId.get(id)?.title).filter(Boolean).join(', ');
  return { shown: false, text: `Hidden: under a collapsed expansion${parent ? ` (${parent})` : ''}` };
}

// Where placeOnPaths put an expansion's title: after what it follows, before
// what it leads up to, and between those by year.
function readingOrderReason(path, id, placed, byId) {
  const name = (x) => byId.get(x)?.title || x;
  const node = byId.get(id);
  if (placed.conflict) return `Its connections disagree with this path's order, so it goes after ${name(placed.by)}, the last title it follows.`;
  const i = path.nodeIds.indexOf(id);
  const prev = path.nodeIds[i - 1];
  const next = path.nodeIds[i + 1];
  const yr = (x) => (byId.get(x)?.year ? ` (${byId.get(x).year})` : '');
  const spot = [prev && `after ${name(prev)}${yr(prev)}`, next && `before ${name(next)}${yr(next)}`].filter(Boolean).join(' and ');
  return `It must come ${placed.side} ${name(placed.by)}; within that, by publication year${node?.year ? ` (${node.year})` : ''} it goes ${spot || 'here'}.`;
}

// How a title got onto a path it is on.
function joinedReason(node, path, graph, byId) {
  const id = node.id;
  const placed = path.trace?.placed?.find((p) => p.id === id);
  if (placed?.rule === 'reading-order') return `Added by an expansion, linked to ${byId.get(placed.by)?.title || placed.by}. ${readingOrderReason(path, id, placed, byId)}`;
  if (placed?.side === 'end') return `Added by an expansion: a side story of ${byId.get(placed.by)?.title || placed.by}, so it goes at the end of the path.`;
  if (placed) return `Added by an expansion: placed ${placed.side} ${byId.get(placed.by)?.title || placed.by}, the first title on this path it connects to.`;
  if (path.trace?.started !== undefined) return `An expansion started this path's seed ("${graph.trace?.requests?.[path.trace.started]?.query || 'no request text'}"), and every title of that seed is on it.`;
  if (path.trace?.joined?.includes(id)) return `The model left this ${node.category} title off every path, so seedPaths added it to each of its seeds' paths.`;
  if (path.trace?.lists?.some((l) => l.includes(id))) {
    const seedName = normalizeTitle(graph.seeds?.find((s) => s.id === path.seedId)?.name);
    const listing = (graph.trace?.candidates || []).filter((c) => c.nodeIds.includes(id));
    const cand = listing.find((c) => normalizeTitle(c.seed) === seedName) || listing[0];
    if (cand) return `The model listed it on "${cand.name || path.name}" (position ${cand.nodeIds.indexOf(id) + 1} of ${cand.nodeIds.length}).`;
  }
  return NO_TRACE;
}

// Why a title is not on a path, most decisive reason first.
function missingReason(node, path, graph) {
  const seedName = graph.seeds?.find((s) => s.id === path.seedId)?.name || path.seedId;
  if (node.anchor) return 'Seed anchors never sit on a path.';
  const own = (node.seedIds || []).includes(path.seedId);
  const elsewhere = (graph.paths || []).filter((p) => p.id !== path.id && p.nodeIds.includes(node.id));
  if (!node.trace) return own ? NO_TRACE : `It doesn't feature ${seedName}.`;
  if (node.fromIds) {
    if (!own) return `It came from an expansion and doesn't feature ${seedName}.`;
    if (elsewhere.length > 0) return `An expansion places a title on one path only, and this one went on path ${elsewhere[0].id}.`;
    return `It came from an expansion, and none of its connections reach a title on this path, so placeOnPaths left it off.`;
  }
  if (!own) return `It doesn't feature ${seedName}, and the model didn't list it on this path.`;
  if (elsewhere.length > 0) {
    return `It features ${seedName}, but the model only listed it on path ${elsewhere[0].id}. seedPaths fills gaps only for titles on no path at all.`;
  }
  return `It features ${seedName}, but the model didn't list it, and this map was built when seedPaths only added essential titles the model missed. Run the search again.`;
}

/**
 * One row per path for a title: on or off, how it got there, and what the
 * reader currently sees. status: 'line' (on the drawn line), 'available'
 * (on the path, waiting to be added), 'skipped', 'hidden' or 'off'.
 */
export function explainMembership(node, graph, state, hidden, byId) {
  return (graph.paths || []).map((path) => {
    const at = path.nodeIds.indexOf(node.id);
    if (at < 0) return { pathId: path.id, name: path.name, status: 'off', step: null, why: missingReason(node, path, graph), view: '' };

    const why = joinedReason(node, path, graph, byId);
    let status = 'line';
    let view = 'On the drawn line.';
    if (hidden.has(node.id)) {
      status = 'hidden';
      view = `Not drawn. ${canvasState(node, state, hidden, byId).text}.`;
    } else if (node.category !== 'essential' && !state.adds[node.id]) {
      status = 'available';
      view = `Not on the drawn line: ${categoryMeta(node.category).label.toLowerCase()} titles only join it when you press +.`;
    } else if (state.skip[node.id]) {
      status = 'skipped';
      view = 'Not on the drawn line: you skipped it, so the line routes around it.';
    } else if (node.category !== 'essential') {
      view = 'On the drawn line because you added it.';
    }
    return { pathId: path.id, name: path.name, status, step: at + 1, why, view };
  });
}

// Why a path's title sits straight after the one before it.
function stepReason(path, i, graph, byId) {
  const id = path.nodeIds[i];
  const name = (x) => byId.get(x)?.title || x;
  const moved = path.trace?.moved?.find((m) => m.id === id);
  if (moved) return `Moved by placePrequels to just before ${name(moved.before)}: it is a prequel to it.`;
  const placed = path.trace?.placed?.find((p) => p.id === id);
  if (placed?.rule === 'reading-order') return `Placed by an expansion. ${readingOrderReason(path, id, placed, byId)}`;
  if (placed?.side === 'end') return `Placed by an expansion at the end of the path: it branches from ${name(placed.by)}, so it doesn't come between that title and its tie-ins.`;
  if (placed) return `Placed by an expansion ${placed.side} ${name(placed.by)}, the first title on this path it connects to.`;
  if (path.trace?.loose?.includes(id)) return 'Nothing connects it to this path, so seedPaths put it at the end, by publication year.';
  if (i === 0) {
    if (!path.trace) return NO_TRACE;
    return path.trace.lists?.[0]?.[0] === id ? 'First on the model’s list for this path.' : 'Earliest published title with nothing that has to come before it.';
  }
  if (!path.trace) return NO_TRACE;
  // The nearest earlier title something requires this one to follow.
  for (let j = i - 1; j >= 0; j--) {
    const prior = path.nodeIds[j];
    if (path.trace.lists?.some((l) => l.includes(prior) && l.includes(id) && l.indexOf(prior) < l.indexOf(id))) {
      return `The model listed it after ${name(prior)}.`;
    }
    const edge = graph.edges.find((e) => e.source === prior && e.target === id);
    if (edge) return `A ${edge.type} connection runs from ${name(prior)} to it.`;
  }
  return 'Nothing requires it to follow an earlier title on this path, so readingOrder placed it by publication year.';
}

export function explainPath(path, graph, state, hidden, byId) {
  const seed = graph.seeds?.find((s) => s.id === path.seedId);
  return {
    id: path.id,
    name: path.name,
    seed: seed?.name || '',
    steps: path.nodeIds.map((id, i) => {
      const node = byId.get(id);
      const member = explainMembership(node, graph, state, hidden, byId).find((m) => m.pathId === path.id);
      return { id, n: i + 1, status: member.status, view: member.view, how: member.why, order: stepReason(path, i, graph, byId) };
    }),
  };
}

/* ── Checks: what looks wrong across the whole map ────────── */

function findCycle(edges) {
  const next = new Map();
  for (const e of edges) next.set(e.source, [...(next.get(e.source) || []), e.target]);
  const done = new Set();
  const walk = (id, trail) => {
    const at = trail.indexOf(id);
    if (at >= 0) return trail.slice(at);
    if (done.has(id)) return null;
    for (const to of next.get(id) || []) {
      const found = walk(to, [...trail, id]);
      if (found) return found;
    }
    done.add(id);
    return null;
  };
  for (const id of next.keys()) {
    const found = walk(id, []);
    if (found) return found;
  }
  return null;
}

// level: 'warn' is probably a bug or a bad answer, 'info' is a change worth knowing about.
export function runChecks(graph, byId) {
  const checks = [];
  const name = (id) => byId.get(id)?.title || id;
  const add = (level, text, ids = []) => checks.push({ level, text, ids });

  if (!graph.trace) add('warn', 'This map has no trace: it was built before tracing existed, so most reasons are missing. Run the search again.');

  const onPath = new Set((graph.paths || []).flatMap((p) => p.nodeIds));
  for (const n of graph.nodes) {
    if (n.anchor) continue;
    if (n.category === 'essential' && !onPath.has(n.id)) add('warn', `${n.title} is essential but on no reading path.`, [n.id]);
    if (isAddOn(n.category) && !onPath.has(n.id)) add('warn', `${n.title} is ${n.category} but on no reading path, so + can't add it.`, [n.id]);
    if (isCrossover(n) && onPath.has(n.id)) {
      const missing = (graph.paths || []).filter((p) => n.seedIds.includes(p.seedId) && !p.nodeIds.includes(n.id));
      if (missing.length > 0) add('warn', `${n.title} is a crossover but isn't on path ${missing.map((p) => p.id).join(', ')}, which belongs to one of its seeds.`, [n.id]);
    }
    if (n.trace && !n.trace.categoryWhy && !n.trace.synthetic) add('info', `${n.title}: the model gave no reason for its category.`, [n.id]);
    if (n.trace?.demotedBy?.length) add('info', `${n.title} was demoted from ${n.trace.demotedFrom || 'essential'} to optional as a prequel.`, [n.id]);
    if (n.trace?.verify?.status === 'contradicted') add('warn', `${n.title} couldn't be found in any source, but was kept because ${n.isSeed ? 'it names a seed' : 'dropping it would leave no essential title'}.`, [n.id]);
    if (n.isSeed && n.trace && normalizeCategory(n.trace.modelCategory) !== 'essential') add('info', `${n.title} was forced to essential because it matches a seed; the model said ${n.trace.modelCategory}.`, [n.id]);
  }

  for (const e of graph.edges) {
    for (const p of graph.paths || []) {
      const a = p.nodeIds.indexOf(e.source);
      const b = p.nodeIds.indexOf(e.target);
      if (a >= 0 && b >= 0 && a > b) add('warn', `${name(e.source)} → ${name(e.target)} contradicts path ${p.id}, which reads them the other way round.`, [e.source, e.target]);
    }
    if (e.trace?.flips?.length) add('info', `${name(e.source)} → ${name(e.target)} was reversed from the model's direction to match path ${e.trace.flips.join(', ')}.`, [e.source, e.target]);
  }

  const cycle = findCycle(graph.edges);
  if (cycle) add('warn', `Connections form a loop: ${[...cycle, cycle[0]].map(name).join(' → ')}. Reading order can't satisfy all of them.`, cycle);

  for (const seed of graph.seeds || []) {
    if ((graph.paths || []).some((p) => p.seedId === seed.id)) continue;
    add('warn', (graph.paths || []).length >= 4
      ? `${seed.name} has no path: the map holds at most 4.`
      : `${seed.name} has no path: none of the titles on its list are essential.`);
  }

  for (const d of graph.trace?.dropped || []) add('info', `Dropped ${d.kind} "${d.text}": ${d.reason}.`);

  const rank = { warn: 0, info: 1 };
  return checks.sort((a, b) => rank[a.level] - rank[b.level]);
}

/* ── Place on the map ───────────────────────────────────── */

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ordinal = (i) => ORDINALS[i] || `number ${i + 1}`;

// Why a drawn title sits where it does, from the reason computeMetroLayout
// recorded when it placed it.
export function explainPlacement(node, layout, byId) {
  const why = layout?.placements?.get(node.id);
  const name = (id) => byId.get(id)?.title || id;
  if (!layout) return 'Not recorded.';
  if (!why) return 'Not drawn, so it has no place on the map.';
  if (why.kind === 'line') {
    return `On the path line, ${ordinal(why.step - 1)} of this region's essential titles. The line runs left to right, then back on the next row, three titles to a row.`;
  }
  if (why.kind === 'block') {
    return `In the tray of titles expanded from ${name(why.parentId)}, ${ordinal(why.index)} of ${why.size} in the order the path reads them. The tray sits ${why.dir} ${name(why.parentId)}`
      + (why.moved ? ', moved along because the cells next to it were taken.' : ', starting in its column.');
  }
  if (why.kind === 'between') {
    const around = [why.prevId && `after ${name(why.prevId)}`, why.nextId && `before ${name(why.nextId)}`].filter(Boolean).join(' and ');
    return `Expanded from ${name(why.parentId)}, but the path reads it ${around}, not straight after that title, so it sits by the titles read around it instead of in its tray.`;
  }
  if (why.kind === 'by') {
    const spot = why.beside ? 'In the row of' : why.over ? 'In the row over' : 'In the row under';
    return `${spot} ${name(why.linkedId)}, the first title already on the map that it connects to, in the nearest free cell (never on the side that would point an arrow backwards).`
      + (why.over ? ' It is read before everything it connects to (a lead-in, such as a prequel).' : '')
      + (why.noRoomIn ? ` It came from expanding ${name(why.noRoomIn)}, but no place near that title held the whole tray, so each of its titles was placed on its own.` : '');
  }
  if (why.kind === 'loose') {
    return why.linked
      ? 'None of the titles it connects to could place it, so it sits at the bottom of the region, after the rest.'
      : 'Nothing drawn in this region connects to it, so it sits at the bottom of the region, after the rest.';
  }
  return 'Not recorded.';
}

/* ── ComicVine check ──────────────────────────────────────── */

const VERIFY_SUMMARY = {
  verified: 'Confirmed as published.',
  contradicted: 'Not found: ComicVine lists every volume of this series name and none has these issues.',
  unchecked: 'Not confirmed: no source could confirm or rule it out, so it was kept.',
};

const SOURCE_LABEL = { openlibrary: 'Open Library', googlebooks: 'Google Books', metron: 'Metron', comicvine: 'ComicVine' };

// What verifyTitles found for each issue run the title says it holds.
export function explainVerify(node) {
  const v = node.trace?.verify;
  if (node.anchor) return { status: 'none', summary: 'A seed anchor, not a title: nothing to check.', runs: [] };
  if (!v) return { status: 'none', summary: 'Not recorded: this title was added before titles were checked.', runs: [] };
  return {
    status: v.status,
    summary: v.reason ? `${VERIFY_SUMMARY[v.status]} ${v.reason}.` : VERIFY_SUMMARY[v.status],
    // Earlier maps recorded only ComicVine runs, as `runs`.
    runs: (v.checks || v.runs || []).map((r) => ({
      text: r.text,
      status: r.status,
      source: SOURCE_LABEL[r.source || 'comicvine'] || r.source,
      detail: r.match ? `Matches ${r.match}` : r.reason || '',
    })),
  };
}

/* ── The whole report ─────────────────────────────────────── */

export function buildReport(graph, state, hidden, layout = null) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges = graph.edges.map((e) => explainEdge(e, graph, byId));
  const titles = graph.nodes.map((node) => ({
    id: node.id,
    title: node.title,
    year: node.year,
    seeds: nodeSeeds(node, graph.seeds).map((s) => s.name),
    category: node.category,
    modelCategory: node.trace?.modelCategory ?? null,
    changedByRule: !!node.trace?.demotedBy?.length || (!!node.isSeed && !!node.trace && !node.trace.synthetic && normalizeCategory(node.trace.modelCategory) !== 'essential'),
    categoryWhy: node.trace?.categoryWhy || '',
    categorySteps: explainCategory(node, graph),
    categoryRules: categoryRules(node, graph),
    verify: explainVerify(node),
    request: requestOf(graph, node.trace),
    canvas: canvasState(node, state, hidden, byId),
    placement: explainPlacement(node, layout, byId),
    membership: explainMembership(node, graph, state, hidden, byId),
    before: edges.filter((e) => e.target === node.id),
    after: edges.filter((e) => e.source === node.id),
  }));
  return {
    titles,
    edges,
    paths: (graph.paths || []).map((p) => explainPath(p, graph, state, hidden, byId)),
    checks: runChecks(graph, byId),
    requests: graph.trace?.requests || [],
    byId,
  };
}
