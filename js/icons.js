// A small, consistent hand-authored icon set (stroke-based, 20px grid, round
// caps/joins) so the UI doesn't lean on an icon-font download or emoji.
const PATHS = {
  open: '<path d="M3 6.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.4 1.8h7a1.5 1.5 0 0 1 1.5 1.5v7.2a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 3 15.5z"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  trash: '<path d="M4.5 6h11M8.5 6V4.6c0-.6.4-1 1-1h1c.6 0 1 .4 1 1V6M6 6l.6 9.4c0 .6.5 1 1 1h4.8c.5 0 1-.4 1-1L15 6"/>',
  rotateLeft: '<path d="M8.5 4.2A6 6 0 1 1 4.2 8.5"/><path d="M8.5 1.5 8.5 4.5 5.5 4.5" fill="none"/>',
  rotateRight: '<path d="M11.5 4.2A6 6 0 1 0 15.8 8.5"/><path d="M11.5 1.5 11.5 4.5 14.5 4.5" fill="none"/>',
  duplicate: '<rect x="4" y="4" width="9" height="9" rx="1.5"/><path d="M8.5 16.5h6a1.5 1.5 0 0 0 1.5-1.5v-6"/>',
  download: '<path d="M10 3v10.5M6 10l4 4 4-4"/><path d="M4 16.5h12"/>',
  dragHandle: '<circle cx="7" cy="6" r="1"/><circle cx="13" cy="6" r="1"/><circle cx="7" cy="10" r="1"/><circle cx="13" cy="10" r="1"/><circle cx="7" cy="14" r="1"/><circle cx="13" cy="14" r="1"/>',
  check: '<path d="M4.5 10.5l3.5 3.5 7.5-8"/>',
  close: '<path d="M5 5l10 10M15 5L5 15"/>',
  chevronDown: '<path d="M5 7.5l5 5 5-5"/>',
  text: '<path d="M5 5.5h10M10 5.5v9"/>',
  image: '<rect x="3.5" y="4.5" width="13" height="11" rx="1.5"/><circle cx="7.3" cy="8.3" r="1.1"/><path d="M4 14.5l3.8-4 2.7 2.8 2-2.3 3.5 3.5"/>',
  signature: '<path d="M4 15.5s1.5-7 3.3-7 .9 5 2.6 5 2-5.4 3.6-5.4 1 3.7 2.5 3.7 2-1 2-1"/>',
  droplet: '<path d="M10 3.5s4.5 5 4.5 8.2a4.5 4.5 0 1 1-9 0C5.5 8.5 10 3.5 10 3.5z"/>',
  search: '<circle cx="8.8" cy="8.8" r="4.8"/><path d="M15.5 15.5l-3.2-3.2"/>',
  scan: '<path d="M4 7V5a1 1 0 0 1 1-1h2M16 7V5a1 1 0 0 0-1-1h-2M4 13v2a1 1 0 0 0 1 1h2M16 13v2a1 1 0 0 1-1 1h-2" /><path d="M4 10h12"/>',
  table: '<rect x="3.5" y="4.5" width="13" height="11" rx="1.5"/><path d="M3.5 8.5h13M8.3 4.5v11"/>',
  fileWord: '<path d="M6 3h6l3 3v11a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M7.5 10.5l1 4 1.3-3 1.3 3 1-4"/>',
  fileImage: '<path d="M6 3h6l3 3v11a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><circle cx="8.3" cy="10" r="0.9"/><path d="M6.8 14.5l2-2.3 1.7 1.8 1.3-1.6 2.2 2.1"/>',
  undo: '<path d="M5 8.5h7a4 4 0 1 1 0 8h-1.5"/><path d="M8 5.2 4.5 8.5 8 11.8"/>',
  redo: '<path d="M15 8.5H8a4 4 0 1 0 0 8h1.5"/><path d="M12 5.2l3.5 3.3-3.5 3.3"/>',
  menu: '<path d="M4 6h12M4 10h12M4 14h12"/>',
  merge: '<path d="M6 4v5a3 3 0 0 0 3 3h2a3 3 0 0 0 3-3V4M6 4l-2 2M6 4l2 2M14 4l2 2M14 4l-2 2M10 12v4"/>',
  split: '<path d="M4 5l6 5 6-5M4 15l6-5 6 5" />',
  spinner: '<circle cx="10" cy="10" r="7" stroke-dasharray="30 14"/>',
};

// Each hand-drawn path's own visual bounding box rarely lands exactly on the
// 20x20 grid's center, so icons optically drift (a magnifying glass sitting
// left of center, a signature sitting high and left, etc.) even though every
// <svg> box is identically sized. These are measured correction offsets
// (translate x,y) so every icon's actual ink is centered the same way.
const OFFSETS = {
  open: [-0.5, -1],
  rotateLeft: [0, 1.25],
  rotateRight: [0, 1.25],
  duplicate: [0, -0.25],
  download: [0, 0.25],
  signature: [-1, -1.8],
  droplet: [0, 0.15],
  search: [0.25, 0.25],
  fileWord: [0, -0.5],
  fileImage: [0, -0.5],
  undo: [-0.25, -0.85],
  redo: [0.25, -0.85],
};

export function icon(name, { size = 20, className = "" } = {}) {
  const inner = PATHS[name] || "";
  const [dx, dy] = OFFSETS[name] || [0, 0];
  const content = dx || dy ? `<g transform="translate(${dx} ${dy})">${inner}</g>` : inner;
  return `<svg class="icon ${className}" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
}
