/* ============================================================
   Saving debug files — where the browser can ask (Chrome, Edge),
   the reader picks the location; elsewhere it goes to Downloads.
   ============================================================ */

import { graphTitle, slugify } from './model.js';

// A name that says which map this came from and when, e.g.
// sandman-debug-2026-11-01-14-05-09.json
export function debugFileName(graph, label, extension) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  return `${slugify(graphTitle(graph)) || 'map'}-${label}-${stamp}.${extension}`;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Only the dev server can write to this machine's folders, so this is dev only.
export const CAN_SAVE_DEBUG_FOLDER = import.meta.env.DEV;

// Writes files ({ name, blob }) into the next numbered debug folder, e.g.
// ~/Documents/Comicpath/debug 004, and returns that folder's name.
export async function saveDebugFolder(files) {
  const body = { files: await Promise.all(files.map(async (f) => ({ name: f.name, data: await base64(f.blob) }))) };
  const res = await fetch('/api/debug-save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Save failed (${res.status})`);
  return out.folder;
}

// The picker must open straight from the click, so makeBlob only runs once a
// location is chosen. Returns false if the reader cancelled.
export async function saveFile(name, type, makeBlob) {
  let handle = null;
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ accept: { [type]: [name.slice(name.lastIndexOf('.'))] } }],
      });
    } catch (e) {
      if (e.name === 'AbortError') return false;
      // Picker refused (e.g. inside a frame): fall through to a plain download.
    }
  }
  const blob = await makeBlob();
  if (!handle) {
    download(blob, name);
    return true;
  }
  const file = await handle.createWritable();
  await file.write(blob);
  await file.close();
  return true;
}
