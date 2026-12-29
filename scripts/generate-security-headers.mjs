#!/usr/bin/env node
// Builds the Content-Security-Policy and friends from the VITE_* URLs the app
// was built with. Ported from upstream f1d685bc (buildSecurityHeaders, docs
// script hashes, version-pinned jsDelivr sources), with the PKC differences
// marked "PKC:" below. src/tests/csp-headers.test.ts checks it.
import { existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function originOf(urlStr) {
  if (!urlStr) return null;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

const JSDELIVR_HOST = 'cdn.jsdelivr.net';

// The docs (VitePress) pages' two inline scripts: dark-mode and mac-os checks.
// `metaChunk: true` in docs/.vitepress/config.mts keeps the page hash map out
// of the page, so these are the only ones. If a VitePress upgrade changes
// them, the docs build's inline scripts must be re-hashed here.
export const DOCS_INLINE_SCRIPT_HASHES = [
  'sha256-DQUgNM9X0iH2019NkUxeBvnBoEoRKkHBc/I0iLqPNPA=',
  'sha256-La1r0VSk0Po4KFI0duEKhmPu+u0I416JW3oONqtdf4M=',
];

// PKC: SHA-256 of every EXECUTABLE inline <script> that survives the build into
// dist/ (classic inline scripts in src/pages/*.html, and the passthrough pdf.js
// viewer HTML under public/). Listing them lets script-src drop 'unsafe-inline',
// which on a site that handles bank statements is CSP's main XSS backstop. Inline
// <script type="module"> under src/pages is bundled by Vite into /assets/*.js
// ('self'), so it needs no hash; <script type="application/ld+json"> is a data
// block script-src does not govern. Regenerate after touching any inline script
// or upgrading the bundled viewers: `node scripts/pkc/list-inline-script-hashes.mjs`
// (run a build first; it scans dist/ and flags any hash missing from this list).
// src/tests/csp-headers.test.ts fails if a committed inline script is not listed.
export const APP_INLINE_SCRIPT_HASHES = [
  // Before-paint theme/glass boot — every tool and content page.
  'sha256-n2A13V5ky/z4I3uDe+1krrzy9wu9/0sSpYs8utsPcQE=',
  // Home page (simple-index.html, shipped as index.html): its own
  // before-paint theme/glass boot, which differs from the shared one above.
  'sha256-zOaDjLt9C6A+wnNCReb799zyZj7cN8kWqgu4Gi1XmIU=',
  // Home page (simple-index.html -> index.html): the top-pills CSS/JS loader.
  'sha256-D+3lsrkXR4TpuxDAkhPbK2HsPTeefCNHFg1fkFAOfPs=',
  // pdf-multi-tool: the top-pill nav loader guard.
  'sha256-oDVo5flmexIzgQTK/HopiMG6IClQDWL03Xlzo5C6llQ=',
  // Bundled pdf.js annotation viewer (public/pdfjs-annotation-viewer/web/viewer.html).
  'sha256-Jim9P2dhhTCvyOxzr9DcPNayxTW9ZYr1t4ngKQVh1LI=',
  // Bundled pdf.js form viewer (public/pdfjs-viewer/form-viewer.html, type=module).
  'sha256-+/Xb3W79Si74FiijrMX4xRz6eRuxeIp9MYrfC3OxDjo=',
  // Bundled pdf.js sign viewer (public/pdfjs-viewer/sign-viewer.html, type=module).
  'sha256-tt5AKD508rKwlkfB8XLmxXddAVrJA0aexFGviLaOXJo=',
];

// jsDelivr serves every npm package and GitHub repo, so allowing its origin
// allows anyone's script. Allow only the version-pinned directory instead.
function toScriptSource(url) {
  const origin = originOf(url);
  if (!origin) return null;
  const { host, pathname } = new URL(url);
  if (host !== JSDELIVR_HOST) return origin;
  const directory = /\.m?js$/.test(pathname)
    ? pathname.replace(/[^/]*$/, '')
    : pathname.replace(/\/?$/, '/');
  return `${origin}${directory.replace(/;/g, '%3B').replace(/,/g, '%2C')}`;
}

function uniq(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

const DEFAULT_WASM_URLS = {
  pymupdf: 'https://cdn.jsdelivr.net/npm/@bentopdf/pymupdf-wasm@0.11.16/',
  gs: 'https://cdn.jsdelivr.net/npm/@bentopdf/gs-wasm@0.1.1/assets/',
  cpdf: 'https://cdn.jsdelivr.net/npm/coherentpdf@2.5.5/dist/',
};

const tesseractPackage = createRequire(import.meta.url)(
  'tesseract.js/package.json'
);
const DEFAULT_TESSERACT_WORKER_URL = `https://cdn.jsdelivr.net/npm/tesseract.js@v${tesseractPackage.version}/dist/worker.min.js`;
const DEFAULT_TESSERACT_CORE_URL = `https://cdn.jsdelivr.net/npm/tesseract.js-core@v${tesseractPackage.dependencies['tesseract.js-core'].substring(1)}/`;

// PKC: no default CORS-proxy origin. Upstream defaults to its own Worker,
// which would put a live connect-src permission for someone else's
// infrastructure into our CSP. This deploy does not set VITE_CORS_PROXY_URL,
// so the directive omits it; set that env var to allow your own proxy.
const DEFAULT_OCR_FONT_CDN_ORIGIN = 'https://rawcdn.githack.com';
// PKC: the PDF Editor's PDFium engine fetches a fallback font for every page
// that uses a font the PDF does not embed. If its origin is missing from
// connect-src those pages render blank (see src/js/config/editor-fonts.ts).
const DEFAULT_EDITOR_FONTS_URL = 'https://cdn.jsdelivr.net';

const COMMON_HEADERS = [
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-XSS-Protection', '1; mode=block'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  [
    'Permissions-Policy',
    'geolocation=(), camera=(), microphone=(), payment=(), usb=(), interest-cohort=()',
  ],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Embedder-Policy', 'credentialless'],
  ['Cross-Origin-Resource-Policy', 'cross-origin'],
];

function urlOrDefault(value, fallback) {
  return originOf(value) ? value : fallback;
}

export function buildSecurityHeaders(env = process.env) {
  const wasmUrls = [
    urlOrDefault(env.VITE_WASM_PYMUPDF_URL, DEFAULT_WASM_URLS.pymupdf),
    urlOrDefault(env.VITE_WASM_GS_URL, DEFAULT_WASM_URLS.gs),
    urlOrDefault(env.VITE_WASM_CPDF_URL, DEFAULT_WASM_URLS.cpdf),
  ];
  const wasmOrigins = wasmUrls.map(originOf);

  const tesseractOrigins = uniq([
    originOf(env.VITE_TESSERACT_WORKER_URL),
    originOf(env.VITE_TESSERACT_CORE_URL),
    originOf(env.VITE_TESSERACT_LANG_URL),
  ]);

  const corsProxyOrigin = originOf(env.VITE_CORS_PROXY_URL);

  const ocrFontOrigin =
    originOf(env.VITE_OCR_FONT_BASE_URL) || DEFAULT_OCR_FONT_CDN_ORIGIN;

  const editorFontOrigin = originOf(
    urlOrDefault(env.VITE_EMBEDPDF_FONTS_URL, DEFAULT_EDITOR_FONTS_URL)
  );

  const scriptSources = uniq([
    ...wasmUrls.map(toScriptSource),
    toScriptSource(
      urlOrDefault(env.VITE_TESSERACT_WORKER_URL, DEFAULT_TESSERACT_WORKER_URL)
    ),
    toScriptSource(
      urlOrDefault(env.VITE_TESSERACT_CORE_URL, DEFAULT_TESSERACT_CORE_URL)
    ),
  ]);
  const connectOrigins = uniq([
    ...wasmOrigins,
    ...tesseractOrigins,
    corsProxyOrigin,
    ocrFontOrigin,
    editorFontOrigin,
  ]);
  const fontOrigins = uniq([ocrFontOrigin]);

  const githubStarsDisabled =
    env.DISABLE_GITHUB_STARS === 'true' || env.SIMPLE_MODE === 'true';
  const githubApiSource = githubStarsDisabled ? '' : ' https://api.github.com';

  const directives = [
    `default-src 'self'`,
    `script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob: ${APP_INLINE_SCRIPT_HASHES.map((hash) => `'${hash}'`).join(' ')} ${scriptSources.join(' ')}`.trim(),
    `worker-src 'self' blob:`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob: https:`,
    // PKC: no Google Fonts, here or in public/_headers. The app's typefaces are its
    // own or the main site's, so nothing it draws should reach Google.
    `font-src 'self' data: ${fontOrigins.join(' ')}`.trim(),
    `connect-src 'self' blob:${githubApiSource} ${connectOrigins.join(' ')}`.trim(),
    `object-src 'none'`,
    `base-uri 'self'`,
    `frame-src 'self' blob:`,
    `frame-ancestors 'self'`,
    `form-action 'self'`,
  ];

  const docsDirectives = [
    `default-src 'self'`,
    `script-src 'self' ${DOCS_INLINE_SCRIPT_HASHES.map((hash) => `'${hash}'`).join(' ')}`,
    `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
    `img-src 'self' data: blob: https:`,
    `font-src 'self' data: https://fonts.gstatic.com ${fontOrigins.join(' ')}`.trim(),
    `connect-src 'self'${githubApiSource} https://fonts.gstatic.com ${connectOrigins.join(' ')}`.trim(),
    `object-src 'none'`,
    `base-uri 'self'`,
    `frame-ancestors 'self'`,
    `form-action 'self'`,
  ];

  const csp = directives.join('; ');
  const docsCsp = docsDirectives.join('; ');

  const nginxHeaders = (policy) =>
    [['Content-Security-Policy', policy], ...COMMON_HEADERS]
      .map(([name, value]) => `add_header ${name} "${value}" always;\n`)
      .join('');

  const staticHeaders = [
    '/*',
    `  Content-Security-Policy: ${csp}`,
    ...COMMON_HEADERS.map(([name, value]) => `  ${name}: ${value}`),
    '',
    ...['/docs', '/docs/*'].flatMap((docsPath) => [
      docsPath,
      '  ! Content-Security-Policy',
      `  Content-Security-Policy: ${docsCsp}`,
      '',
    ]),
  ].join('\n');

  return {
    csp,
    docsCsp,
    scriptSources,
    connectOrigins,
    nginx: nginxHeaders(csp),
    nginxDocs: nginxHeaders(docsCsp),
    staticHeaders,
  };
}

function main() {
  const headers = buildSecurityHeaders();
  const outPath = join(repoRoot, 'security-headers.conf');
  const docsOutPath = join(repoRoot, 'security-headers-docs.conf');
  writeFileSync(outPath, headers.nginx);
  writeFileSync(docsOutPath, headers.nginxDocs);
  console.log(
    `[security-headers] wrote ${outPath} with ${headers.scriptSources.length} script-src / ${headers.connectOrigins.length} connect-src source(s)`
  );
  console.log(`[security-headers] wrote ${docsOutPath} (docs CSP)`);
  // PKC: the Cloudflare deploy uses the hand-kept public/_headers (it adds the
  // Web Analytics beacon and HSTS); the test keeps it in step with this file.
  const distDir = join(repoRoot, 'dist');
  const customHeaders = join(repoRoot, 'public', '_headers');
  if (existsSync(customHeaders)) {
    console.log(
      `[security-headers] kept your own ${customHeaders} for static hosts`
    );
  } else if (existsSync(distDir)) {
    const distOutPath = join(distDir, '_headers');
    writeFileSync(distOutPath, headers.staticHeaders);
    console.log(`[security-headers] wrote ${distOutPath}`);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
