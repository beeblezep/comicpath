import { useState, useCallback, useEffect, useRef } from 'react';
import { GRAPH_VERSION } from '../lib/model';

const STORAGE_KEY = 'comicpath_prompt_history';

// Statuses that mean a request was still in flight; after a reload nothing will finish it.
const IN_FLIGHT = new Set(['resolving', 'clarifying', 'loading', 'pending']);

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // History saved under another graph version is dropped along with its path.
    if (parsed.v !== GRAPH_VERSION || !Array.isArray(parsed.entries)) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    const entries = parsed.entries
      // An unanswered format question lived in PathView state, which is gone.
      .filter((e) => e.status !== 'asking')
      .map((e) => (IN_FLIGHT.has(e.status)
        ? { ...e, status: 'error', error: 'Interrupted when the page was closed.' }
        : e));
    return { entries, currentId: parsed.currentId ?? null };
  } catch {
    return null;
  }
}

function save(entries, currentId) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: GRAPH_VERSION, entries, currentId }));
  } catch {
    // Snapshots hold whole graphs and can outgrow the quota; keep the
    // conversation without them rather than lose it.
    try {
      const lean = entries.map(({ snapshot: _, ...e }) => e);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: GRAPH_VERSION, entries: lean, currentId }));
    } catch { /* give up: history stays in memory only */ }
  }
}

// Persisted to localStorage so the chat comes back with the saved path.
// A finished entry carries a `snapshot` of the path it produced (see
// usePathBuilder's snapshot()); `currentId` is the entry whose snapshot is
// on the canvas, i.e. the latest one done or the one last restored.
// Entry kinds:
//   'clarify' — the search that started the path: { prompt, answers[{question, answer, kind, options}], status, seeds?, mode?, note?, added?, error? }
//   'expand'  — a chat or drawer expansion: { prompt, nodeIds, nodeTitles, source, format, status, added?, note?, error? }
export function usePromptHistory() {
  const [initial] = useState(load);
  const [entries, setEntries] = useState(() => initial?.entries || []);
  const [currentId, setCurrentId] = useState(() => initial?.currentId ?? null);
  // Continue numbering past any restored ids so new entries don't collide.
  const counter = useRef(
    (initial?.entries || []).reduce((max, e) => Math.max(max, Number(e.id?.slice(1)) || 0), 0),
  );

  useEffect(() => {
    if (entries.length) save(entries, currentId);
    else localStorage.removeItem(STORAGE_KEY);
  }, [entries, currentId]);

  const add = useCallback((entry) => {
    const id = `h${++counter.current}`;
    setEntries((prev) => [...prev, { ...entry, id, at: Date.now() }]);
    return id;
  }, []);

  const update = useCallback((id, patch) => {
    setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }, []);

  const remove = useCallback((id) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
  }, []);

  const clear = useCallback(() => {
    setEntries([]);
    setCurrentId(null);
  }, []);

  return { entries, currentId, setCurrentId, add, update, remove, clear };
}
