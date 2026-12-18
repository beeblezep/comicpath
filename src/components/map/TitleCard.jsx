import { CARD_W, CARD_H } from '../../lib/metroLayout';
import { CategoryTag } from './CategoryTag';

/**
 * One title on the map. Clicking selects it (shift/⌘-click picks it for the
 * chat); the ± button adds, skips or removes it; ⓘ opens the details drawer.
 * The second line offers Expand, or Show/Hide for titles it already expanded;
 * hovering Show/Hide highlights what that expansion added. Once those titles
 * sit in a tray by the card, Hide is on the tray instead.
 */
export function TitleCard({
  node, x, y, onPath, skipped, dim, faded, selected, inChat, isRead, inPath, toggleLabel,
  expand, highlight, onSelect, onToggle, onInfo, onExpand, onToggleCollapsed, onHoverExpanded, onHover,
}) {
  const classes = [
    'title-card', `cat-${node.category}`,
    onPath && !skipped && 'on-path', skipped && 'is-skipped',
    dim && 'is-dim', faded && 'is-faded', selected && 'is-selected', inChat && 'is-chat',
    highlight && `is-hl-${highlight}`,
  ].filter(Boolean).join(' ');

  return (
    <div
      className={classes}
      style={{ left: x, top: y, width: CARD_W, height: CARD_H }}
      data-card={node.id}
      onMouseEnter={onHover ? () => onHover(true) : undefined}
      onMouseLeave={onHover ? () => onHover(false) : undefined}
    >
      <button
        type="button"
        className="title-card-main"
        aria-pressed={selected}
        onClick={(e) => { e.stopPropagation(); onSelect(node.id, e); }}
      >
        <span className="title-card-title">{node.title}</span>
      </button>
      <span className="title-card-meta">
        <CategoryTag category={node.category} />
        {isRead && <span className="title-card-read">✓ Read</span>}
        {expand === 'expanding' && <span>Expanding…</span>}
        {expand === 'expand' && (
          <button type="button" className="title-card-link" onClick={(e) => { e.stopPropagation(); onExpand(node.id); }}>
            Expand
          </button>
        )}
        {(expand === 'shown' || expand === 'collapsed') && (
          <button
            type="button"
            className="title-card-link"
            aria-expanded={expand === 'shown'}
            onClick={(e) => { e.stopPropagation(); onToggleCollapsed(node.id); }}
            onMouseEnter={() => onHoverExpanded?.(node.id)}
            onMouseLeave={() => onHoverExpanded?.(null)}
            onFocus={() => onHoverExpanded?.(node.id)}
            onBlur={() => onHoverExpanded?.(null)}
          >
            {expand === 'shown' ? 'Hide expanded' : 'Show expanded'}
          </button>
        )}
        {!expand && !isRead && node.year && <span>{node.year}</span>}
      </span>
      <button
        type="button"
        className="title-card-toggle"
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={(e) => { e.stopPropagation(); onToggle(node); }}
      >
        <span className={`toggle-dot${inPath ? '' : ' is-out'}`}>{inPath ? '−' : '+'}</span>
      </button>
      <button
        type="button"
        className="title-card-info"
        aria-label={`Details for ${node.title}`}
        onClick={(e) => { e.stopPropagation(); onInfo(node.id); }}
      >
        ⓘ
      </button>
    </div>
  );
}
