import { createIcons, icons } from 'lucide';
import { showAlert, showLoader, hideLoader } from '../ui.js';
import { t } from '../i18n/i18n';
import {
  readFileAsArrayBuffer,
  formatBytes,
  downloadFile,
  getPDFDocument,
} from '../utils/helpers.js';
import { timestampPdf } from './timestamp-pdf.js';

interface TimestampState {
  pdfFile: File | null;
  pdfBytes: Uint8Array | null;
}

const state: TimestampState = {
  pdfFile: null,
  pdfBytes: null,
};

function getElement<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function resetState(): void {
  state.pdfFile = null;
  state.pdfBytes = null;

  const fileDisplayArea = getElement<HTMLDivElement>('file-display-area');
  if (fileDisplayArea) fileDisplayArea.innerHTML = '';

  const fileInput = getElement<HTMLInputElement>('file-input');
  if (fileInput) fileInput.value = '';

  const timestampSection = getElement<HTMLDivElement>('timestamp-section');
  if (timestampSection) timestampSection.classList.add('hidden');

  updateProcessButton();
}

function initializePage(): void {
  createIcons({ icons });

  const fileInput = getElement<HTMLInputElement>('file-input');
  const dropZone = getElement<HTMLDivElement>('drop-zone');
  const processBtn = getElement<HTMLButtonElement>('process-btn');
  const backBtn = getElement<HTMLButtonElement>('back-to-tools');

  if (fileInput) {
    fileInput.addEventListener('change', handlePdfUpload);
    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }

  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('bg-gray-700');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('bg-gray-700');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
      const droppedFiles = e.dataTransfer?.files;
      if (droppedFiles && droppedFiles.length > 0) {
        handlePdfFile(droppedFiles[0]);
      }
    });
  }

  if (processBtn) {
    processBtn.addEventListener('click', processTimestamp);
  }

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }
}

function handlePdfUpload(e: Event): void {
  const input = e.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    handlePdfFile(input.files[0]);
  }
}

async function handlePdfFile(file: File): Promise<void> {
  if (
    file.type !== 'application/pdf' &&
    !file.name.toLowerCase().endsWith('.pdf')
  ) {
    showAlert('Invalid File', 'Please select a PDF file.');
    return;
  }

  state.pdfFile = file;
  state.pdfBytes = new Uint8Array(
    (await readFileAsArrayBuffer(file)) as ArrayBuffer
  );

  updatePdfDisplay();
  showTimestampSection();
  updateProcessButton();
}

async function updatePdfDisplay(): Promise<void> {
  const fileDisplayArea = getElement<HTMLDivElement>('file-display-area');

  if (!fileDisplayArea || !state.pdfFile) return;

  fileDisplayArea.innerHTML = '';

  const fileDiv = document.createElement('div');
  fileDiv.className =
    'flex items-center justify-between bg-gray-700 p-3 rounded-lg';

  const infoContainer = document.createElement('div');
  infoContainer.className = 'flex flex-col flex-1 min-w-0';

  const nameSpan = document.createElement('div');
  nameSpan.className = 'truncate font-medium text-gray-200 text-sm mb-1';
  nameSpan.textContent = state.pdfFile.name;

  const metaSpan = document.createElement('div');
  metaSpan.className = 'text-xs text-gray-400';
  metaSpan.textContent = `${formatBytes(state.pdfFile.size)} • Loading pages...`;

  infoContainer.append(nameSpan, metaSpan);

  const removeBtn = document.createElement('button');
  removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
  removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
  removeBtn.onclick = () => {
    state.pdfFile = null;
    state.pdfBytes = null;
    fileDisplayArea.innerHTML = '';
    hideTimestampSection();
    updateProcessButton();
  };

  fileDiv.append(infoContainer, removeBtn);
  fileDisplayArea.appendChild(fileDiv);
  createIcons({ icons });

  try {
    if (state.pdfBytes) {
      const pdfDoc = await getPDFDocument({
        data: state.pdfBytes.slice(),
      }).promise;
      metaSpan.textContent = `${formatBytes(state.pdfFile.size)} • ${pdfDoc.numPages} pages`;
    }
  } catch (error) {
    console.error('Error loading PDF:', error);
    metaSpan.textContent = `${formatBytes(state.pdfFile.size)}`;
  }
}

function showTimestampSection(): void {
  const timestampSection = getElement<HTMLDivElement>('timestamp-section');
  if (timestampSection) {
    timestampSection.classList.remove('hidden');
  }
}

function hideTimestampSection(): void {
  const timestampSection = getElement<HTMLDivElement>('timestamp-section');
  if (timestampSection) {
    timestampSection.classList.add('hidden');
  }
}

function updateProcessButton(): void {
  const processBtn = getElement<HTMLButtonElement>('process-btn');
  if (!processBtn) return;

  processBtn.disabled = !state.pdfBytes;
}

async function processTimestamp(): Promise<void> {
  if (!state.pdfBytes || !state.pdfFile) {
    showAlert('No File', 'Please upload a PDF file first.');
    return;
  }

  showLoader('Applying timestamp...');

  try {
    const timestampedBytes = await timestampPdf(state.pdfBytes);

    const blob = new Blob([new Uint8Array(timestampedBytes)], {
      type: 'application/pdf',
    });
    downloadFile(blob, state.pdfFile.name);

    showAlert(
      t('common.success'),
      t('tools:timestampPdf.successMessage'),
      'success'
    );

    resetState();
  } catch (error) {
    console.error('Timestamp error:', error);
    showAlert(
      'No timestamp added',
      error instanceof Error ? error.message : 'Something went wrong.'
    );
  } finally {
    hideLoader();
  }
}

document.addEventListener('DOMContentLoaded', initializePage);
