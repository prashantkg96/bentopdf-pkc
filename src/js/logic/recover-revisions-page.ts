import { showLoader, hideLoader, showAlert } from '../ui.js';
import {
  formatBytes,
  readFileAsArrayBuffer,
  downloadFile,
} from '../utils/helpers.js';
import { createIcons, icons } from 'lucide';
import {
  scanPdfRevisions,
  extractRevision,
  PdfRevisionScan,
} from '../utils/pdf-revisions.js';

interface PageState {
  file: File | null;
  bytes: Uint8Array | null;
  scan: PdfRevisionScan | null;
}

const pageState: PageState = { file: null, bytes: null, scan: null };

function resetState() {
  pageState.file = null;
  pageState.bytes = null;
  pageState.scan = null;
  const fileDisplayArea = document.getElementById('file-display-area');
  if (fileDisplayArea) fileDisplayArea.innerHTML = '';
  const toolOptions = document.getElementById('tool-options');
  if (toolOptions) toolOptions.classList.add('hidden');
  const display = document.getElementById('revisions-display');
  if (display) display.innerHTML = '';
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (fileInput) fileInput.value = '';
}

function stem(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function downloadRevision(index: number) {
  if (!pageState.bytes || !pageState.scan || !pageState.file) return;
  const slice = extractRevision(pageState.bytes, pageState.scan, index);
  if (!slice) return;
  const blob = new Blob([slice as BlobPart], { type: 'application/pdf' });
  downloadFile(blob, `${stem(pageState.file.name)}-revision-${index}.pdf`);
}

function renderRevisions(scan: PdfRevisionScan) {
  const display = document.getElementById('revisions-display');
  if (!display) return;
  display.innerHTML = '';

  const intro = document.createElement('p');
  intro.className = 'text-gray-400 text-sm mb-2';
  const n = scan.revisions.length;
  intro.textContent =
    n === 1
      ? 'This file has a single saved version — no earlier revisions are hidden inside it.'
      : `This file holds ${n} saved versions. Revision 1 is the earliest; the last is the file as it is now. Download an earlier one to see what it contained.`;
  display.appendChild(intro);

  for (const rev of scan.revisions) {
    const row = document.createElement('div');
    row.className =
      'flex items-center justify-between bg-gray-900 p-3 rounded-lg border border-gray-700';

    const info = document.createElement('div');
    info.className = 'flex flex-col overflow-hidden';
    const title = document.createElement('div');
    title.className = 'font-medium text-white';
    title.textContent = rev.isLatest
      ? `Revision ${rev.index} (current file)`
      : `Revision ${rev.index}`;
    const meta = document.createElement('div');
    meta.className = 'text-xs text-gray-400';
    meta.textContent = formatBytes(rev.byteLength);
    info.append(title, meta);

    const btn = document.createElement('button');
    btn.className =
      'ml-4 flex-shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold py-2 px-3 rounded-lg transition-colors';
    btn.textContent = 'Download';
    btn.addEventListener('click', () => downloadRevision(rev.index));

    row.append(info, btn);
    display.appendChild(row);
  }

  createIcons({ icons });
}

async function analyze() {
  if (!pageState.file) return;
  try {
    showLoader('Scanning for saved revisions...');
    const buf = await readFileAsArrayBuffer(pageState.file);
    const bytes = new Uint8Array(buf as ArrayBuffer);
    const scan = scanPdfRevisions(bytes);
    if (!scan.valid) {
      showAlert(
        'No revisions found',
        'This file is not a PDF, or has no readable end-of-file markers.'
      );
      resetState();
      return;
    }
    pageState.bytes = bytes;
    pageState.scan = scan;
    renderRevisions(scan);
    const toolOptions = document.getElementById('tool-options');
    if (toolOptions) toolOptions.classList.remove('hidden');
  } catch (e) {
    console.error('Failed to scan revisions:', e);
    showAlert('Error', 'Could not read this file. It may be corrupted.');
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

function handleFileSelect(files: FileList | null) {
  if (!files || files.length === 0) return;
  const file = files[0];
  if (
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf')
  ) {
    pageState.file = file;
    renderFile();
    analyze();
  } else {
    showAlert('Not a PDF', 'Please choose a .pdf file.');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const backBtn = document.getElementById('back-to-tools');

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
});
