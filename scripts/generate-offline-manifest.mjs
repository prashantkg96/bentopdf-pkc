// Generates dist/offline-manifest.json — the list of asset URLs the service
// worker precaches when the user enables "Offline mode" on the homepage.
//
// Runs at the END of the build (after Vite + the i18n/sitemap/header steps) so
// it captures every emitted asset. We walk the whole dist tree and keep the
// cacheable, runtime-needed files (JS/WASM/CSS/fonts/images/locale JSON),
// excluding source maps and pre-compressed (.br/.gz) variants and HTML (the
// loaded shell is already runtime-cached by the SW's network-first strategy).
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const DIST = 'dist';
const BASE = (process.env.BASE_URL || '/').replace(/\/?$/, '/'); // trailing slash

// .otf is left out on purpose: only the four CJK fonts in fonts/noto use it, at
// 16 MB each. They are kept on the device after their first use instead
// (src/js/utils/font-loader.ts). The other scripts' fonts, 4 MB in all, are in.
//
// Includes .html — PKC PDF Tools tools are separate pages (merge-pdf.html, …), so
// they must be cached for offline navigation to work, not just their assets.
const CACHEABLE =
  /\.(html|js|mjs|css|wasm|whl|zip|json|png|jpe?g|gif|svg|woff2?|ttf)$/i;
const EXCLUDE = /\.(map|br|gz)$/i;

// Office→PDF is the one family of tools that cannot work offline: it runs on a
// ~75 MB LibreOffice WASM payload served from the proxy Worker (three times
// Cloudflare's 25 MiB per-asset limit, so it is never bundled). Precaching its
// code would claim an offline capability we cannot deliver.
//
// We drop each tool's own JS chunk but KEEP its HTML shell, so navigating there
// offline still renders a real page — src/js/utils/internet-required.ts, which
// lives in the always-cached shared bundle, then swaps the drop zone for a
// "needs an internet connection" notice.
//
// libreoffice-loader-*.js is deliberately NOT excluded: pdf-workflow.html
// statically imports it (and modulepreloads it), so dropping it would break the
// whole workflow page offline, not just the Office nodes. It is 16 KB.
const INTERNET_REQUIRED =
  require('../src/js/config/internet-required-tools.json').tools;
const internetRequiredChunk = new RegExp(
  `^assets/(?:${INTERNET_REQUIRED.join('|')})-[A-Za-z0-9_-]+\.js$`
);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// The app's own fonts for other scripts (scripts/fetch-script-fonts.mjs) must
// have reached dist: without them OCR falls back to a font that has no Hindi.
if (!process.env.VITE_OCR_FONT_BASE_URL?.trim()) {
  const missing = Object.keys(require('./script-fonts.sha256.json')).filter(
    (file) => !existsSync(join(DIST, 'fonts/noto', file))
  );
  if (missing.length > 0) {
    throw new Error(
      `[offline-manifest] fonts missing from dist: ${missing.join(', ')}. ` +
        'Run `npm run fonts:fetch`, then build again.'
    );
  }
}

const skippedOfflineChunks = [];
const localUrls = walk(DIST)
  .filter((f) => CACHEABLE.test(f) && !EXCLUDE.test(f))
  .map((f) => relative(DIST, f).split(sep).join('/'))
  .filter((p) => p !== 'offline-manifest.json')
  .filter((p) => {
    if (!internetRequiredChunk.test(p)) return true;
    skippedOfflineChunks.push(p);
    return false;
  })
  .map((p) => BASE + p)
  .sort();

// CDN-hosted WASM packages loaded at RUNTIME by several tools (compress,
// PDF/A, merge/bookmarks/metadata, extract, deskew, e-book conversions).
// They live off-site, NOT in dist, so the dist walk above misses them —
// and without precaching them those tools break the moment you go offline
// (this is why "Compress PDF" failed offline). Keep versions in sync with
// src/js/utils/wasm-provider.ts (CDN_DEFAULTS) + src/js/const/cdn-version.ts.
//
// PKC: every off-site URL below is built from the SAME VITE_* base the app
// itself loads from, falling back to jsDelivr only when the variable is unset
// (upstream's default). The deploy build routes all of these through the
// first-party wasm proxy Worker, and the site CSP does not allow jsDelivr, so
// listing jsDelivr URLs here meant the service worker could fetch none of them
// (33 of 33 failed) — and even had it cached them, the app never requests
// those URLs, so nothing would have matched offline.
const JSDELIVR = 'https://cdn.jsdelivr.net/npm';
const GS = '@bentopdf/gs-wasm@0.1.1';
const CPDF = 'coherentpdf@2.5.5';
const PYMUPDF = '@bentopdf/pymupdf-wasm@0.11.16';

const env = process.env;
// Join a base (directory) URL and a relative path, tolerating a missing or
// doubled trailing slash on the base exactly as the app's own loaders do.
const under = (base, rel) => `${base.replace(/\/+$/, '')}/${rel}`;
const PYMUPDF_BASE = env.VITE_WASM_PYMUPDF_URL || `${JSDELIVR}/${PYMUPDF}/`;
const GS_BASE = env.VITE_WASM_GS_URL || `${JSDELIVR}/${GS}/assets/`;
const CPDF_BASE = env.VITE_WASM_CPDF_URL || `${JSDELIVR}/${CPDF}/dist/`;

const cdnWasmUrls = [
  // Ghostscript — PDF/A conversion, Font to Outline.
  under(GS_BASE, 'gs.js'),
  under(GS_BASE, 'gs.wasm'),
  // CoherentPDF — merge, split-by-bookmarks, table of contents, metadata, JSON.
  under(CPDF_BASE, 'coherentpdf.browser.min.js'),
  // PyMuPDF (pyodide runtime + every Python wheel it can load) — compress,
  // extract images/tables, deskew, EPUB/MOBI/FB2/XPS/CBZ conversions, etc.
  under(PYMUPDF_BASE, 'dist/index.js'),
  ...[
    'pyodide.js',
    'pyodide.asm.js',
    'pyodide.asm.wasm',
    'pyodide-lock.json',
    'python_stdlib.zip',
    'pymupdf-1.26.3-cp313-none-pyodide_2025_0_wasm32.whl',
    'pymupdf4llm-0.0.27-py3-none-any.whl',
    'pdf2docx-0.5.8-py3-none-any.whl',
    'python_docx-1.2.0-py3-none-any.whl',
    'fonttools-4.56.0-py3-none-any.whl',
    'lxml-5.4.0-cp313-cp313-pyodide_2025_0_wasm32.whl',
    'numpy-2.2.5-cp313-cp313-pyodide_2025_0_wasm32.whl',
    'opencv_python-4.11.0.86-cp313-cp313-pyodide_2025_0_wasm32.whl',
    'typing_extensions-4.12.2-py3-none-any.whl',
  ].map((f) => under(PYMUPDF_BASE, `assets/${f}`)),
];

// Tesseract.js (OCR PDF, Compare via OCR) also loads from jsDelivr at runtime:
// a worker script, ONE core WASM variant chosen by the browser's SIMD support,
// and per-language training data. Versions are read from the installed package
// so they can't drift from what tesseract.js actually requests. We precache the
// worker + ALL core variants (so whichever the browser selects is covered) +
// ENGLISH data (both the LSTM "best_int" and the legacy dirs, since the path
// depends on the OEM). Non-English OCR languages (100+) are far too large to
// bundle — they still download on first use and only work offline afterwards.
const tessPkg = require('tesseract.js/package.json');
const tessVer = tessPkg.version; // e.g. 7.0.0
const tessCoreVer = (tessPkg.dependencies['tesseract.js-core'] || '').replace(
  /^\D*/,
  ''
); // "^7.0.0" -> "7.0.0" (matches tesseract.js's own coreVersion.substring(1))
const TESS_CORE_VARIANTS = [
  'tesseract-core',
  'tesseract-core-lstm',
  'tesseract-core-simd',
  'tesseract-core-simd-lstm',
  'tesseract-core-relaxedsimd',
  'tesseract-core-relaxedsimd-lstm',
];
// Same rule as above: src/js/utils/tesseract-runtime.ts hands these VITE_*
// values to tesseract.js, which appends `/<variant>.wasm.js` to corePath and
// `/<lang>.traineddata.gz` to langPath. With a custom langPath there is no
// version segment (the proxy's /tesseract-lang/ route picks one), so one URL
// covers English instead of the two versioned jsDelivr ones.
const TESS_CORE_BASE =
  env.VITE_TESSERACT_CORE_URL ||
  `${JSDELIVR}/tesseract.js-core@v${tessCoreVer}`;
const tesseractUrls = [
  env.VITE_TESSERACT_WORKER_URL ||
    `${JSDELIVR}/tesseract.js@v${tessVer}/dist/worker.min.js`,
  ...TESS_CORE_VARIANTS.flatMap((v) => [
    under(TESS_CORE_BASE, `${v}.wasm.js`),
    under(TESS_CORE_BASE, `${v}.wasm`),
  ]),
  ...(env.VITE_TESSERACT_LANG_URL
    ? [under(env.VITE_TESSERACT_LANG_URL, 'eng.traineddata.gz')]
    : [
        `${JSDELIVR}/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz`,
        `${JSDELIVR}/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz`,
      ]),
];

// PDF Editor fallback font. PDFium fetches it for any page whose fonts are not
// embedded (Helvetica, Arial...); without it such pages render blank offline,
// the same symptom as when the CSP blocked it online. Only the Latin pack
// (~630 KB) is precached: the CJK/Arabic/Hebrew packs are 4-16 MB each and
// still download on first use. The path is read from editor-fonts.ts so the
// two cannot drift apart.
const editorFontsSrc = readFileSync('src/js/config/editor-fonts.ts', 'utf8');
const latinFont = editorFontsSrc.match(/latin:\s*'([^']+)'/)?.[1];
if (!latinFont) {
  throw new Error(
    '[offline-manifest] could not find the latin pack in src/js/config/editor-fonts.ts'
  );
}
const editorFontUrls = [
  under(
    env.VITE_EMBEDPDF_FONTS_URL || 'https://cdn.jsdelivr.net/npm/@embedpdf',
    latinFont
  ),
];

// BASE (the tools index itself) is prepended so the installed PWA's start_url
// is guaranteed cached — otherwise launching the app offline shows "page
// unavailable" even though the tool sub-pages are cached.
const urls = [
  BASE,
  ...localUrls,
  ...cdnWasmUrls,
  ...tesseractUrls,
  ...editorFontUrls,
];

const manifest = { base: BASE, count: urls.length, urls };
writeFileSync(join(DIST, 'offline-manifest.json'), JSON.stringify(manifest));
// Fail loudly rather than silently precaching Office→PDF again. If rollup ever
// changes its chunk naming, the regex above stops matching and this catches it
// instead of the exclusion quietly becoming a no-op.
if (skippedOfflineChunks.length !== INTERNET_REQUIRED.length) {
  throw new Error(
    `[offline-manifest] expected to exclude ${INTERNET_REQUIRED.length} ` +
      `internet-required tool chunks, excluded ${skippedOfflineChunks.length}: ` +
      `${skippedOfflineChunks.join(', ') || '(none)'}. ` +
      `Check the asset naming against internet-required-tools.json.`
  );
}

console.log(
  `[offline-manifest] wrote ${urls.length} asset URLs (base ${BASE})`
);
console.log(
  `[offline-manifest] excluded ${skippedOfflineChunks.length} internet-required tool chunk(s); ` +
    `their HTML shells stay cached so the offline notice can render`
);
