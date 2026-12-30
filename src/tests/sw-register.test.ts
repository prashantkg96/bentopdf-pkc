// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://pdf.example/toolkits/pdf-tools/ocr-pdf?from=files"}
// Offline copies, whichever page a visitor opens first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (file: string) =>
  readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');
const BASE = 'https://pdf.example/toolkits/pdf-tools/';

describe('the service worker’s registration', () => {
  let sw: EventTarget & {
    controller: {
      scriptURL: string;
      postMessage: ReturnType<typeof vi.fn>;
    } | null;
    register: ReturnType<typeof vi.fn>;
    ready: Promise<unknown>;
  };
  const worker = (scriptURL: string) => ({ scriptURL, postMessage: vi.fn() });
  const load = async () => {
    vi.resetModules();
    await import('../js/sw-register');
    if (document.readyState !== 'complete')
      window.dispatchEvent(new Event('load'));
  };
  const sent = (type: string) =>
    sw.controller!.postMessage.mock.calls.filter(([m]) => m.type === type);

  beforeEach(() => {
    vi.stubEnv('BASE_URL', '/toolkits/pdf-tools/');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setInterval'] });
    const registration = Object.assign(new EventTarget(), {
      active: null,
      waiting: null,
      installing: null,
      update: vi.fn(),
    });
    sw = Object.assign(new EventTarget(), {
      controller: null,
      register: vi.fn(async () => registration),
      ready: new Promise(() => {}),
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      value: sw,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('is asked for by a tool’s own page, and hands over that page once', async () => {
    const file = `${BASE}assets/main-abc.js`;
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { name: file } as PerformanceEntry,
    ]);
    await load();
    expect(sw.register).toHaveBeenCalledWith('/toolkits/pdf-tools/sw.js');

    sw.controller = worker(`${BASE}sw.js`);
    sw.dispatchEvent(new Event('controllerchange'));
    // Without the query: a file handed over from File tools must not name it.
    expect(sent('KEEP_PAGE')).toEqual([
      [{ type: 'KEEP_PAGE', urls: [`${BASE}ocr-pdf`, file] }],
    ]);
  });

  it('hands nothing to the main site’s service worker', async () => {
    await load();
    sw.controller = worker('https://pdf.example/sw.js');
    sw.dispatchEvent(new Event('controllerchange'));
    expect(sent('KEEP_PAGE')).toEqual([]);
  });

  it('never reloads a tool’s page when a new version takes over', async () => {
    const handled = vi.spyOn(document, 'getElementById');
    sw.controller = worker(`${BASE}sw.js`);
    await load();
    // jsdom can't reload; it reports the attempt here.
    const reloads = vi.spyOn(console, 'error').mockImplementation(() => {});
    sw.dispatchEvent(new Event('controllerchange'));
    expect(handled).toHaveBeenCalledWith('offline-toggle');
    expect(reloads).not.toHaveBeenCalled();
    expect(sent('KEEP_PAGE')).toEqual([]);
  });

  it('comes with every page, once', () => {
    expect(read('src/js/main.ts')).toContain("import './sw-register.js'");
    const pages = readdirSync(join(root, 'src/pages'))
      .filter((f) => f.endsWith('.html'))
      .map((f) => `src/pages/${f}`)
      .concat('index.html', 'simple-index.html');
    expect(pages.length).toBeGreaterThan(100);
    for (const page of pages) {
      expect(existsSync(join(root, page))).toBe(true);
      const html = read(page);
      expect(html, page).toMatch(/src="\/?src\/js\/main\.ts"/);
      expect(html, page).not.toContain('sw-register');
    }
    // The list of all tools, the one page without main.ts.
    const tools = read('tools.html');
    expect(tools).not.toContain('js/main.ts');
    expect(tools).toContain('src="/src/js/sw-register.ts"');
  });
});

describe('the service worker, handed a page', () => {
  function start() {
    const on: Record<string, (event: unknown) => void> = {};
    const kept = new Map<string, Response>();
    const asked: [string, RequestCache | undefined][] = [];
    const self = {
      registration: { scope: BASE },
      location: new URL(`${BASE}sw.js`),
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        on[type] = fn;
      },
    };
    const cache = {
      match: async (url: string) => kept.get(url),
      put: async (url: string, res: Response): Promise<void> => {
        kept.set(url, res);
      },
    };
    new Function('self', 'location', 'caches', 'fetch', read('public/sw.js'))(
      self,
      self.location,
      { open: async () => cache },
      async (url: string, init?: RequestInit) => {
        asked.push([url, init?.cache]);
        return new Response('x', {
          status: url.endsWith('/gone.js') ? 404 : 200,
        });
      }
    );
    const told: unknown[] = [];
    const send = async (data: unknown) => {
      let work: Promise<unknown> = Promise.resolve();
      on.message({
        data,
        origin: self.location.origin,
        source: {
          url: `${BASE}ocr-pdf`,
          postMessage: (m: unknown) => told.push(m),
        },
        waitUntil: (p: Promise<unknown>) => (work = p),
      });
      await work;
    };
    return { send, kept, asked, told };
  }

  it('keeps our own files from the browser’s copy, and says nothing back', async () => {
    const { send, kept, asked, told } = start();
    const own = [
      `${BASE}ocr-pdf`,
      `${BASE}assets/main-abc.js`,
      'https://pdf.example/assets/shared/top-pills.js',
    ];
    await send({
      type: 'KEEP_PAGE',
      urls: [
        ...own,
        `${BASE}assets/gone.js`,
        `${BASE}offline-manifest.json?t=1`,
        'https://pdf.example/api/me',
        'https://pdf.example/toolkits/files/',
        'https://pdf.example/toolkits/pdf-tools-else/x.js',
        'https://elsewhere.example/assets/x.js',
        'blob:https://pdf.example/1234',
        'not a url',
        7,
      ],
    });
    expect([...kept.keys()].sort()).toEqual([...own].sort());
    expect(asked.map(([url]) => url)).not.toContain(
      'https://pdf.example/api/me'
    );
    expect(new Set(asked.map(([, mode]) => mode))).toEqual(
      new Set(['force-cache'])
    );
    // offline-mode.ts marks everything ready on a PRECACHE_DONE.
    expect(told).toEqual([]);
  });

  it('still checks with the server for offline mode, and reports', async () => {
    const { send, asked, told } = start();
    await send({ type: 'PRECACHE_URLS', urls: [`${BASE}merge-pdf`] });
    expect(asked).toEqual([[`${BASE}merge-pdf`, 'no-cache']]);
    expect(told.at(-1)).toEqual({ type: 'PRECACHE_DONE', total: 1, failed: 0 });
  });
});
