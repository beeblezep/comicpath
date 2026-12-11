// Browsers refuse to draw a canvas much larger than this on a side.
const MAX_SIDE = 16000;

const SVG_NS = 'http://www.w3.org/2000/svg';

// An SVG image can't see the page's stylesheets, so every element carries its
// computed styles. Animations are frozen where they are: an image restarts them.
function inlineStyles(source, clone) {
  const computed = getComputedStyle(source);
  for (const name of computed) clone.style.setProperty(name, computed.getPropertyValue(name));
  clone.style.setProperty('animation', 'none');
  clone.style.setProperty('transition', 'none');
  [...source.children].forEach((child, i) => inlineStyles(child, clone.children[i]));
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The canvas could not be drawn to an image'));
    image.src = src;
  });
}

// A PNG of the whole canvas as it is drawn now, at full size whatever the zoom
// or scroll. Only the canvas itself: not the legend, drawers or header.
export async function canvasSnapshot(node) {
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  const scale = Math.min(2, MAX_SIDE / Math.max(width, height));

  const clone = node.cloneNode(true);
  inlineStyles(node, clone);
  clone.style.setProperty('transform', 'none');

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', width * scale);
  svg.setAttribute('height', height * scale);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const frame = document.createElementNS(SVG_NS, 'foreignObject');
  frame.setAttribute('width', width);
  frame.setAttribute('height', height);
  frame.appendChild(clone);
  svg.appendChild(frame);

  const markup = new XMLSerializer().serializeToString(svg);
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`);

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext('2d');
  context.fillStyle = getComputedStyle(node).getPropertyValue('--map-bg');
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The canvas is too large to save as an image'))), 'image/png');
  });
}
