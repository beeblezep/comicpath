import { useMemo, useState } from 'react';
import { buildReport } from '../../lib/debugReport';
import { CAN_SAVE_DEBUG_FOLDER, debugFileName, saveDebugFolder, saveFile } from '../../lib/saveFile';

const TABS = [
  { id: 'titles', label: 'Titles' },
  { id: 'edges', label: 'Connections' },
  { id: 'paths', label: 'Paths' },
  { id: 'checks', label: 'Checks' },
  { id: 'chat', label: 'Chat' },
];

const FORMAT_LABEL = { issues: 'Single issues', collected: 'Collected editions' };

function clock(at) {
  return at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
}

const STATUS_LABEL = {
  line: 'On line',
  available: 'Not added',
  skipped: 'Skipped',
  hidden: 'Not drawn',
  off: 'Off path',
};

function Steps({ steps }) {
  return (
    <ul className="debug-steps">
      {steps.map((s, i) => (
        <li key={i} className={`debug-step is-${s.source}`}>
          <span className="debug-step-label">{s.label}</span>
          {s.text}
        </li>
      ))}
    </ul>
  );
}

function CategoryTag({ category }) {
  return <span className={`debug-tag is-${category}`}>{category}</span>;
}

function TitleLink({ id, byId, onPick }) {
  return <button type="button" className="debug-link" onClick={(e) => { e.stopPropagation(); onPick(id); }}>{byId.get(id)?.title || id}</button>;
}

/* What's behind one title: its category, its neighbours, its paths. */
function TitlePane({ title, byId, onPick, onClose }) {
  const connection = (e, other, label) => (
    <div key={e.key} className="debug-card">
      <div className="debug-card-head">
        <span className="debug-muted">{label}</span>
        <TitleLink id={other} byId={byId} onPick={onPick} />
        <span className="debug-tag">{e.type}</span>
        {e.flipped && <span className="debug-tag is-warn">reversed</span>}
        {e.contradicted && <span className="debug-tag is-warn">contradicts path</span>}
      </div>
      <Steps steps={e.steps} />
    </div>
  );

  return (
    <aside className="debug-side" aria-label={`Debug for ${title.title}`}>
      <div className="debug-side-head">
        <h3 className="debug-side-title">{title.title}</h3>
        <button type="button" className="icon-btn" aria-label="Close title" onClick={onClose}>×</button>
      </div>

      <section className="debug-section">
        <h3>Category: <CategoryTag category={title.category} /></h3>
        <Steps steps={title.categorySteps} />
        {title.request && (
          <details>
            <summary className="debug-muted">What the model was asked</summary>
            <p className="debug-rule">
              {[
                `${title.request.kind}: ${title.request.query || '(no prompt)'}`,
                ...(title.request.titles ? [`Expanded from: ${title.request.titles.join(', ')}`] : []),
                ...title.categoryRules,
              ].join('\n\n')}
            </p>
          </details>
        )}
      </section>

      <section className="debug-section">
        <h3>Published?</h3>
        <div>{title.verify.summary}</div>
        {title.verify.runs.map((r, i) => (
          <div key={i} className="debug-card">
            <div className="debug-card-head">
              <strong>{r.text}</strong>
              <span className="debug-muted">{r.source}</span>
              <span className={`debug-tag${r.status === 'contradicted' ? ' is-warn' : r.status === 'unchecked' ? ' is-skip' : ''}`}>{r.status}</span>
            </div>
            {r.detail && <div className="debug-muted">{r.detail}</div>}
          </div>
        ))}
      </section>

      <section className="debug-section">
        <h3>Read before this ({title.before.length})</h3>
        {title.before.length === 0 && <div className="debug-muted">No connection puts anything before it.</div>}
        {title.before.map((e) => connection(e, e.source, 'After'))}
      </section>

      <section className="debug-section">
        <h3>Read after this ({title.after.length})</h3>
        {title.after.length === 0 && <div className="debug-muted">No connection puts anything after it.</div>}
        {title.after.map((e) => connection(e, e.target, 'Before'))}
      </section>

      <section className="debug-section">
        <h3>Place on the map</h3>
        <div>{title.placement}</div>
      </section>

      <section className="debug-section">
        <h3>Reading paths</h3>
        <div className="debug-muted">{title.canvas.text}</div>
        {title.membership.length === 0 && <div className="debug-muted">This map has no reading paths.</div>}
        {title.membership.map((m) => (
          <div key={m.pathId} className="debug-card">
            <div className="debug-card-head">
              <strong>{m.pathId} · {m.name}</strong>
              <span className={`debug-tag${m.status === 'off' ? ' is-skip' : ''}`}>
                {STATUS_LABEL[m.status]}{m.step ? ` · step ${m.step}` : ''}
              </span>
            </div>
            <div>{m.why}</div>
            {m.view && <div className="debug-muted">{m.view}</div>}
          </div>
        ))}
      </section>
    </aside>
  );
}

function TitlesTab({ titles, selected, onPick }) {
  return (
    <table className="debug-table">
      <thead>
        <tr><th>Title</th><th>Category</th><th>Model said</th><th>Paths</th><th>Canvas</th><th>Model’s reason</th></tr>
      </thead>
      <tbody>
        {titles.map((t) => (
          <tr key={t.id} className={`is-row${t.id === selected ? ' is-on' : ''}`} onClick={() => onPick(t.id)}>
            <td><strong>{t.title}</strong><div className="debug-muted">{[t.year, t.seeds.join(' + ')].filter(Boolean).join(' · ')}</div></td>
            <td><CategoryTag category={t.category} />{t.changedByRule && <div><span className="debug-tag is-warn">changed by rule</span></div>}</td>
            <td className="debug-muted">{t.modelCategory ?? '—'}</td>
            <td>
              <div className="debug-tags">
                {t.membership.map((m) => (
                  <span key={m.pathId} className={`debug-tag${m.status === 'off' ? ' is-skip' : ''}`} title={m.why}>
                    {m.pathId}: {m.step ? `#${m.step} ` : ''}{STATUS_LABEL[m.status]}
                  </span>
                ))}
              </div>
            </td>
            <td className="debug-muted">{t.canvas.text}</td>
            <td>{t.categoryWhy || <span className="debug-muted">None given</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EdgesTab({ edges, byId, selected, onPick }) {
  return (
    <table className="debug-table">
      <thead>
        <tr><th>Read first</th><th>Then</th><th>Type</th><th>Origin</th><th>Why this order</th></tr>
      </thead>
      <tbody>
        {edges.map((e) => (
          <tr key={e.key} className={e.source === selected || e.target === selected ? 'is-on' : ''}>
            <td><TitleLink id={e.source} byId={byId} onPick={onPick} /></td>
            <td><TitleLink id={e.target} byId={byId} onPick={onPick} /></td>
            <td><span className="debug-tag">{e.type}</span></td>
            <td className="debug-muted">{e.origin}</td>
            <td>
              <div className="debug-tags">
                {e.flipped && <span className="debug-tag is-warn">reversed</span>}
                {e.contradicted && <span className="debug-tag is-warn">contradicts path</span>}
              </div>
              <Steps steps={e.steps} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PathsTab({ paths, byId, selected, onPick }) {
  if (paths.length === 0) return <div className="debug-empty">This map has no reading paths. Checks says why.</div>;
  return paths.map((p) => (
    <section key={p.id} className="debug-path">
      <h3>{p.id} · {p.name}{p.seed ? <span className="debug-muted"> · seed: {p.seed}</span> : null}</h3>
      <table className="debug-table">
        <thead>
          <tr><th>#</th><th>Title</th><th>Status</th><th>Why on this path</th><th>Why at this step</th></tr>
        </thead>
        <tbody>
          {p.steps.map((s) => (
            <tr key={s.id} className={s.id === selected ? 'is-on' : ''}>
              <td className="debug-muted">{s.n}</td>
              <td><TitleLink id={s.id} byId={byId} onPick={onPick} /></td>
              <td><span className="debug-tag" title={s.view}>{STATUS_LABEL[s.status]}</span></td>
              <td>{s.how}</td>
              <td>{s.order}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  ));
}

function ChecksTab({ checks, requests, byId, onPick }) {
  return (
    <>
      {checks.length === 0 && <div className="debug-empty">Nothing looks wrong.</div>}
      {checks.map((c, i) => (
        <div key={i} className="debug-check">
          <span className={`debug-tag${c.level === 'warn' ? ' is-warn' : ''}`}>{c.level}</span>
          <div>
            {c.text}
            {c.ids.length > 0 && (
              <div className="debug-tags">
                {c.ids.map((id) => <TitleLink key={id} id={id} byId={byId} onPick={onPick} />)}
              </div>
            )}
          </div>
        </div>
      ))}
      <section className="debug-section" style={{ marginTop: 24 }}>
        <h3>Requests behind this map ({requests.length})</h3>
        {requests.map((r, i) => (
          <div key={i} className="debug-card">
            <strong>{i + 1}. {r.kind}{r.mode ? ` · ${r.mode}` : ''}{r.format ? ` · ${r.format}` : ''}</strong>
            <div>{r.query || <span className="debug-muted">No prompt</span>}</div>
            {r.titles && <div className="debug-muted">Expanded from: {r.titles.join(', ')}</div>}
          </div>
        ))}
      </section>
    </>
  );
}

function Outcome({ entry }) {
  if (entry.status === 'error') return <span className="debug-tag is-warn">error: {entry.error}</span>;
  if (entry.status === 'done') return <span className="debug-tag">done · +{entry.added ?? 0} {entry.kind === 'clarify' ? 'titles' : 'nodes'}</span>;
  return <span className="debug-tag is-skip">{entry.status}</span>;
}

/* The chat as the reader saw it, plus what each turn resolved to. */
function ChatTab({ chat, byId, onPick }) {
  const { history, intro, question, formatQuestion } = chat;
  const titleOrText = (id, fallback) => (byId.has(id)
    ? <TitleLink key={id} id={id} byId={byId} onPick={onPick} />
    : <span key={id} className="debug-muted">{fallback || id} (no longer on the map)</span>);

  return (
    <>
      {history.length === 0 && <div className="debug-empty">Nothing in the chat yet. History lasts for this page session only.</div>}
      {history.map((e, i) => (
        <div key={e.id} className="debug-card" style={{ marginBottom: 8 }}>
          <div className="debug-card-head">
            <strong>{i + 1}. {e.kind === 'clarify' ? 'Search' : 'Expansion'}</strong>
            <span className="debug-muted">{clock(e.at)}</span>
            {e.source && <span className="debug-tag">{e.source}</span>}
            {e.format && <span className="debug-tag">{FORMAT_LABEL[e.format] || e.format}</span>}
            {e.mode && <span className="debug-tag">mode: {e.mode}</span>}
            <Outcome entry={e} />
          </div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{e.prompt || <span className="debug-muted">No prompt</span>}</div>

          {e.answers?.map((a, j) => (
            <div key={j} className="debug-step is-model">
              <span className="debug-step-label">Question {j + 1}{a.kind ? ` · ${a.kind}` : ''}</span>
              {a.question}
              {a.options?.length > 0 && (
                <div className="debug-muted">Offered: {a.options.map((o) => o.label + (o.hint ? ` (${o.hint})` : '')).join(' · ')}</div>
              )}
              <div>→ {a.answer}{a.options && !a.options.some((o) => o.label === a.answer) ? <span className="debug-muted"> (typed)</span> : null}</div>
            </div>
          ))}

          {e.seeds && (
            <div className="debug-step is-rule">
              <span className="debug-step-label">Resolved seeds</span>
              {e.seeds.map((s) => <div key={s.id}>{s.id} · {s.name} ({s.type}{s.members?.length ? `: ${s.members.join(', ')}` : ''})</div>)}
            </div>
          )}

          {e.nodeIds && (
            <div className="debug-step">
              <span className="debug-step-label">Expanded from</span>
              <div className="debug-tags">{e.nodeIds.map((id, j) => titleOrText(id, e.nodeTitles?.[j]))}</div>
            </div>
          )}

          {e.note && (
            <div className="debug-step is-model">
              <span className="debug-step-label">Model’s note</span>
              {e.note}
            </div>
          )}
        </div>
      ))}

      {(question || formatQuestion) && (
        <section className="debug-section" style={{ marginTop: 16 }}>
          <h3>Waiting on the reader</h3>
          {question && (
            <div className="debug-card">
              <strong>{question.kind}: {question.text}</strong>
              <div className="debug-muted">Options: {question.options.map((o) => o.label).join(' · ') || 'none'}</div>
            </div>
          )}
          {formatQuestion && (
            <div className="debug-card">
              <strong>Single issues or collected editions?</strong>
              <div className="debug-muted">For “{formatQuestion.prompt || 'no prompt'}”</div>
            </div>
          )}
        </section>
      )}

      {intro && (
        <section className="debug-section" style={{ marginTop: 16 }}>
          <h3>Map intro (graph.note)</h3>
          <div>{intro}</div>
        </section>
      )}
    </>
  );
}

/**
 * Full-screen debug report for the current map: the whole canvas in tabs, and
 * one title's reasons in the side pane. initialId opens straight on a title.
 */
export function DebugView({ graph, state, hidden, layout, initialId, chat, snapshot, onClose }) {
  const [tab, setTab] = useState('titles');
  const [selected, setSelected] = useState(initialId);
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [saved, setSaved] = useState(null); // null, 'busy', 'failed', or the folder saved to

  const report = useMemo(() => buildReport(graph, state, hidden, layout), [graph, state, hidden, layout]);
  const { byId } = report;

  const q = filter.trim().toLowerCase();
  const titleMatches = (id) => !q || (byId.get(id)?.title || '').toLowerCase().includes(q);
  const titles = report.titles.filter((t) => titleMatches(t.id));
  const edges = report.edges.filter((e) => titleMatches(e.source) || titleMatches(e.target));
  const paths = report.paths
    .map((p) => ({ ...p, steps: p.steps.filter((s) => titleMatches(s.id)) }))
    .filter((p) => !q || p.steps.length > 0);
  const checks = report.checks.filter((c) => !q || c.text.toLowerCase().includes(q));
  const history = (chat?.history || []).filter((e) => !q
    || (e.prompt || '').toLowerCase().includes(q)
    || (e.nodeTitles || []).some((t) => t.toLowerCase().includes(q)));
  const warnings = report.checks.filter((c) => c.level === 'warn').length;
  const counts = { titles: titles.length, edges: edges.length, paths: paths.length, checks: warnings, chat: history.length };
  const current = report.titles.find((t) => t.id === selected);

  const reportJson = () => {
    const { titles: allTitles, edges: allEdges, paths: allPaths, checks: allChecks, requests } = report;
    return JSON.stringify({
      report: { titles: allTitles, edges: allEdges, paths: allPaths, checks: allChecks, requests },
      chat: chat || null,
      graph,
    }, null, 2);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reportJson());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: nothing to do but leave the label alone */ }
  };

  const downloadJson = async () => {
    setSaveFailed(false);
    try {
      await saveFile(debugFileName(graph, 'debug', 'json'), 'application/json', () => new Blob([reportJson()], { type: 'application/json' }));
    } catch {
      setSaveFailed(true);
    }
  };

  // The report and a picture of the canvas, together in the next debug folder.
  const saveFolder = async () => {
    setSaved('busy');
    try {
      const files = [{ name: debugFileName(graph, 'debug', 'json'), blob: new Blob([reportJson()], { type: 'application/json' }) }];
      if (snapshot) files.push({ name: debugFileName(graph, 'canvas', 'png'), blob: await snapshot() });
      setSaved(await saveDebugFolder(files));
    } catch {
      setSaved('failed');
    }
  };

  return (
    <div className="debug-view" role="dialog" aria-label="Debug view" onClick={(e) => e.stopPropagation()}>
      <header className="debug-head">
        <div className="debug-head-row">
          <h2 className="debug-title">Debug · why the map looks like this</h2>
          <input
            className="debug-filter"
            type="search"
            placeholder="Filter by title"
            aria-label="Filter by title"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {CAN_SAVE_DEBUG_FOLDER && (
            <button type="button" className="metro-btn is-primary" disabled={saved === 'busy'} onClick={saveFolder}>
              {saved === 'busy' ? 'Saving…' : saved === 'failed' ? 'Save failed' : saved ? `Saved to ${saved}` : 'Save'}
            </button>
          )}
          <button type="button" className="metro-btn" onClick={copy}>{copied ? 'Copied' : 'Copy JSON'}</button>
          <button type="button" className="metro-btn" onClick={downloadJson}>{saveFailed ? 'Download failed' : 'Download JSON'}</button>
          <button type="button" className="metro-btn" onClick={onClose}>← Back to map</button>
        </div>
        <div className="debug-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`debug-tab${tab === t.id ? ' is-on' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}<span className="debug-count">{t.id === 'checks' ? `${counts.checks} warn` : counts[t.id]}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="debug-body">
        <div className="debug-main">
          {tab === 'titles' && <TitlesTab titles={titles} selected={selected} onPick={setSelected} />}
          {tab === 'edges' && <EdgesTab edges={edges} byId={byId} selected={selected} onPick={setSelected} />}
          {tab === 'paths' && <PathsTab paths={paths} byId={byId} selected={selected} onPick={setSelected} />}
          {tab === 'checks' && <ChecksTab checks={checks} requests={report.requests} byId={byId} onPick={setSelected} />}
          {tab === 'chat' && <ChatTab chat={{ question: null, formatQuestion: null, intro: null, ...chat, history }} byId={byId} onPick={setSelected} />}
        </div>
        {current && <TitlePane title={current} byId={byId} onPick={setSelected} onClose={() => setSelected(null)} />}
      </div>
    </div>
  );
}
