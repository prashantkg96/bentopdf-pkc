import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const showAlert = vi.fn();
const downloadFile = vi.fn();
const timestampPdf = vi.fn();

vi.mock('lucide', () => ({ createIcons: vi.fn(), icons: {} }));
vi.mock('@/js/i18n/i18n', () => ({ t: (key: string) => key }));
vi.mock('@/js/ui.js', () => ({
  showAlert,
  showLoader: vi.fn(),
  hideLoader: vi.fn(),
}));
vi.mock('@/js/utils/helpers.js', () => ({
  readFileAsArrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  formatBytes: () => '3 Bytes',
  downloadFile,
  getPDFDocument: () => ({ promise: Promise.resolve({ numPages: 1 }) }),
}));
vi.mock('@/js/logic/timestamp-pdf.js', () => ({ timestampPdf }));

const PAGE = fs.readFileSync(
  path.resolve(__dirname, '../pages/timestamp-pdf.html'),
  'utf8'
);

const element = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

async function choose(file: File): Promise<void> {
  const input = element<HTMLInputElement>('file-input');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
  await new Promise((resolve) => setTimeout(resolve));
}

const pdf = () => new File(['x'], 'report.pdf', { type: 'application/pdf' });

describe('Timestamp PDF page', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    const page = new DOMParser().parseFromString(PAGE, 'text/html');
    document.body.innerHTML = page.querySelector('main')!.innerHTML;
    // Earlier copies of the module still listen on document; a fresh import
    // attaches to this test's elements only.
    const listen = vi.spyOn(document, 'addEventListener');
    await import('@/js/logic/timestamp-pdf-page');
    const ready = listen.mock.calls.find(([n]) => n === 'DOMContentLoaded')!;
    listen.mockRestore();
    (ready[1] as () => void)();
  });

  it('names FreeTSA, what is sent, and what Adobe may say', () => {
    const text = document.body.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('goes through our server to FreeTSA');
    expect(text).toContain("don't trust FreeTSA by default");
  });

  it('offers no service that cannot work', () => {
    expect(document.querySelector('main select, #tsa-preset')).toBeNull();
    expect(PAGE).not.toMatch(/digicert|sectigo|mesign|ssl\.com/i);
  });

  it('shows the button once a PDF is chosen', async () => {
    const section = element('timestamp-section');
    expect(section.classList.contains('hidden')).toBe(true);
    expect(element<HTMLButtonElement>('process-btn').disabled).toBe(true);

    await choose(pdf());

    expect(section.classList.contains('hidden')).toBe(false);
    expect(element<HTMLButtonElement>('process-btn').disabled).toBe(false);
  });

  it('refuses a file that is not a PDF', async () => {
    await choose(new File(['x'], 'photo.png', { type: 'image/png' }));

    expect(showAlert).toHaveBeenCalledWith(
      'Invalid File',
      'Please select a PDF file.'
    );
    expect(element<HTMLButtonElement>('process-btn').disabled).toBe(true);
  });

  it('downloads the timestamped PDF', async () => {
    timestampPdf.mockResolvedValue(new Uint8Array([4, 5]));
    await choose(pdf());
    element('process-btn').click();

    await vi.waitFor(() => expect(downloadFile).toHaveBeenCalledOnce());
    expect(timestampPdf).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
    expect(downloadFile.mock.calls[0][1]).toBe('report.pdf');
  });

  it('shows the reason alone when it fails, and downloads nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    timestampPdf.mockRejectedValue(new Error('The service is busy.'));
    await choose(pdf());
    element('process-btn').click();

    await vi.waitFor(() =>
      expect(showAlert).toHaveBeenCalledWith(
        'No timestamp added',
        'The service is busy.'
      )
    );
    expect(downloadFile).not.toHaveBeenCalled();
  });
});
