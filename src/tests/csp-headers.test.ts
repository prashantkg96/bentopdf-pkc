import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  buildSecurityHeaders,
  DOCS_INLINE_SCRIPT_HASHES,
  APP_INLINE_SCRIPT_HASHES,
} from '../../scripts/generate-security-headers.mjs';
import { WasmProvider } from '../js/utils/wasm-provider';

const ROOT = path.resolve(__dirname, '../..');
// PKC: for policy-string parsing, compare content, not line endings.
const read = (file: string) =>
  fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
// For the inline-script hash checks, read the EXACT on-disk bytes: a SHA-256 in
// the CSP is over the served bytes, so line endings must NOT be normalised here,
// or a file that drifts to CRLF (which the CSP would then block) slips through.
// .gitattributes pins *.html to LF so this stays stable across platforms.
const readRaw = (file: string) =>
  fs.readFileSync(path.join(ROOT, file), 'utf8');

const defaults = buildSecurityHeaders({});

function directive(policy: string, name: string): string[] {
  const found = policy
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name);
  return found ? found.slice(1) : [];
}

function allowedBy(sources: string[], url: string): boolean {
  return sources.some((source) =>
    source.endsWith('/')
      ? url.startsWith(source)
      : new URL(url).origin === source
  );
}

function headerRuleCsp(file: string, source: string): string | undefined {
  const config = JSON.parse(read(file)) as {
    headers: Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
    }>;
  };
  return config.headers
    .find((rule) => rule.source === source)
    ?.headers.find((h) => h.key === 'Content-Security-Policy')?.value;
}

describe('CSP script-src', () => {
  const scriptSrc = directive(defaults.csp, 'script-src');

  it('allows jsDelivr only through version-pinned package prefixes', () => {
    const jsdelivr = scriptSrc.filter((s) => s.includes('cdn.jsdelivr.net'));
    expect(jsdelivr.length).toBeGreaterThan(0);
    for (const source of jsdelivr) {
      expect(source.startsWith('https://cdn.jsdelivr.net/npm/'), source).toBe(
        true
      );
      expect(source.endsWith('/'), source).toBe(true);
      expect(source).toMatch(/@v?\d+\.\d+\.\d+\//);
    }
  });

  it('covers every script the app loads from its default CDN URLs', () => {
    const { pymupdf, ghostscript, cpdf } = WasmProvider.getAllProviders();
    const tesseract = JSON.parse(
      read('node_modules/tesseract.js/package.json')
    ) as { version: string; dependencies: Record<string, string> };
    const core = tesseract.dependencies['tesseract.js-core'].substring(1);
    const urls = [
      `${pymupdf}dist/index.js`,
      `${pymupdf}assets/pyodide.js`,
      `${pymupdf}assets/pyodide.asm.js`,
      `${ghostscript}gs.js`,
      `${cpdf}coherentpdf.browser.min.js`,
      `https://cdn.jsdelivr.net/npm/tesseract.js@v${tesseract.version}/dist/worker.min.js`,
      `https://cdn.jsdelivr.net/npm/tesseract.js-core@v${core}/tesseract-core-simd-lstm.wasm.js`,
    ];
    for (const url of urls) {
      expect(allowedBy(scriptSrc, url), url).toBe(true);
    }
  });

  it('rejects arbitrary jsDelivr packages and GitHub repos', () => {
    for (const url of [
      'https://cdn.jsdelivr.net/gh/attacker/repo@main/x.js',
      'https://cdn.jsdelivr.net/npm/evil-package@1.0.0/x.js',
      'https://cdn.jsdelivr.net/npm/coherentpdf@2.5.6/dist/coherentpdf.browser.min.js',
      'https://cdn.jsdelivr.net/combine/npm/evil@1',
    ]) {
      expect(allowedBy(scriptSrc, url), url).toBe(false);
    }
  });

  it('keeps self-hosted VITE_* URLs working', () => {
    const custom = buildSecurityHeaders({
      VITE_WASM_PYMUPDF_URL: 'https://internal.example.com/wasm/pymupdf/',
      VITE_WASM_GS_URL:
        'https://cdn.jsdelivr.net/npm/@bentopdf/gs-wasm@0.1.1/assets',
      VITE_WASM_CPDF_URL: 'https://cdn.jsdelivr.net/npm/x@1.0.0/a;b,c/',
      VITE_TESSERACT_WORKER_URL:
        'https://cdn.jsdelivr.net/npm/tesseract.js@v7.0.0/dist/worker.min.js',
      VITE_TESSERACT_CORE_URL: 'https://ocr.example.com/core',
      VITE_TESSERACT_LANG_URL: 'https://ocr.example.com/lang',
    });
    expect(custom.scriptSources).toEqual([
      'https://internal.example.com',
      'https://cdn.jsdelivr.net/npm/@bentopdf/gs-wasm@0.1.1/assets/',
      'https://cdn.jsdelivr.net/npm/x@1.0.0/a%3Bb%2Cc/',
      'https://cdn.jsdelivr.net/npm/tesseract.js@v7.0.0/dist/',
      'https://ocr.example.com',
    ]);
    expect(directive(custom.csp, 'connect-src')).toEqual(
      expect.arrayContaining([
        'https://internal.example.com',
        'https://cdn.jsdelivr.net',
        'https://ocr.example.com',
      ])
    );
  });

  it('only allows the pinned docs inline scripts', () => {
    const sources = directive(defaults.docsCsp, 'script-src');
    expect(sources).toEqual([
      "'self'",
      ...DOCS_INLINE_SCRIPT_HASHES.map((hash) => `'${hash}'`),
    ]);
    expect(sources).not.toContain("'unsafe-inline'");
  });
});

// PKC: upstream checks vercel.json, serve.json, public/_headers and .htaccess
// against the generator's jsDelivr defaults. This fork deploys only to
// Cloudflare, with WASM/OCR through its own proxy Worker (build:deploy's
// VITE_* URLs) and a hand-kept public/_headers, so check those instead.
const deployEnv: Record<string, string> = (() => {
  const script = (
    JSON.parse(read('package.json')) as { scripts: Record<string, string> }
  ).scripts['build:deploy'];
  const assignments = script.slice(0, script.indexOf('&&'));
  const env: Record<string, string> = {};
  for (const m of assignments.matchAll(
    /"([A-Z0-9_]+)=([^"]*)"|\b([A-Z0-9_]+)=('[^']*'|\S+)/g
  )) {
    if (m[1]) env[m[1]] = m[2];
    else env[m[3]] = m[4].replace(/^'|'$/g, '');
  }
  return env;
})();
const deployed = buildSecurityHeaders(deployEnv);

describe('deployment configs match the generator', () => {
  it('reads the deploy settings from build:deploy', () => {
    expect(deployEnv.VITE_WASM_PYMUPDF_URL).toMatch(/^https:\/\//);
    expect(deployEnv.SIMPLE_MODE).toBe('true');
  });

  it('nginx docs config is the generator output for build:deploy', () => {
    expect(read('security-headers-docs.conf')).toBe(deployed.nginxDocs);
  });

  it('public/_headers (the Cloudflare deploy) allows what the build loads', () => {
    const file = read('public/_headers');
    const policy = file
      .split('\n')
      .find((line) => line.trim().startsWith('Content-Security-Policy:'))!
      .replace(/^\s*Content-Security-Policy:\s*/, '');
    const scripts = directive(policy, 'script-src');
    for (const source of deployed.scriptSources) {
      expect(allowedBy(scripts, source), source).toBe(true);
    }
    const connect = directive(policy, 'connect-src');
    for (const origin of deployed.connectOrigins) {
      expect(connect, origin).toContain(origin);
    }
    // The H2 audit point: no public CDN that serves anyone's code.
    expect(policy).not.toContain('cdn.jsdelivr.net');
  });
});

// PKC: script-src drops 'unsafe-inline' and lists the hash of every executable
// inline script instead (APP_INLINE_SCRIPT_HASHES). These tests fail if the
// deployed header or the generator still allows inline, or if a committed page
// grows an inline script whose hash nobody added — which would be blocked at
// runtime once 'unsafe-inline' is gone.
const JS_SCRIPT_TYPES = new Set([
  '',
  'text/javascript',
  'application/javascript',
  'module',
]);

function execInlineHashes(
  html: string,
  { bundleModules }: { bundleModules: boolean }
): string[] {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const body = m[2];
    if (/\bsrc\s*=/i.test(attrs)) continue; // external: covered by 'self'/origins
    const type = (attrs.match(/type\s*=\s*"([^"]*)"/i)?.[1] ?? '')
      .trim()
      .toLowerCase();
    if (!JS_SCRIPT_TYPES.has(type)) continue; // e.g. application/ld+json data block
    if (bundleModules && type === 'module') continue; // Vite bundles these into /assets
    out.push(
      'sha256-' + createHash('sha256').update(body, 'utf8').digest('base64')
    );
  }
  return out;
}

function htmlFilesUnder(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return (fs.readdirSync(abs, { recursive: true }) as string[])
    .filter((f) => typeof f === 'string' && f.endsWith('.html'))
    .map((f) => path.join(dir, f));
}

// Top-level *.html (privacy.html, about.html, the tool landing pages, …) are
// Vite inputs too: classic inline scripts survive into dist, module scripts are
// bundled into /assets. Non-recursive, so dist/ and node_modules/ are not swept.
function rootHtmlFiles(): string[] {
  return fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.html'))
    .map((e) => e.name);
}

describe('app inline-script hashes (script-src without unsafe-inline)', () => {
  const headersScriptSrc = (() => {
    const policy = read('public/_headers')
      .split('\n')
      .find((line) => line.trim().startsWith('Content-Security-Policy:'))!
      .replace(/^\s*Content-Security-Policy:\s*/, '');
    return directive(policy, 'script-src');
  })();
  const generatedScriptSrc = directive(defaults.csp, 'script-src');

  it('public/_headers script-src drops unsafe-inline and lists every app hash', () => {
    expect(headersScriptSrc).not.toContain("'unsafe-inline'");
    for (const hash of APP_INLINE_SCRIPT_HASHES) {
      expect(headersScriptSrc, hash).toContain(`'${hash}'`);
    }
  });

  it('the generated app CSP agrees: no unsafe-inline, every app hash', () => {
    expect(generatedScriptSrc).not.toContain("'unsafe-inline'");
    for (const hash of APP_INLINE_SCRIPT_HASHES) {
      expect(generatedScriptSrc, hash).toContain(`'${hash}'`);
    }
  });

  it('every committed inline script that ships is covered by a listed hash', () => {
    const known = new Set(APP_INLINE_SCRIPT_HASHES);
    const seen = new Set<string>();
    // src/pages/*.html: classic inline scripts survive into dist; a
    // <script type="module"> there is bundled by Vite into /assets (= 'self').
    for (const file of htmlFilesUnder('src/pages')) {
      for (const hash of execInlineHashes(readRaw(file), {
        bundleModules: true,
      })) {
        seen.add(hash);
        expect(
          known.has(hash),
          `${file}: inline script ${hash} is not in APP_INLINE_SCRIPT_HASHES`
        ).toBe(true);
      }
    }
    // public/*.html is served verbatim, so its module scripts stay inline too.
    for (const file of htmlFilesUnder('public')) {
      for (const hash of execInlineHashes(readRaw(file), {
        bundleModules: false,
      })) {
        seen.add(hash);
        expect(
          known.has(hash),
          `${file}: inline script ${hash} is not in APP_INLINE_SCRIPT_HASHES`
        ).toBe(true);
      }
    }
    // Top-level pages (privacy.html, about.html, the tool pages, …) carry the
    // shared theme-boot classic script; Vite keeps it inline in dist.
    for (const file of rootHtmlFiles()) {
      for (const hash of execInlineHashes(readRaw(file), {
        bundleModules: true,
      })) {
        seen.add(hash);
        expect(
          known.has(hash),
          `${file}: inline script ${hash} is not in APP_INLINE_SCRIPT_HASHES`
        ).toBe(true);
      }
    }
    // No stale entries: every listed hash is used by some committed file.
    for (const hash of APP_INLINE_SCRIPT_HASHES) {
      expect(
        seen.has(hash),
        `${hash} is listed but no committed inline script uses it`
      ).toBe(true);
    }
  });
});
