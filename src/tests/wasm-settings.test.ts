import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Advanced Features Settings. Two faults: an address on somebody's own server was
// "saved" and gone after a reload, since this site can't load code from it; and the
// labels of modules that were ready said "Not Configured".

const PROXY = 'https://bentopdf-wasm-proxy.prashantprivate29051996.workers.dev';
const KEY = 'bentopdf:wasm-providers';
const alerts: string[] = [];

vi.mock('lucide', () => ({ createIcons: () => {}, icons: {} }));
vi.mock('../js/ui.js', () => ({
  showAlert: (title: string, message: string) =>
    alerts.push(`${title}: ${message}`),
  showLoader: () => {},
  hideLoader: () => {},
}));
vi.mock('../js/utils/pymupdf-loader.js', () => ({ clearPyMuPDFCache() {} }));
vi.mock('../js/utils/ghostscript-dynamic-loader.js', () => ({
  clearGhostscriptCache() {},
}));
const strings = JSON.parse(
  readFileSync(resolve('public/locales/en/tools.json'), 'utf8')
).wasmSettings;
const t = (key: string, values: Record<string, string> = {}) =>
  String(
    key
      .replace('tools:wasmSettings.', '')
      .split('.')
      .reduce((at, part) => at?.[part], strings) ?? key
  ).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
vi.mock('../js/i18n/index.js', () => ({ initI18n: async () => {}, t }));

/** Loads the page as a browser does, then runs the translation pass after it. */
async function openPage() {
  vi.resetModules();
  document.body.innerHTML = readFileSync(
    resolve('src/pages/wasm-settings.html'),
    'utf8'
  )
    .replace(/[\s\S]*<main/, '<main')
    .replace(/<\/main>[\s\S]*/, '</main>');
  await import('../js/logic/wasm-settings-page');
  await new Promise((done) => setTimeout(done));
  document
    .querySelectorAll('[data-i18n^="tools:wasmSettings"]')
    .forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n')!);
    });
}
const label = (name: string) =>
  document.getElementById(`${name}-status`)!.textContent!.trim();
const box = (name: string) =>
  document.getElementById(`${name}-url`) as HTMLInputElement;
const press = (id: string) => document.getElementById(id)!.click();

describe('Advanced Features Settings', () => {
  beforeEach(() => {
    alerts.length = 0;
    localStorage.clear();
    // As in build:deploy
    vi.stubEnv('VITE_WASM_PYMUPDF_URL', `${PROXY}/pymupdf/`);
    vi.stubEnv('VITE_WASM_GS_URL', `${PROXY}/gs/`);
    vi.stubEnv('VITE_WASM_CPDF_URL', `${PROXY}/cpdf/`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('says that the built-in modules are ready', async () => {
    await openPage();
    for (const name of ['pymupdf', 'ghostscript', 'cpdf']) {
      expect(label(name)).toBe('Pre-configured');
    }
  });

  it('keeps an address on the site’s own servers after a reload', async () => {
    await openPage();
    box('pymupdf').value = `${PROXY}/pymupdf/next`;
    press('save-btn');
    expect(alerts).toEqual(['Saved: Configuration saved successfully!']);

    await openPage();
    expect(box('pymupdf').value).toBe(`${PROXY}/pymupdf/next/`);
    expect(label('pymupdf')).toBe('Custom Override');
    expect(label('cpdf')).toBe('Pre-configured');
    const { WasmProvider } = await import('../js/utils/wasm-provider');
    expect(WasmProvider.getUrl('pymupdf')).toBe(`${PROXY}/pymupdf/next/`);
  });

  it('refuses any other address, in words, and saves nothing', async () => {
    await openPage();
    box('pymupdf').value = `${PROXY}/pymupdf/next/`;
    box('cpdf').value = 'https://files.example.com/cpdf/';
    press('save-btn');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("isn't saved");
    expect(alerts[0]).toContain('files.example.com');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(label('cpdf')).toBe('Pre-configured');
  });

  it('refuses it at Test too, without asking the network', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await openPage();
    box('cpdf').value = 'https://files.example.com/cpdf/';
    press('cpdf-test');
    await new Promise((done) => setTimeout(done));
    expect(alerts[0]).toContain('files.example.com');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('offers for copying an address that works here, not jsDelivr’s', async () => {
    await openPage();
    for (const [name, path] of [
      ['pymupdf', 'pymupdf'],
      ['ghostscript', 'gs'],
      ['cpdf', 'cpdf'],
    ]) {
      const code = document.getElementById(`${name}-recommended`)!;
      expect(code.textContent).toBe(`${PROXY}/${path}/`);
      expect(
        code
          .parentElement!.querySelector('.copy-btn')!
          .getAttribute('data-copy')
      ).toBe(`${PROXY}/${path}/`);
    }
  });

  it('drops a jsDelivr address kept from before, which the site blocks', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        cpdf: 'https://cdn.jsdelivr.net/npm/coherentpdf@2.5.5/dist/',
      })
    );
    await openPage();
    expect(label('cpdf')).toBe('Pre-configured');
    const { WasmProvider } = await import('../js/utils/wasm-provider');
    expect(WasmProvider.getUrl('cpdf')).toBe(`${PROXY}/cpdf/`);
  });

  it.each([
    'http://HOST/pymupdf/',
    'https://HOST:8443/pymupdf/',
    'https://me:pw@HOST/pymupdf/',
    'https://HOST/pymupdf/?a=1',
    'https://HOST/pymupdf/#a',
    'javascript://HOST/%0aalert(1)',
    'data://HOST/x',
    'HOST/pymupdf/',
  ])('refuses %s, typed or planted', async (shape) => {
    const url = shape.replace('HOST', new URL(PROXY).host);
    await openPage();
    box('pymupdf').value = url;
    press('save-btn');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/^Error: .*saved/);
    expect(localStorage.getItem(KEY)).toBeNull();

    localStorage.setItem(KEY, JSON.stringify({ pymupdf: url }));
    await openPage();
    const { WasmProvider } = await import('../js/utils/wasm-provider');
    expect(WasmProvider.getUrl('pymupdf')).toBe(`${PROXY}/pymupdf/`);
  });

  it('does not say "Saved" when the browser keeps nothing', async () => {
    await openPage();
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage is full');
      });
    box('cpdf').value = `${PROXY}/cpdf/next/`;
    press('save-btn');
    full.mockRestore();
    expect(alerts).toEqual([
      'Error: Failed to save configuration: storage is full',
    ]);
    expect(label('cpdf')).toBe('Pre-configured');
  });

  it('keeps the label of a saved address when a test of it fails', async () => {
    localStorage.setItem(KEY, JSON.stringify({ cpdf: `${PROXY}/cpdf/next/` }));
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('<html>', { headers: { 'content-type': 'text/html' } })
    );
    await openPage();
    press('cpdf-test');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    expect(alerts[0]).toContain('Connection Failed');
    expect(label('cpdf')).toBe('Custom Override');
  });

  it('goes back to the built-in modules on Reset, and Save then keeps them', async () => {
    localStorage.setItem(KEY, JSON.stringify({ cpdf: `${PROXY}/cpdf/next/` }));
    await openPage();
    press('clear-btn');
    expect(box('cpdf').value).toBe('');
    press('save-btn');
    for (const name of ['pymupdf', 'ghostscript', 'cpdf']) {
      expect(label(name)).toBe('Pre-configured');
    }
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('allows only servers that the security header allows', async () => {
    const policy = readFileSync(resolve('public/_headers'), 'utf8');
    await openPage();
    box('cpdf').value = 'https://files.example.com/cpdf/';
    press('save-btn');
    const allowed = alerts[0]
      .match(/own servers: (.*?)\. Leave/)![1]
      .split(', ');
    expect(allowed).toContain(PROXY);
    for (const origin of allowed) {
      if (origin === location.origin) continue; // 'self'
      expect(policy).toMatch(new RegExp(`script-src [^;]*${origin}[ ;]`));
      expect(policy).toMatch(new RegExp(`connect-src [^;]*${origin}[ ;]`));
    }
  });
});
