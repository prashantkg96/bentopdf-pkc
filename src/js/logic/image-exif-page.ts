import { showLoader, hideLoader, showAlert } from '../ui.js';
import { formatBytes, readFileAsArrayBuffer } from '../utils/helpers.js';
import { createIcons, icons } from 'lucide';
import { parseImageExif, ExifResult } from '../utils/image-exif.js';

interface PageState {
  file: File | null;
  result: ExifResult | null;
}

const pageState: PageState = { file: null, result: null };

function resetState() {
  pageState.file = null;
  pageState.result = null;
  const fileDisplayArea = document.getElementById('file-display-area');
  if (fileDisplayArea) fileDisplayArea.innerHTML = '';
  const toolOptions = document.getElementById('tool-options');
  if (toolOptions) toolOptions.classList.add('hidden');
  const display = document.getElementById('exif-display');
  if (display) display.innerHTML = '';
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (fileInput) fileInput.value = '';
}

function renderResult(result: ExifResult) {
  const display = document.getElementById('exif-display');
  if (!display) return;
  display.innerHTML = '';

  if (!result.hasExif) {
    const none = document.createElement('div');
    none.className =
      'bg-gray-900 p-4 rounded-lg border border-gray-700 text-gray-400';
    none.textContent =
      result.format === 'unknown'
        ? 'This file is not a JPEG, TIFF or PNG, so it has no EXIF to read.'
        : 'No EXIF metadata was found in this image. It may have been stripped already.';
    display.appendChild(none);
    return;
  }

  // GPS first — it is the most sensitive thing a photo can carry.
  if (result.gps) {
    const wrap = document.createElement('div');
    const h3 = document.createElement('h3');
    h3.className = 'text-lg font-semibold text-white mb-2';
    h3.textContent = 'Location';
    wrap.appendChild(h3);

    const box = document.createElement('div');
    box.className =
      'bg-gray-900 p-4 rounded-lg border border-gray-700 space-y-2 text-sm';

    const coords = document.createElement('div');
    coords.className = 'text-white break-all';
    const alt =
      result.gps.altitude !== null ? ` · ${result.gps.altitude} m` : '';
    coords.textContent = `${result.gps.latitude}, ${result.gps.longitude} (${result.gps.latRef}/${result.gps.lonRef})${alt}`;
    box.appendChild(coords);

    // A map LINK only. Nothing is fetched unless the person clicks it.
    const link = document.createElement('a');
    const lat = encodeURIComponent(String(result.gps.latitude));
    const lon = encodeURIComponent(String(result.gps.longitude));
    link.href = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className =
      'inline-flex items-center gap-2 text-indigo-400 hover:text-indigo-300 font-semibold';
    link.innerHTML =
      '<i data-lucide="map-pin" class="w-4 h-4"></i> View on OpenStreetMap';
    box.appendChild(link);

    const note = document.createElement('div');
    note.className = 'text-xs text-gray-400';
    note.textContent =
      'The map opens only if you click the link. Nothing is looked up automatically.';
    box.appendChild(note);

    wrap.appendChild(box);
    display.appendChild(wrap);
  }

  // All other tags.
  const wrap = document.createElement('div');
  const h3 = document.createElement('h3');
  h3.className = 'text-lg font-semibold text-white mb-2';
  h3.textContent = 'EXIF tags';
  wrap.appendChild(h3);

  const ul = document.createElement('ul');
  ul.className =
    'space-y-2 text-sm bg-gray-900 p-4 rounded-lg border border-gray-700';
  if (result.tags.length === 0) {
    const li = document.createElement('li');
    li.className = 'text-gray-400 italic';
    li.textContent = 'No named tags beyond the location were found.';
    ul.appendChild(li);
  } else {
    for (const tag of result.tags) {
      const li = document.createElement('li');
      li.className = 'flex flex-col sm:flex-row';
      const strong = document.createElement('strong');
      strong.className = 'w-40 flex-shrink-0 text-gray-400';
      strong.textContent = tag.name;
      const div = document.createElement('div');
      div.className = 'flex-grow text-white break-all';
      div.textContent = tag.value;
      li.append(strong, div);
      ul.appendChild(li);
    }
  }
  wrap.appendChild(ul);
  display.appendChild(wrap);

  if (result.warnings.length > 0) {
    const warn = document.createElement('div');
    warn.className = 'text-xs text-yellow-400';
    warn.textContent = result.warnings.join(' ');
    display.appendChild(warn);
  }

  createIcons({ icons });
}

async function analyze() {
  if (!pageState.file) return;
  try {
    showLoader('Reading image metadata...');
    const buf = await readFileAsArrayBuffer(pageState.file);
    const result = parseImageExif(new Uint8Array(buf as ArrayBuffer));
    pageState.result = result;
    renderResult(result);
    const toolOptions = document.getElementById('tool-options');
    if (toolOptions) toolOptions.classList.remove('hidden');
  } catch (e) {
    console.error('Failed to read EXIF:', e);
    showAlert('Error', 'Could not read this image. It may be corrupted.');
  } finally {
    hideLoader();
  }
}

function renderFile() {
  const fileDisplayArea = document.getElementById('file-display-area');
  if (!fileDisplayArea) return;
  fileDisplayArea.innerHTML = '';
  if (!pageState.file) return;

  const fileDiv = document.createElement('div');
  fileDiv.className =
    'flex items-center justify-between bg-gray-700 p-3 rounded-lg text-sm';
  const info = document.createElement('div');
  info.className = 'flex flex-col overflow-hidden';
  const name = document.createElement('div');
  name.className = 'truncate font-medium text-gray-200 text-sm mb-1';
  name.textContent = pageState.file.name;
  const meta = document.createElement('div');
  meta.className = 'text-xs text-gray-400';
  meta.textContent = formatBytes(pageState.file.size);
  info.append(name, meta);
  const remove = document.createElement('button');
  remove.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
  remove.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
  remove.onclick = () => resetState();
  fileDiv.append(info, remove);
  fileDisplayArea.appendChild(fileDiv);
  createIcons({ icons });
}

function isImage(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(jpe?g|tiff?|png)$/i.test(file.name);
}

function handleFileSelect(files: FileList | null) {
  if (!files || files.length === 0) return;
  const file = files[0];
  if (isImage(file)) {
    pageState.file = file;
    renderFile();
    analyze();
  } else {
    showAlert('Not an image', 'Please choose a JPEG, TIFF or PNG file.');
  }
}

function copyExif() {
  if (!pageState.result) return;
  navigator.clipboard
    .writeText(JSON.stringify(pageState.result, null, 2))
    .then(() => showAlert('Copied', 'EXIF copied to clipboard as JSON.'))
    .catch(() => showAlert('Error', 'Failed to copy to clipboard.'));
}

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const backBtn = document.getElementById('back-to-tools');
  const copyBtn = document.getElementById('copy-exif');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  if (fileInput && dropZone) {
    fileInput.addEventListener('change', (e) =>
      handleFileSelect((e.target as HTMLInputElement).files)
    );
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('bg-gray-700');
    });
    dropZone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
      handleFileSelect(e.dataTransfer?.files ?? null);
    });
    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }

  if (copyBtn) copyBtn.addEventListener('click', copyExif);
});
