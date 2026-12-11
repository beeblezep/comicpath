import { useLayoutEffect, useRef, useState } from 'react';
import { CARD_H, CARD_W } from '../../lib/metroLayout';

// Where a segment enters the card it ends at (it ends at that card's centre),
// and the line's angle there in degrees.
function entryPoint(el) {
  const total = el.getTotalLength();
  const end = el.getPointAtLength(total);
  const inside = (p) => Math.abs(p.x - end.x) <= CARD_W / 2 && Math.abs(p.y - end.y) <= CARD_H / 2;
  let lo = 0;
  let hi = total;
  while (hi - lo > 0.5) {
    const mid = (lo + hi) / 2;
    if (inside(el.getPointAtLength(mid))) hi = mid; else lo = mid;
  }
  const tip = el.getPointAtLength(hi);
  const back = el.getPointAtLength(Math.max(0, hi - 2));
  return { x: tip.x, y: tip.y, angle: (Math.atan2(tip.y - back.y, tip.x - back.x) * 180) / Math.PI };
}

// A reading path's band (hover to trace, click to pin), with an arrowhead where
// it enters each title after the first to show the reading direction.
export function PathBand({ segments, opacityOf, onEnter, onLeave, onClick }) {
  const bandRefs = useRef([]);
  const [arrows, setArrows] = useState([]);
  const shape = segments.map((s) => s.d).join('|');

  // Measured from the drawn lines, so curved detours get the right spot too.
  useLayoutEffect(() => {
    setArrows(segments.map((s, i) => (s.u && bandRefs.current[i] ? entryPoint(bandRefs.current[i]) : null)));
    // segments is rebuilt every render; shape changes only when the lines do.
  }, [shape]);

  return segments.map((s, i) => (
    <g key={i} style={{ opacity: opacityOf(s) }}>
      <path className="path-band" d={s.d} ref={(el) => { bandRefs.current[i] = el; }} />
      {arrows[i] && (
        <path className="path-arrow" d="M 0 0 L -14 -9 L -14 9 Z" transform={`translate(${arrows[i].x} ${arrows[i].y}) rotate(${arrows[i].angle})`} />
      )}
      <path
        className="path-hit"
        d={s.d}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onClick={(e) => { e.stopPropagation(); onClick(); }}
      />
    </g>
  ));
}

export function PathTrace({ d, delay }) {
  // pathLength=1 lets the dash animation draw any length of line in the same time.
  return <path className="path-trace" d={d} pathLength="1" style={{ animationDelay: delay }} />;
}
