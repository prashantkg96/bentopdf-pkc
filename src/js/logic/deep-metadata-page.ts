import { showLoader, hideLoader, showAlert } from '../ui.js';
import { formatBytes, readFileAsArrayBuffer } from '../utils/helpers.js';
import { createIcons, icons } from 'lucide';
import {
  analyzePdfForensics,
  PdfForensics,
  ForensicSeverity,
} from '../utils/pdf-forensics.js';

interface PageState {
  file: File | null;
  report: PdfForensics | null;
}

const pageState: PageState = { file: null, report: null };

function resetState() {
  pageState.file = null;
  pageState.report = null;
  const fileDisplayArea = document.getElementById('file-display-area');
  if (fileDisplayArea) fileDisplayArea.innerHTML = '';
  const toolOptions = document.getElementById('tool-options');
  if (toolOptions) toolOptions.classList.add('hidden');
  const display = document.getElementById('forensics-display');
  if (display) display.innerHTML = '';
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (fileInput) fileInput.value = '';
}

function createSection(title: string): {
  wrapper: HTMLDivElement;
  ul: HTMLUListElement;
} {
  const wrapper = document.createElement('div');
  const h3 = document.createElement('h3');
  h3.className = 'text-lg font-semibold text-white mb-2';
  h3.textContent = title;
  const ul = document.createElement('ul');
  ul.className =
    'space-y-2 text-sm bg-gray-900 p-4 rounded-lg border border-gray-700';
  wrapper.append(h3, ul);
  return { wrapper, ul };
}

function addRow(ul: HTMLUListElement, key: string, value: string) {
  const li = document.createElement('li');
  li.className = 'flex flex-col sm:flex-row';
  const strong = document.createElement('strong');
  strong.className = 'w-56 flex-shrink-0 text-gray-400';
  strong.textContent = key;
  const div = document.createElement('div');
  div.className = 'flex-grow text-white break-all';
  div.textContent = value;
  li.append(strong, div);
  ul.appendChild(li);
}

const SEVERITY_CLASS: Record<ForensicSeverity, string> = {
  info: 'text-indigo-300',
  notice: 'text-yellow-400',
  warning: 'text-red-400',
};

const SEVERITY_ICON: Record<ForensicSeverity, string> = {
  info: 'info',
  notice: 'alert-circle',
  warning: 'alert-triangle',
};

function renderReport(report: PdfForensics) {
  const display = document.getElementById('forensics-display');
  if (!display) return;
  display.innerHTML = '';

  // Notable findings first.
  if (report.flags.length > 0) {
    const flagsWrap = document.createElement('div');
    const h3 = document.createElement('h3');
    h3.className = 'text-lg font-semibold text-white mb-2';
    h3.textContent = 'Notable findings';
    flagsWrap.appendChild(h3);
    const list = document.createElement('div');
    list.className = 'space-y-2';
    for (const flag of report.flags) {
      const card = document.createElement('div');
      card.className =
        'flex items-start gap-3 bg-gray-900 p-3 rounded-lg border border-gray-700';
      const ic = document.createElement('i');
      ic.setAttribute('data-lucide', SEVERITY_ICON[flag.severity]);
      ic.className = `w-5 h-5 flex-shrink-0 mt-0.5 ${SEVERITY_CLASS[flag.severity]}`;
      const body = document.createElement('div');
      const label = document.createElement('div');
      label.className = `font-semibold ${SEVERITY_CLASS[flag.severity]}`;
      label.textContent = flag.label;
      const detail = document.createElement('div');
      detail.className = 'text-sm text-gray-400';
      detail.textContent = flag.detail;
      body.append(label, detail);
      card.append(ic, body);
      list.appendChild(card);
    }
    flagsWrap.appendChild(list);
    display.appendChild(flagsWrap);
  }

  const overview = createSection('Overview');
  addRow(overview.ul, 'PDF version', report.version ? report.version : '—');
  addRow(overview.ul, 'File size', formatBytes(report.fileSize));
  addRow(
    overview.ul,
    'Fast web view (linearized)',
    report.linearized ? 'Yes' : 'No'
  );
  addRow(overview.ul, 'Encrypted', report.encrypted ? 'Yes' : 'No');
  addRow(
    overview.ul,
    'Saved revisions',
    `${report.revisions} (${report.incrementalUpdates} incremental update${
      report.incrementalUpdates === 1 ? '' : 's'
    })`
  );
  display.appendChild(overview.wrapper);

  const ids = createSection('File identifiers');
  addRow(ids.ul, 'Original /ID', report.fileIds.original || '— none —');
  addRow(ids.ul, 'Current /ID', report.fileIds.current || '— none —');
  addRow(
    ids.ul,
    'Changed since creation',
    report.fileIds.changed ? 'Yes' : 'No'
  );
  display.appendChild(ids.wrapper);

  const structure = createSection('Structure');
  addRow(
    structure.ul,
    'Indirect objects',
    String(report.counts.indirectObjects)
  );
  addRow(structure.ul, 'Streams', String(report.counts.streams));
  addRow(
    structure.ul,
    'Cross-reference streams',
    String(report.counts.xrefStreams)
  );
  addRow(structure.ul, 'Object streams', String(report.counts.objectStreams));
  addRow(structure.ul, 'AcroForm', report.interactive.acroForm ? 'Yes' : 'No');
  addRow(structure.ul, 'XFA form', report.interactive.xfa ? 'Yes' : 'No');
  addRow(structure.ul, 'Signature byte-ranges', String(report.signatures));
  display.appendChild(structure.wrapper);

  const active = createSection('Active content');
  addRow(
    active.ul,
    'JavaScript',
    report.activeContent.javascript ? 'Yes' : 'No'
  );
  addRow(
    active.ul,
    'Open / event actions',
    report.activeContent.openAction || report.activeContent.additionalActions
      ? 'Yes'
      : 'No'
  );
  addRow(
    active.ul,
    'Launch action',
    report.activeContent.launch ? 'Yes' : 'No'
  );
  addRow(
    active.ul,
    'URI (web link) actions',
    report.activeContent.uri ? 'Yes' : 'No'
  );
  addRow(
    active.ul,
    'Embedded files',
    report.activeContent.embeddedFiles ? 'Yes' : 'No'
  );
  display.appendChild(active.wrapper);

  createIcons({ icons });
}

async function analyze() {
  if (!pageState.file) return;
  try {
    showLoader('Reading the PDF structure...');
    const buf = await readFileAsArrayBuffer(pageState.file);
    const report = analyzePdfForensics(new Uint8Array(buf as ArrayBuffer));
    if (!report.valid) {
      showAlert(
        'Not a PDF',
        'This file does not look like a PDF. Please choose a .pdf file.'
      );
      resetState();
      return;
    }
    pageState.report = report;
    renderReport(report);
    const toolOptions = document.getElementById('tool-options');
    if (toolOptions) toolOptions.classList.remove('hidden');
  } catch (e) {
    console.error('Failed to analyze PDF:', e);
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

function copyReport() {
  if (!pageState.report) return;
  navigator.clipboard
    .writeText(JSON.stringify(pageState.report, null, 2))
    .then(() => showAlert('Copied', 'Report copied to clipboard as JSON.'))
    .catch(() => showAlert('Error', 'Failed to copy to clipboard.'));
}

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const backBtn = document.getElementById('back-to-tools');
  const copyBtn = document.getElementById('copy-forensics');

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

  if (copyBtn) copyBtn.addEventListener('click', copyReport);
});
