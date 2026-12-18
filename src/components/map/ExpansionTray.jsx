/**
 * A tinted tray behind the titles one expansion added, which the layout
 * keeps together by the title that was expanded. Its label, on the side away
 * from that title, names it and offers Hide; hovering Hide highlights the
 * expansion, as Show/Hide on a card does. Lit while the expanded title or one of its titles is selected,
 * or the expanded title or the tray is hovered.
 */
export function ExpansionTray({ tray, parentTitle, lit, dim, onHover, onHide, onHoverHide }) {
  const classes = ['expansion-tray', `is-${tray.dir}`, lit && 'is-lit', dim && 'is-dim'].filter(Boolean).join(' ');
  return (
    <div
      className={classes}
      style={{ left: tray.x, top: tray.y, width: tray.w, height: tray.h }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <div className="expansion-tray-label">
        <span className="expansion-tray-from" title={`Expanded from ${parentTitle}`}>From {parentTitle}</span>
        <button
          type="button"
          className="expansion-tray-hide"
          aria-label={`Hide the titles expanded from ${parentTitle}`}
          onClick={(e) => { e.stopPropagation(); onHide(); }}
          onMouseEnter={() => onHoverHide(tray.parentId)}
          onMouseLeave={() => onHoverHide(null)}
          onFocus={() => onHoverHide(tray.parentId)}
          onBlur={() => onHoverHide(null)}
        >
          Hide
        </button>
      </div>
    </div>
  );
}
