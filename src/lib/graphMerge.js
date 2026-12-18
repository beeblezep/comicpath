import { collectedEditions, foldEditions } from './editions.js';
import { EDGE_TYPES, PATH_IDS, defaultPathName, edgeKind, demotePrequels, linkPathSteps, linkSeeds, normalizeCategory, normalizeTitle, orientEdges, placePrequels, readingOrder, resolveSeedIds } from './model.js';

function nextId(existingNodes) {
  let max = 0;
  for (const n of existingNodes) {
    const num = Number(/^n(\d+)$/.exec(n.id)?.[1]);
    if (num > max) max = num;
  }
  return max + 1;
}

// A new title joins the reading path of a title it is linked to — its own
// seed's path if it can — in reading order: after every title on that path
// it follows and before every one it leads up to, and between those by
// publication year, so a story only loosely tied to the title expanded
// (Batman R.I.P. from A Death in the Family) is read when it came out, not
// straight after. Titles linked to nothing on a path stay off the paths.
function placeOnPaths(paths, newNodes, edges, nodes) {
  const next = paths.map((p) => ({ ...p, nodeIds: [...p.nodeIds] }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // A title linked only to another new title can join once that one has,
  // so go round until nothing more fits.
  let waiting = newNodes;
  while (waiting.length > 0) {
    const left = waiting.filter((node) => !placeOne(next, node, edges, byId));
    if (left.length === waiting.length) break;
    waiting = left;
  }
  return next;
}

const yearOf = (node) => parseInt(node?.year, 10) || null;

function placeOne(paths, node, edges, byId) {
  const own = (p) => (node.seedIds || []).includes(p.seedId);
  const ordered = [...paths.filter(own), ...paths.filter((p) => !own(p))];
  const links = edges.filter((e) => e.source === node.id || e.target === node.id);
  const other = (e) => (e.source === node.id ? e.target : e.source);
  for (const path of ordered) {
    const onPath = links.filter((e) => path.nodeIds.includes(other(e)));
    if (onPath.length === 0) continue;
    // The stretch of the path it has to sit in.
    let lo = 0;
    let hi = path.nodeIds.length;
    let after = null;
    let before = null;
    for (const e of onPath) {
      const i = path.nodeIds.indexOf(other(e));
      if (e.target === node.id && i + 1 > lo) { lo = i + 1; after = other(e); }
      if (e.source === node.id && i < hi) { hi = i; before = other(e); }
    }
    let at;
    const year = yearOf(node);
    if (lo > hi) {
      // Its links disagree with the path's order: keep it after what it follows.
      at = lo;
    } else if (!year) {
      at = after ? lo : hi;
    } else {
      // Before the first title in the stretch that came out later.
      at = hi;
      for (let i = lo; i < hi; i++) {
        const y = yearOf(byId.get(path.nodeIds[i]));
        if (y && y > year) { at = i; break; }
      }
    }
    path.nodeIds.splice(at, 0, node.id);
    path.trace = {
      ...path.trace,
      placed: [...(path.trace?.placed || []).filter((p) => p.id !== node.id), {
        id: node.id, by: after || before, side: after ? 'after' : 'before', rule: 'reading-order', conflict: lo > hi,
      }],
    };
    return true;
  }
  return false;
}

/**
 * Maps saved before expansions were placed in reading order have each
 * expansion's titles straight after the title expanded. Takes those titles
 * off the paths and places them again, in the order they were first placed.
 * Graphs already placed this way come back unchanged.
 */
export function replaceExpansionTitles(graph) {
  const stale = (graph.paths || []).flatMap((p) => (p.trace?.placed || []).filter((x) => x.rule !== 'reading-order').map((x) => x.id));
  if (stale.length === 0) return graph;
  const ids = [...new Set(stale)];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const cleared = graph.paths.map((p) => ({
    ...p,
    nodeIds: p.nodeIds.filter((id) => !ids.includes(id)),
    trace: p.trace && { ...p.trace, placed: (p.trace.placed || []).filter((x) => !ids.includes(x.id)) },
  }));
  const placed = placeOnPaths(cleared, ids.map((id) => byId.get(id)).filter(Boolean), graph.edges, graph.nodes);
  const paths = placePrequels(placed, graph.edges);
  return { ...graph, paths, edges: orientEdges(linkPathSteps(paths, graph.nodes, graph.edges), paths) };
}

// A seed for a request about someone the map has none for, or null: the model
// may name a seed that already exists, and there is a path letter per seed.
function addSeed(seeds, paths, newSeed, droppedHere) {
  if (!newSeed?.name || seeds.some((s) => normalizeTitle(s.name) === normalizeTitle(newSeed.name))) return null;
  if (paths.length >= PATH_IDS.length) {
    droppedHere.push({ kind: 'seed', text: newSeed.name, reason: `The map already has ${PATH_IDS.length} reading paths, the most it can show` });
    return null;
  }
  const last = Math.max(0, ...seeds.map((s) => Number(/^s(\d+)$/.exec(s.id)?.[1]) || 0));
  return { ...newSeed, id: `s${last + 1}` };
}

const ALTERNATE = /alternate|elseworld/i;

// A new seed's path shows only its essential titles until the reader adds
// more, so one with none would draw no line. The model sometimes ranks a new
// seed's titles against the title expanded ("unrelated to Absolute Power") and
// makes them all optional; promote its strongest mainstream titles instead:
// the top two to essential, the next two to recommended.
function ensureEssentials(seed, newNodes) {
  const own = newNodes.filter((n) => !n.anchor && n.seedIds.includes(seed.id));
  if (own.some((n) => n.category === 'essential')) return;
  const ranked = own
    .filter((n) => n.category !== 'skip' && !n.tags.some((t) => ALTERNATE.test(t)) && !ALTERNATE.test(n.trace?.categoryWhy || ''))
    .sort((a, b) => b.weight - a.weight);
  ranked.forEach((n, i) => {
    const category = i < 2 ? 'essential' : i < 4 && n.category === 'optional' ? 'recommended' : null;
    if (!category) return;
    n.trace = { ...n.trace, promoted: { from: n.category, reason: 'new seed had no essential titles' } };
    n.category = category;
  });
}

// The path for a seed an expansion started: its titles in reading order.
function newSeedPath(seed, newNodes, nodes, edges, paths, requestIndex) {
  const ids = newNodes.filter((n) => !n.anchor && n.seedIds.includes(seed.id)).map((n) => n.id);
  if (ids.length === 0) return null;
  return {
    id: PATH_IDS.find((letter) => !paths.some((p) => p.id === letter)),
    seedId: seed.id,
    name: defaultPathName(seed),
    nodeIds: readingOrder(ids, nodes, edges),
    trace: { lists: [], joined: [], loose: [], started: requestIndex },
  };
}

export function mergeExpansion(existingGraph, sourceNodeIds, relatedNodes, relatedEdges, { request = null, dropped = [], newSeed = null } = {}) {
  const requestIndex = existingGraph.trace?.requests?.length ?? 0;
  const droppedHere = [...dropped];
  // A request about someone the map has no seed for starts one, with its own region and path.
  const oldSeeds = existingGraph.seeds || [];
  const startedSeed = addSeed(oldSeeds, existingGraph.paths || [], newSeed, droppedHere);
  const seeds = startedSeed ? [...oldSeeds, startedSeed] : oldSeeds;
  const seedNames = new Set(seeds.map((s) => normalizeTitle(s.name)));
  const titleToId = new Map();
  for (const n of existingGraph.nodes) {
    titleToId.set(normalizeTitle(n.title), n.id);
  }

  const sourceNodes = sourceNodeIds
    .map((id) => existingGraph.nodes.find((n) => n.id === id))
    .filter(Boolean);
  // Without seed names from the model, new nodes belong to the seed the
  // expansion started, else to the seeds of what was expanded.
  const sourceSeedIds = [...new Set(sourceNodes.flatMap((n) => n.seedIds || []))];
  const fallbackSeedIds = startedSeed ? [startedSeed.id] : sourceSeedIds;

  let counter = nextId(existingGraph.nodes);
  let newNodes = [];
  let newNodeIds = [];

  for (const rn of relatedNodes) {
    const key = normalizeTitle(rn.title);
    if (titleToId.has(key)) {
      droppedHere.push({ kind: 'title', text: rn.title, reason: 'Already on the map under the same title' });
      continue;
    }

    const id = `n${counter++}`;
    titleToId.set(key, id);
    const named = (rn.seeds || []).some((name) => seedNames.has(normalizeTitle(name))) ? resolveSeedIds(rn.seeds, seeds) : [];
    newNodes.push({
      id,
      title: rn.title || 'Untitled',
      year: rn.year || '',
      issues: rn.issues || '',
      writer: rn.writer || '',
      why: rn.why || '',
      category: normalizeCategory(rn.category),
      seedIds: named.length > 0 ? named : fallbackSeedIds,
      weight: Math.min(5, Math.max(1, Number(rn.weight) || 3)),
      tags: Array.isArray(rn.tags) ? rn.tags : [],
      // What was expanded to find this title, so the map can hide it again.
      fromIds: sourceNodes.map((s) => s.id),
      trace: { request: requestIndex, modelCategory: rn.modelCategory ?? null, categoryWhy: rn.categoryWhy || '', ...(rn.verify ? { verify: rn.verify } : {}) },
      ...(rn.edition ? { edition: rn.edition, collects: rn.collects || [] } : {}),
      ...(rn.isbn ? { isbn: rn.isbn } : {}),
    });
    newNodeIds.push(id);
  }

  // As in a search, the seed is a title of the same name if the model returned
  // one, else a hidden anchor its region stands for.
  let startedAnchor = null;
  if (startedSeed) {
    const named = newNodes.find((n) => normalizeTitle(n.title) === normalizeTitle(startedSeed.name));
    if (named) {
      Object.assign(named, { isSeed: true, category: 'essential', seedIds: [startedSeed.id] });
      startedAnchor = named;
    } else {
      startedAnchor = {
        id: `n${counter++}`,
        title: startedSeed.name,
        year: '',
        issues: '',
        why: '',
        category: 'essential',
        seedIds: [startedSeed.id],
        weight: 5,
        tags: ['seed'],
        isSeed: true,
        anchor: true,
        fromIds: sourceNodes.map((s) => s.id),
        trace: { request: requestIndex, synthetic: true },
      };
      if (!titleToId.has(normalizeTitle(startedSeed.name))) titleToId.set(normalizeTitle(startedSeed.name), startedAnchor.id);
      newNodes.push(startedAnchor);
    }
  }

  // A new edition whose issues are all in a title on the map, or that holds
  // one already there, isn't added: the map keeps what it has. Between new
  // editions, the bigger one stays. Either way the title means the one kept.
  const fixed = new Set([...existingGraph.nodes.map((n) => n.id), ...(startedAnchor ? [startedAnchor.id] : [])]);
  const into = collectedEditions([...existingGraph.nodes, ...newNodes], fixed);
  const folded = foldEditions([...existingGraph.nodes, ...newNodes], into);
  droppedHere.push(...folded.dropped);
  for (const [key, id] of titleToId) if (into.has(id)) titleToId.set(key, into.get(id));
  const baseNodes = folded.nodes.filter((n) => existingGraph.nodes.some((o) => o.id === n.id));
  newNodes = folded.nodes.filter((n) => !baseNodes.includes(n));
  newNodeIds = newNodeIds.filter((id) => !into.has(id));
  if (startedAnchor) startedAnchor = newNodes.find((n) => n.id === startedAnchor.id);

  const existingEdgeKeys = new Set(
    existingGraph.edges.map((e) => `${e.source}->${e.target}`),
  );

  const newEdges = [];
  for (const re of relatedEdges) {
    const srcId = titleToId.get(normalizeTitle(re.sourceTitle));
    const tgtId = titleToId.get(normalizeTitle(re.targetTitle));
    const text = `${re.sourceTitle} → ${re.targetTitle}`;
    if (!srcId || !tgtId) {
      droppedHere.push({ kind: 'connection', text, reason: 'A title in it matches nothing on the map' });
      continue;
    }
    if (srcId === tgtId) {
      droppedHere.push({ kind: 'connection', text, reason: 'Both titles are now one collected edition' });
      continue;
    }

    const key = `${srcId}->${tgtId}`;
    const reverseKey = `${tgtId}->${srcId}`;
    if (existingEdgeKeys.has(key) || existingEdgeKeys.has(reverseKey)) {
      droppedHere.push({ kind: 'connection', text, reason: 'These titles are already connected' });
      continue;
    }

    existingEdgeKeys.add(key);
    const type = EDGE_TYPES.includes(re.type) ? re.type : 'leads-to';
    newEdges.push({
      source: srcId,
      target: tgtId,
      type,
      kind: edgeKind(type),
      label: re.label || '',
      trace: { origin: 'model', request: requestIndex, modelSource: re.sourceTitle, modelTarget: re.targetTitle, modelType: re.modelType ?? re.type, why: re.why || '' },
    });
  }

  // New nodes the model left unattached to the existing graph (directly or via
  // other new nodes) would float free, so anchor each such group to the
  // expanded node that shares its seed (or the first one). A new seed's
  // titles hang off that seed instead, in its own region.
  if (sourceNodes.length > 0) {
    const attached = new Set([...baseNodes.map((n) => n.id), ...(startedAnchor ? [startedAnchor.id] : [])]);
    const spread = () => {
      let grew = true;
      while (grew) {
        grew = false;
        for (const e of newEdges) {
          if (attached.has(e.source) !== attached.has(e.target)) {
            attached.add(e.source);
            attached.add(e.target);
            grew = true;
          }
        }
      }
    };
    spread();
    for (const node of newNodes) {
      if (attached.has(node.id)) continue;
      const ownSeed = startedAnchor && node.seedIds.includes(startedSeed.id);
      const anchor = ownSeed
        ? startedAnchor
        : sourceNodes.find((s) => s.seedIds?.some((sid) => node.seedIds.includes(sid))) || sourceNodes[0];
      newEdges.push({ source: anchor.id, target: node.id, type: 'branches-from', kind: 'enh', label: '', trace: { origin: ownSeed ? 'new-seed-link' : 'expansion-link' } });
      attached.add(node.id);
      spread();
    }
  }

  if (startedSeed) ensureEssentials(startedSeed, newNodes);
  const edges = linkSeeds([...baseNodes, ...newNodes], [...existingGraph.edges, ...newEdges]);
  const nodes = demotePrequels([...baseNodes, ...newNodes], edges);
  // Titles of an existing seed join its path; the new seed's titles make up
  // a path of their own, and a crossover between them goes on both.
  const oldSeedIds = new Set(oldSeeds.map((s) => s.id));
  const joining = newNodes.filter((n) => !n.anchor && n.seedIds.some((sid) => oldSeedIds.has(sid)));
  let paths = placeOnPaths(existingGraph.paths || [], joining, edges, nodes);
  const startedPath = startedSeed && newSeedPath(startedSeed, newNodes, nodes, edges, paths, requestIndex);
  if (startedPath) paths = [...paths, startedPath];
  paths = placePrequels(paths, edges);
  return {
    graph: {
      ...existingGraph,
      seeds,
      nodes,
      edges: orientEdges(linkPathSteps(paths, nodes, edges), paths),
      paths,
      trace: {
        ...existingGraph.trace,
        requests: [...(existingGraph.trace?.requests || []), ...(request ? [request] : [])],
        dropped: [...(existingGraph.trace?.dropped || []), ...droppedHere],
      },
    },
    newNodeIds,
  };
}
