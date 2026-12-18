import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import '../../styles/map.css';
import { EDGE_LABELS, seedNodeIds, slugify } from '../../lib/model';
import { CARD_H, computeMetroLayout, connectorPaths, joinRoute, pathRoute, trayLabelRect, trayTrunk } from '../../lib/metroLayout';
import {
  hiddenIds, isIn, keptCards, pathCards, pathChanged, readingRows, relations, summaryText, toggleKind,
} from '../../lib/readingPaths';
import { useMapState } from '../../hooks/useMapState';
import { useCanvasZoom } from '../../hooks/useCanvasZoom';
import { canvasSnapshot } from '../../lib/canvasSnapshot';
import { debugFileName, saveFile } from '../../lib/saveFile';
import { ChatDrawer } from '../ChatDrawer';
import { TitleCard } from './TitleCard';
import { SeedRegion } from './SeedRegion';
import { ExpansionTray } from './ExpansionTray';
import { Connector, ConnectorLabel, ConnectorMarkers } from './Connector';
import { PathBand, PathTrace } from './PathLine';
import { PathContinue, PathPill } from './PathPill';
import { Legend } from './Legend';
import { TitleDetails } from './TitleDetails';
import { ReadingView } from './ReadingView';
import { DebugView } from './DebugView';

const MARKER_ID = 'metro-arrow';

// The debug view is for building the app: on in dev, or with ?debug in the URL.
const DEBUG_ENABLED = import.meta.env.DEV || new URLSearchParams(window.location.search).has('debug');

// Connector labels are centred pills; two closer than this would overlap.
const LABEL_W = 120;
const LABEL_H = 28;

// Labels for the selected title's connectors, told from its side: a title
// read before it leads up to it, one read after directly follows it. Labels
// are kept clear of each other: one that would sit on a label saying the same
// thing is dropped, any other is nudged down until it is clear.
function placeLabels(edges, connectors, sel) {
  const placed = [];
  const hits = (x, y) => placed.find((p) => Math.abs(p.x - x) < LABEL_W && Math.abs(p.y - y) < LABEL_H);
  for (const [i, e] of edges.entries()) {
    if (e.source !== sel && e.target !== sel) continue;
    const text = e.target === sel ? EDGE_LABELS.before : EDGE_LABELS.after;
    const { mid } = connectors[i];
    let y = mid.y;
    let hit = hits(mid.x, y);
    if (hit?.text === text) continue;
    while (hit) {
      y = hit.y + LABEL_H;
      hit = hits(mid.x, y);
    }
    placed.push({ e, text, x: mid.x, y });
  }
  return placed;
}

// Room taken by a region's name and by a path's pill, for routing connectors
// around them (a pill's width is estimated from its text).
const REGION_HEADER_H = 44;
const PILL_H = 28;
const PILL_PAD = 24;
const PILL_CHAR_W = 7.4;
// The Reset button beside a changed path's pill, and the gap between them.
const RESET_W = 72;
const PILL_GAP = 6;

function toggleLabel(node, kind, inPath, pathName) {
  const t = node.title;
  if (kind === 'adds') return inPath ? `Take ${t} off ${pathName}` : `Add ${t} to ${pathName}`;
  if (kind === 'skip') return inPath ? `Skip ${t} in your reading path` : `Put ${t} back in your reading path`;
  return inPath ? `Remove ${t} from the map` : `Put ${t} back on the map`;
}

function actionLabel(kind, isInPath, pathName) {
  if (kind === 'adds') return isInPath ? `Remove from ${pathName}` : `Add to ${pathName}`;
  if (kind === 'skip') return isInPath ? 'Skip in reading path' : 'Put back in reading path';
  return isInPath ? 'Remove from the map' : 'Put back on the map';
}

/**
 * The reading-path map: titles grouped by seed, connectors for reading order,
 * metro lines for the suggested reading paths, plus the legend, the details
 * drawer, the reading view and the chat drawer for expanding.
 */
export function MetroMap({
  graph, readingList, alreadyRead, onClose, onExpand, onExpandMany, expandedIds, expandingIds,
  history, versions, format, onSetFormat, formatQuestion, onAnswerFormat, onCancelFormat, onNewPath,
  title, intro, placeholder, search,
}) {
  const map = useMapState(graph);
  const [chatOpen, setChatOpen] = useState(true);
  const [debug, setDebug] = useState(null); // null, or { id } of the title to open on
  // An expansion to highlight while its chat entry or a card's Show/Hide
  // expanded is hovered: null, or { sourceIds, addedIds } as Sets.
  const [hl, setHl] = useState(null);
  // The expanded title whose tray or card is hovered, to light its tray.
  const [hoverTray, setHoverTray] = useState(null);
  const [snapshot, setSnapshot] = useState(null); // null, 'busy' or 'failed'
  const scrollRef = useRef(null);
  const canvasRef = useRef(null);
  const zoom = useCanvasZoom(scrollRef);
  const paths = useMemo(() => graph.paths || [], [graph.paths]);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  const { collapsed, removed, adds, showSkipped } = map;
  const hidden = useMemo(
    () => hiddenIds(graph, { collapsed, removed, adds, showSkipped }),
    [graph, collapsed, removed, adds, showSkipped],
  );
  const visibleNodes = useMemo(() => graph.nodes.filter((n) => !hidden.has(n.id)), [graph.nodes, hidden]);
  const visibleEdges = useMemo(
    () => graph.edges.filter((e) => !hidden.has(e.source) && !hidden.has(e.target)),
    [graph.edges, hidden],
  );
  const cardIds = useMemo(() => visibleNodes.map((n) => n.id), [visibleNodes]);

  // The layout only depends on what is drawn, so skipping or adding a title
  // never moves anything; essential titles on a path form each main line.
  const layout = useMemo(() => {
    const mainLines = paths.map((p) => ({
      ...p,
      nodeIds: p.nodeIds.filter((id) => !hidden.has(id) && byId.get(id)?.category === 'essential'),
    }));
    // Add-ons count too, so an expansion's titles sit in the order the path reads them.
    const fullPaths = paths.map((p) => p.nodeIds);
    return computeMetroLayout(visibleNodes, visibleEdges, mainLines, graph.seeds, { fullPaths });
  }, [visibleNodes, visibleEdges, paths, hidden, byId, graph.seeds]);

  // A tray straight across from the title it was expanded from gets one
  // connector to it, standing for those from that title to each title in it.
  const trunks = useMemo(() => layout.families.map((f) => {
    const t = trayTrunk(layout.pos, f);
    if (!t) return null;
    const stands = (e) => (f.dir === 'under'
      ? e.source === f.parentId && f.ids.includes(e.target)
      : e.target === f.parentId && f.ids.includes(e.source));
    const edges = visibleEdges.filter(stands);
    return edges.length > 0 ? { f, ...t, edges, kind: edges.some((e) => e.kind === 'rec') ? 'rec' : 'enh' } : null;
  }).filter(Boolean), [layout, visibleEdges]);
  const drawnEdges = useMemo(() => {
    const inTrunk = new Set(trunks.flatMap((t) => t.edges));
    return visibleEdges.filter((e) => !inTrunk.has(e));
  }, [visibleEdges, trunks]);

  const state = { skip: map.skip, adds: map.adds, removed: map.removed, pins: map.pins };
  const cardsByPath = Object.fromEntries(paths.map((p) => [p.id, pathCards(p, byId, map, hidden)]));
  const keptByPath = Object.fromEntries(paths.map((p) => [p.id, keptCards(cardsByPath[p.id], map)]));
  const active = paths.map((p) => p.id).filter((k) => map.pins[k] || map.hover === k);
  const sel = map.sel && !hidden.has(map.sel) ? map.sel : null;
  const infoNode = map.info && !hidden.has(map.info) ? byId.get(map.info) : null;
  const anyPinned = paths.some((p) => map.pins[p.id]);
  const hlIds = hl && new Set([...hl.sourceIds, ...hl.addedIds]);
  // Each expanded title and the titles in its tray → that title, to light the tray on hover.
  const trayOf = new Map(layout.families.flatMap((f) => [[f.parentId, f.parentId], ...f.ids.map((id) => [id, f.parentId])]));

  // What is lit: the active paths' titles, or the selection and its neighbours.
  const inActive = new Set(active.flatMap((k) => cardsByPath[k]));
  const linked = new Set(sel ? [sel] : []);
  if (sel) for (const e of visibleEdges) {
    if (e.source === sel) linked.add(e.target);
    if (e.target === sel) linked.add(e.source);
  }
  const steps = new Map();
  if (active.length > 0) {
    const seq = [];
    for (const k of active) for (const id of cardsByPath[k]) if (!seq.includes(id)) seq.push(id);
    seq.filter((id) => !map.skip[id]).forEach((id, i) => steps.set(id, i + 1));
  }

  const edgeOpacity = (a, b) => {
    if (hlIds) return hlIds.has(a) && hlIds.has(b) ? 1 : 0.12;
    if (active.length > 0) return inActive.has(a) && inActive.has(b) ? (map.skip[a] || map.skip[b] ? 0.45 : 1) : 0.12;
    if (sel) return a === sel || b === sel ? 1 : 0.12;
    return 1;
  };

  // Routes, pills and the Continue hand-off for each path.
  const firstCounts = new Map();
  const routes = paths.map((p) => {
    const kept = keptByPath[p.id];
    if (kept.length === 0) return { path: p, route: null };
    const i = firstCounts.get(kept[0]) || 0;
    firstCounts.set(kept[0], i + 1);
    const route = pathRoute(layout.pos, kept, cardIds, i);
    // With several paths lit the steps count through them in turn, so a later
    // one's line carries on from the last title already counted, through only
    // its new titles. Its pill keeps its own lead-in.
    const j = active.indexOf(p.id);
    if (j <= 0) return { path: p, route, trace: joinRoute(route) };
    const counted = [];
    for (const k of active.slice(0, j)) for (const id of keptByPath[k]) if (!counted.includes(id)) counted.push(id);
    const fresh = kept.filter((id) => !counted.includes(id));
    if (counted.length === 0 || fresh.length === 0) return { path: p, route: { ...route, segments: route.segments.slice(0, 1) }, trace: null };
    const onward = pathRoute(layout.pos, [counted.at(-1), ...fresh], cardIds).segments.slice(1);
    return { path: p, route: { ...route, segments: [route.segments[0], ...onward] }, trace: joinRoute({ segments: onward }) };
  });
  const bandOpacity = (key) => (seg) => {
    if (active.length > 0) {
      const inU = seg.u === null ? active.includes(key) : inActive.has(seg.u);
      return inU && inActive.has(seg.v) ? 1 : 0.12;
    }
    if (sel) return seg.u === sel || seg.v === sel ? 1 : 0.12;
    return 1;
  };
  const lastActive = active.length > 0 ? paths.findIndex((p) => p.id === active[active.length - 1]) : -1;
  const nextPath = lastActive >= 0 ? paths[lastActive + 1] : null;
  const continueAt = nextPath && !active.includes(nextPath.id) && keptByPath[paths[lastActive].id].length > 0
    ? layout.pos.get(keptByPath[paths[lastActive].id].at(-1))
    : null;

  const summary = summaryText({ active, paths, cardsByPath, byId, state, sel, edges: visibleEdges });
  // Routing is the slow part, so it waits for the cards or the kept titles to
  // change. Connectors go around region headers and path pills, and keep off
  // the path lines.
  const keptKey = JSON.stringify(keptByPath);
  const resetKey = paths.filter((p) => pathChanged(p, byId, map)).map((p) => p.id).join('|');
  const connectors = useMemo(() => {
    const kept = JSON.parse(keptKey);
    const withReset = new Set(resetKey.split('|'));
    const bands = [];
    const blocks = layout.regions.map((r) => ({ x: r.x, y: r.y, w: r.w, h: REGION_HEADER_H }));
    for (const f of layout.families) blocks.push(trayLabelRect(f));
    // Other connectors keep off the trunks as they do the path lines.
    for (const t of trunks) bands.push({ u: null, v: null, d: t.d });
    const firsts = new Map();
    for (const p of paths) {
      if (kept[p.id].length === 0) continue;
      const i = firsts.get(kept[p.id][0]) || 0;
      firsts.set(kept[p.id][0], i + 1);
      const { start, segments } = pathRoute(layout.pos, kept[p.id], cardIds, i);
      bands.push(...segments);
      // The pill and its Reset are centred together on start.x.
      const w = PILL_PAD + PILL_CHAR_W * `Start here · ${p.name}`.length
        + (withReset.has(p.id) ? PILL_GAP + RESET_W : 0);
      blocks.push({ x: start.x - w / 2, y: start.y, w, h: PILL_H });
    }
    return connectorPaths(layout.pos, drawnEdges, bands, blocks);
  }, [layout, drawnEdges, trunks, paths, cardIds, keptKey, resetKey]);
  // A trunk is labelled for the selected title at either end of it, as the
  // connector from the expanded title to that one would be.
  const trunkLabels = sel ? trunks.flatMap((t) => {
    const e = t.edges.find((x) => x.source === sel || x.target === sel)
      || (sel === t.f.parentId ? t.edges[0] : null);
    return e ? [{ e, c: t }] : [];
  }) : [];
  const labels = sel
    ? placeLabels([...drawnEdges, ...trunkLabels.map((l) => l.e)], [...connectors, ...trunkLabels.map((l) => l.c)], sel)
    : [];
  const skippedCount = graph.nodes.filter((n) => !n.anchor && ((n.category === 'skip' && !map.adds[n.id]) || map.removed[n.id])).length;

  const handleSelect = useCallback((id, e) => {
    if (e?.shiftKey || e?.metaKey) map.toggleChat(id);
    else map.select(id);
  }, [map]);

  // Older chat entries didn't record what they added; titles found from
  // exactly the same selection stand in for them.
  const hoverEntry = useCallback((entry) => {
    if (!entry) { setHl(null); return; }
    const from = new Set(entry.nodeIds);
    const addedIds = entry.addedIds || graph.nodes
      .filter((n) => n.fromIds?.length === from.size && n.fromIds.every((id) => from.has(id)))
      .map((n) => n.id);
    setHl({ sourceIds: from, addedIds: new Set(addedIds) });
  }, [graph.nodes]);

  const hoverExpanded = useCallback((id) => {
    if (!id) { setHl(null); return; }
    const addedIds = graph.nodes.filter((n) => n.fromIds?.includes(id)).map((n) => n.id);
    setHl({ sourceIds: new Set([id]), addedIds: new Set(addedIds) });
  }, [graph.nodes]);

  const handleExpandSeed = useCallback((seed) => {
    const anchor = graph.nodes.find((n) => n.isSeed && n.seedIds[0] === seed.id);
    if (anchor) onExpand(anchor.id);
  }, [graph.nodes, onExpand]);

  const saveSnapshot = async () => {
    setSnapshot(null);
    try {
      await saveFile(debugFileName(graph, 'canvas', 'png'), 'image/png', () => {
        setSnapshot('busy');
        return canvasSnapshot(canvasRef.current);
      });
      setSnapshot(null);
    } catch {
      setSnapshot('failed');
    }
  };

  // The format question is answered in the chat, so it has to be in view.
  useEffect(() => {
    if (formatQuestion) setChatOpen(true);
  }, [formatQuestion]);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  useEffect(() => {
    function onKey(e) {
      if (e.key !== 'Escape') return;
      const tag = e.target?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') { e.target.blur(); return; }
      if (debug) setDebug(null);
      else if (map.rv) map.setRv(false);
      else if (map.info) map.setInfo(null);
      else if (map.sel || Object.values(map.pins).some(Boolean)) map.clearAll();
      else onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [map, onClose, debug]);

  // Details drawer content.
  let details = null;
  if (infoNode) {
    const id = infoNode.id;
    const chips = paths.filter((p) => cardsByPath[p.id].includes(id)).map((p) => (map.skip[id]
      ? { text: `Skipped in ${p.name}` }
      : { text: `${p.name} · step ${keptByPath[p.id].indexOf(id) + 1}`, path: true }));
    for (const e of graph.edges) {
      if (e.type === 'prequel' && e.source === id) chips.push({ text: `Prequel to ${byId.get(e.target)?.title}` });
    }
    const kind = toggleKind(infoNode, paths);
    const pathName = paths.find((p) => p.nodeIds.includes(id))?.name;
    const { before, after } = relations(id, visibleEdges);
    details = {
      chips, before, after,
      action: { label: actionLabel(kind, isIn(infoNode, paths, map), pathName), go: () => map.toggleIn(infoNode) },
    };
  }

  const rvKeys = anyPinned ? paths.filter((p) => map.pins[p.id]).map((p) => p.id) : paths.map((p) => p.id);
  const rvTotal = rvKeys.reduce((sum, k) => sum + keptByPath[k].length, 0);

  return (
    <div className={`metro${chatOpen && onExpandMany ? ' chat-open' : ''}`}>
      <header className="metro-header">
        <div className="metro-heading">
          <h1 className="metro-title">{title || 'Reading path'}</h1>
          <div className="metro-summary">{graph.nodes.length > 0 ? summary : placeholder}</div>
        </div>
        <div className="metro-actions">
          {paths.length > 0 && (
            <button type="button" className="metro-btn is-primary" onClick={() => { map.setRv(true); map.setHover(null); }}>
              Reading view
            </button>
          )}
          {DEBUG_ENABLED && graph.nodes.length > 0 && (
            <button type="button" className="metro-btn" onClick={() => setDebug({ id: null })}>Debug</button>
          )}
          {DEBUG_ENABLED && graph.nodes.length > 0 && (
            <button type="button" className="metro-btn" disabled={snapshot === 'busy'} onClick={saveSnapshot}>
              {snapshot === 'busy' ? 'Saving image…' : snapshot === 'failed' ? 'Image failed' : 'Download image'}
            </button>
          )}
          {(sel || anyPinned) && (
            <button type="button" className="metro-btn is-quiet" onClick={map.clearAll}>Show all connections</button>
          )}
          {onNewPath && <button type="button" className="metro-btn" onClick={onNewPath}>New path</button>}
          <button type="button" className="metro-btn" onClick={onClose}>← Back</button>
        </div>
      </header>

      <div className="metro-body">
        <div className="metro-scroll" ref={scrollRef} onClick={map.clearAll}>
          <div style={{ width: layout.width * zoom, height: layout.height * zoom }}>
          <div className="metro-canvas" ref={canvasRef} style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}>
            {graph.nodes.length === 0 && placeholder && <div className="metro-placeholder">{placeholder}</div>}

            {layout.regions.map((r) => (
              <SeedRegion key={r.key} region={r} dim={!!sel || active.length > 0} onExpandSeed={onExpand ? handleExpandSeed : null} />
            ))}

            {layout.families.map((f) => {
              const lit = hl ? hl.sourceIds.has(f.parentId) : sel === f.parentId || f.ids.includes(sel) || hoverTray === f.parentId;
              const dim = !lit && (!!hlIds || !!sel || active.length > 0);
              return (
                <ExpansionTray
                  key={f.parentId}
                  tray={f}
                  parentTitle={byId.get(f.parentId)?.title}
                  lit={lit}
                  dim={dim}
                  onHover={(on) => setHoverTray(on ? f.parentId : null)}
                  onHide={() => { hoverExpanded(null); map.toggleCollapsed(f.parentId); }}
                  onHoverHide={hoverExpanded}
                />
              );
            })}

            <svg className="metro-layer" width={layout.width} height={layout.height}>
              {routes.map(({ path, route }) => route && (
                <PathBand
                  key={path.id}
                  segments={route.segments}
                  opacityOf={bandOpacity(path.id)}
                  onEnter={() => map.hoverPath(path.id)}
                  onLeave={map.leavePath}
                  onClick={() => map.togglePin(path.id)}
                />
              ))}
              {routes.map(({ path, route, trace }) => route && trace && active.includes(path.id) && (
                <PathTrace key={`${path.id}-${active.join('')}`} d={trace} delay={`${active.indexOf(path.id) * 900}ms`} />
              ))}
            </svg>

            <svg className="metro-layer" width={layout.width} height={layout.height}>
              <ConnectorMarkers id={MARKER_ID} />
              {drawnEdges.map((e, i) => (
                <Connector key={i} d={connectors[i].d} kind={e.kind} opacity={edgeOpacity(e.source, e.target)} markerId={MARKER_ID} />
              ))}
              {trunks.map((t) => (
                <Connector
                  key={`trunk-${t.f.parentId}`}
                  d={t.d}
                  kind={t.kind}
                  opacity={Math.max(...t.edges.map((e) => edgeOpacity(e.source, e.target)))}
                  markerId={MARKER_ID}
                />
              ))}
            </svg>

            {labels.map(({ e, text, x, y }) => (
              <ConnectorLabel key={`${e.source}->${e.target}`} x={x} y={y} text={text} opacity={edgeOpacity(e.source, e.target)} />
            ))}

            {visibleNodes.map((node) => {
              const p = layout.pos.get(node.id);
              const onPath = paths.some((path) => cardsByPath[path.id].includes(node.id));
              const skipped = !!map.skip[node.id] && onPath;
              const set = (node.category === 'skip' && !map.adds[node.id]) || !!map.removed[node.id];
              const kind = toggleKind(node, paths);
              const inPath = isIn(node, paths, map);
              const pathName = paths.find((path) => path.nodeIds.includes(node.id))?.name;
              const hasChildren = graph.nodes.some((n) => n.fromIds?.includes(node.id));
              // With its titles in a tray, Hide is on the tray instead.
              const tray = layout.families.some((f) => f.parentId === node.id);
              const expand = expandingIds?.has(node.id) ? 'expanding'
                : expandedIds?.has(node.id) ? (hasChildren ? (map.collapsed[node.id] ? 'collapsed' : tray ? null : 'shown') : null)
                : 'expand';
              const highlight = hl?.sourceIds.has(node.id) ? 'source' : hl?.addedIds.has(node.id) ? 'added' : null;
              const dim = hlIds ? !hlIds.has(node.id)
                : active.length > 0 ? !inActive.has(node.id) : sel ? !linked.has(node.id) : false;
              return (
                <TitleCard
                  key={node.id}
                  node={node}
                  x={p.x}
                  y={p.y}
                  onPath={onPath}
                  skipped={skipped || set}
                  dim={dim}
                  faded={!dim && (skipped || set)}
                  selected={node.id === sel || node.id === infoNode?.id}
                  inChat={map.chatIds.has(node.id)}
                  isRead={alreadyRead.isRead(slugify(node.title))}
                  inPath={inPath}
                  toggleLabel={toggleLabel(node, kind, inPath, pathName)}
                  expand={onExpand ? expand : null}
                  highlight={highlight}
                  onSelect={handleSelect}
                  onToggle={map.toggleIn}
                  onInfo={(id) => map.setInfo(map.info === id ? null : id)}
                  onExpand={(id) => onExpand(id)}
                  onToggleCollapsed={map.toggleCollapsed}
                  onHoverExpanded={hoverExpanded}
                  onHover={trayOf.has(node.id) ? (on) => setHoverTray(on ? trayOf.get(node.id) : null) : null}
                />
              );
            })}

            {[...steps].map(([id, n]) => {
              const p = layout.pos.get(id);
              return <div key={id} className="step-badge" style={{ left: p.x, top: p.y }}>{n}</div>;
            })}

            {routes.map(({ path, route }) => route && (
              <PathPill
                key={path.id}
                path={path}
                x={route.start.x}
                y={route.start.y}
                pinned={!!map.pins[path.id]}
                onEnter={() => map.hoverPath(path.id)}
                onLeave={map.leavePath}
                onClick={() => map.togglePin(path.id)}
                onReset={pathChanged(path, byId, map) ? map.resetPath : null}
              />
            ))}
            {continueAt && (
              <PathContinue
                next={nextPath}
                x={continueAt.x}
                y={continueAt.y + CARD_H + 10}
                onEnter={() => { if (!map.pins[paths[lastActive].id]) map.hoverPath(paths[lastActive].id); }}
                onLeave={map.leavePath}
                onClick={() => map.pinOnly([...active, nextPath.id])}
              />
            )}
          </div>
          </div>
        </div>

        <Legend showSkipped={map.showSkipped} onToggleSkipped={() => map.setShowSkipped((v) => !v)} skippedCount={skippedCount} />
      </div>

      {infoNode && (
        <TitleDetails
          node={infoNode}
          seeds={graph.seeds}
          byId={byId}
          {...details}
          readingList={readingList}
          alreadyRead={alreadyRead}
          subject={title}
          expandable={!expandedIds?.has(infoNode.id)}
          expanding={!!expandingIds?.has(infoNode.id)}
          onOpen={map.setInfo}
          onClose={() => map.setInfo(null)}
          onExpand={onExpand}
          onDebug={DEBUG_ENABLED ? (id) => setDebug({ id }) : null}
        />
      )}

      {debug && (
        <DebugView
          graph={graph}
          state={map}
          hidden={hidden}
          layout={layout}
          initialId={debug.id}
          chat={{ history: history || [], intro, question: search?.question || null, formatQuestion }}
          snapshot={() => canvasSnapshot(canvasRef.current)}
          onClose={() => setDebug(null)}
        />
      )}

      {map.rv && (
        <ReadingView
          heading={rvKeys.map((k) => paths.find((p) => p.id === k)?.name).filter(Boolean).join(' + ') || 'Reading path'}
          total={rvTotal}
          rows={readingRows({ keys: rvKeys, paths, cardsByPath, byId, state, edges: visibleEdges, seeds: graph.seeds })}
          paths={paths}
          shown={anyPinned ? rvKeys : []}
          onTogglePath={map.togglePin}
          onInfo={(id) => { map.setRv(false); map.setInfo(id); }}
          onRemove={(id) => map.toggleIn(byId.get(id))}
          onClose={() => map.setRv(false)}
        />
      )}

      {onExpandMany && (
        <ChatDrawer
          open={chatOpen}
          onToggle={() => setChatOpen((p) => !p)}
          nodes={graph.nodes}
          selectedIds={map.chatIds}
          onToggleSelect={map.toggleChat}
          onSetSelection={(ids) => map.setChatIds(new Set(ids))}
          onClearSelection={() => map.setChatIds(new Set())}
          seedNodeIds={seedNodeIds(graph)}
          focusedNode={infoNode}
          history={history || []}
          versions={versions}
          intro={intro}
          search={search}
          format={format}
          onSetFormat={onSetFormat}
          formatQuestion={formatQuestion}
          onAnswerFormat={onAnswerFormat}
          onCancelFormat={onCancelFormat}
          busy={!!expandingIds && expandingIds.size > 0}
          onSend={(ids, prompt) => onExpandMany(ids, prompt, 'chat')}
          onHoverEntry={hoverEntry}
        />
      )}
    </div>
  );
}
