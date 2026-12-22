import fs from 'fs';
import path from 'path';
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'url';
import { serializeJsonLd } from './json-ld.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DIST_DIR = path.resolve(__dirname, '../dist');
const LOCALES_DIR = path.resolve(__dirname, '../public/locales');
const SITE_URL = (
  process.env.SITE_URL || 'https://prashantkumarchandra.in/toolkits/pdf-tools'
).replace(/\/+$/, '');
const BASE_PATH = (process.env.BASE_URL || '/').replace(/\/$/, '');

const languages = fs.readdirSync(LOCALES_DIR).filter((file) => {
  return fs.statSync(path.join(LOCALES_DIR, file)).isDirectory();
});

const toCamelCase = (str) => {
  return str.replace(/-([a-z])/g, (g) => g[1].toUpperCase());
};

const KEY_MAPPING = {
  index: 'home',
  404: 'notFound',
};

// The set of actual tool pages (everything under src/pages). Only these get the
// injected back/breadcrumb header + footer — not the index/category/legal pages.
const TOOL_PAGES = (() => {
  try {
    const dir = path.resolve(__dirname, '../src/pages');
    return new Set(
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.html'))
        .map((f) => f.replace('.html', ''))
    );
  } catch {
    return new Set();
  }
})();

// The tools.json key for a page. Filenames don't always match the key
// (bookmark -> editBookmarks, edit-pdf -> pdfEditor, organize-pdf ->
// duplicateOrganize), so prefer the key the page declares on its
// <h1 data-i18n="tools:KEY.name">; fall back to the filename-derived key.
function resolveToolKey(document, filenameNoExt) {
  const h1 = document.querySelector('h1[data-i18n^="tools:"]');
  if (h1) {
    const m = (h1.getAttribute('data-i18n') || '').match(/^tools:([^.]+)\./);
    if (m) return m[1];
  }
  return KEY_MAPPING[filenameNoExt] || toCamelCase(filenameNoExt);
}

function prettifyToolName(slug) {
  return slug
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bPdf\b/g, 'PDF');
}

function loadAllTranslations() {
  const translations = {};
  for (const lang of languages) {
    if (lang === 'en') continue;
    const commonPath = path.join(LOCALES_DIR, `${lang}/common.json`);
    const toolsPath = path.join(LOCALES_DIR, `${lang}/tools.json`);
    translations[lang] = {
      common: fs.existsSync(commonPath)
        ? JSON.parse(fs.readFileSync(commonPath, 'utf-8'))
        : {},
      tools: fs.existsSync(toolsPath)
        ? JSON.parse(fs.readFileSync(toolsPath, 'utf-8'))
        : {},
    };
  }
  return translations;
}

function loadEnglishTools() {
  const toolsPath = path.join(LOCALES_DIR, 'en/tools.json');
  if (!fs.existsSync(toolsPath)) return {};
  return JSON.parse(fs.readFileSync(toolsPath, 'utf-8'));
}

const ENGLISH_TOOLS = loadEnglishTools();

// TODO@ALAM: Let users build only a single language
function buildUrl(langPrefix, pagePath) {
  const parts = [SITE_URL];
  if (BASE_PATH && BASE_PATH !== '') parts.push(BASE_PATH.replace(/^\//, ''));
  if (langPrefix) parts.push(langPrefix);
  if (pagePath) parts.push(pagePath.replace(/^\//, ''));
  // PKC: the home page's own address ends in a slash; without it the site answers with a
  // redirect, and a canonical that redirects names a page search engines will not index.
  if (!langPrefix && !pagePath)
    return `${parts.join('/').replace(/\/+$/, '')}/`;
  return parts.filter(Boolean).join('/').replace(/\/+$/, '') || SITE_URL;
}

const ORGANIZATION_LD_MARKER = 'data-pkc-organization';

// PWA installability. Without a <link rel="manifest"> on the page a visitor is
// actually looking at, the browser has nothing to install and can only offer a
// plain "Add to Home screen" bookmark. Only index.html/simple-index.html shipped
// one, so every tool page -- where most visitors land, from search or a shared
// link -- silently degraded to a shortcut.
//
// Absolute, not relative: a bare `site.webmanifest` next to a page at
// <base>/<lang>/<tool> resolves to <base>/<lang>/site.webmanifest, which does
// not exist. BASE_PATH is the one correct root.
function ensureManifestLink(document) {
  if (document.querySelector('link[rel="manifest"]')) return;
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = `${BASE_PATH}/site.webmanifest`;
  document.head.appendChild(link);
}

function injectOrganizationLd() {
  // PKC: intentionally a no-op. Upstream PKC PDF Tools injected an Organization
  // schema with PKC PDF Tools social links here; we don't want that branding.
}

const BREADCRUMB_MARKER = 'data-pkc-breadcrumb';

function injectToolBreadcrumb(document, lang, toolName, toolUrl) {
  if (document.querySelector(`[${BREADCRUMB_MARKER}]`)) return;

  const homeUrl = buildUrl(lang === 'en' ? '' : lang, '');
  // Trailing slash keeps the link inside the service-worker scope
  // (/toolkits/pdf-tools/); without it, "Back to Tools" fails offline (the URL
  // is above the SW scope and relies on the Worker's redirect, which needs net).
  const homeHref = homeUrl.endsWith('/') ? homeUrl : homeUrl + '/';

  // PKC: a consistent page-level tool header — "← Back to Tools" plus the
  // "pdf-tools › <Tool>" breadcrumb — inserted right after the privacy banner
  // on EVERY tool page (including the full-screen builders that have no card),
  // left-aligned to the content shell. Replaces the old in-card breadcrumb;
  // the old in-card #back-to-tools button is hidden via CSS.
  const header = document.createElement('div');
  header.className = 'pkc-tool-header';
  header.setAttribute(BREADCRUMB_MARKER, '');

  const back = document.createElement('a');
  back.href = homeHref;
  back.className = 'pkc-back-link';
  const backArrow = document.createElement('span');
  backArrow.setAttribute('aria-hidden', 'true');
  backArrow.textContent = '←';
  back.appendChild(backArrow);
  back.appendChild(document.createTextNode(' Back to Tools'));

  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', 'Breadcrumb');
  nav.className = 'pkc-crumb';

  const homeLink = document.createElement('a');
  homeLink.href = homeHref;
  homeLink.textContent = 'pdf-tools';

  const sep = document.createElement('span');
  sep.setAttribute('aria-hidden', 'true');
  sep.className = 'pkc-crumb-sep';
  sep.textContent = '›';

  const current = document.createElement('span');
  current.setAttribute('aria-current', 'page');
  current.textContent = toolName;

  nav.appendChild(homeLink);
  nav.appendChild(sep);
  nav.appendChild(current);

  header.appendChild(back);
  header.appendChild(nav);

  // Lay the header out to the LEFT of the privacy banner on the same row
  // (banner stays centered in the shell, header fills the left gap, both
  // vertically centered). Falls back to a bare header if the banner is absent.
  const banner = document.querySelector('.pkc-love-note');
  if (banner && banner.parentNode) {
    const intro = document.createElement('div');
    intro.className = 'pkc-tool-intro pkc-shell';
    banner.parentNode.insertBefore(intro, banner);
    intro.appendChild(header); // left column
    intro.appendChild(banner); // centered column
  } else {
    header.classList.add('pkc-shell');
    document.body.insertBefore(header, document.body.firstChild);
  }

  // AGPL-3.0 source offer lives in the page FOOTER. Standard tool pages render
  // it from the footer-simple partial; the full-screen builders have no
  // {{> footer}}, so inject the footer here when one isn't already present.
  if (!document.querySelector('.pkc-tool-footer')) {
    const footer = document.createElement('footer');
    footer.className = 'pkc-tool-footer';
    const p = document.createElement('p');
    p.appendChild(
      document.createTextNode('Free, private, in-browser PDF tools · ')
    );
    const src = document.createElement('a');
    src.href = 'https://github.com/prashantkg96/bentopdf-pkc';
    src.target = '_blank';
    src.rel = 'noopener';
    src.textContent = 'Source (AGPL-3.0)';
    p.appendChild(src);
    footer.appendChild(p);
    document.body.appendChild(footer);
  }

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'pdf-tools',
        item: homeUrl,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: toolName,
        item: toolUrl,
      },
    ],
  };

  const script = document.createElement('script');
  script.setAttribute('type', 'application/ld+json');
  script.setAttribute(BREADCRUMB_MARKER, '');
  script.textContent = serializeJsonLd(ld);
  document.body.appendChild(script);
}

function resolveToolName(translationKey, langTools) {
  const langEntry = langTools && langTools[translationKey];
  if (langEntry && langEntry.name) return langEntry.name;
  const enEntry = ENGLISH_TOOLS[translationKey];
  return enEntry && enEntry.name ? enEntry.name : null;
}

function processFileForLanguage(
  originalContent,
  file,
  lang,
  translations,
  langDir
) {
  const filenameNoExt = file.replace('.html', '');
  let translationKey = toCamelCase(filenameNoExt);
  if (KEY_MAPPING[filenameNoExt]) {
    translationKey = KEY_MAPPING[filenameNoExt];
  }

  const { tools } = translations[lang];
  const dom = new JSDOM(originalContent);
  const document = dom.window.document;

  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';

  let title = null;
  let description = null;

  if (tools[translationKey]) {
    title =
      tools[translationKey].pageTitle ||
      (tools[translationKey].name
        ? `${tools[translationKey].name} - PKC PDF Tools`
        : null);
    description = tools[translationKey].subtitle;
  }

  if (title) {
    document.title = title;
    const metaTitle = document.querySelector('meta[property="og:title"]');
    if (metaTitle) metaTitle.content = title;
    const metaTwitterTitle = document.querySelector(
      'meta[name="twitter:title"]'
    );
    if (metaTwitterTitle) metaTwitterTitle.content = title;
  }

  if (description) {
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.content = description;
    const metaOgDesc = document.querySelector(
      'meta[property="og:description"]'
    );
    if (metaOgDesc) metaOgDesc.content = description;
    const metaTwitterDesc = document.querySelector(
      'meta[name="twitter:description"]'
    );
    if (metaTwitterDesc) metaTwitterDesc.content = description;
  }

  document
    .querySelectorAll('link[rel="alternate"][hreflang]')
    .forEach((el) => el.remove());

  const pagePath = filenameNoExt === 'index' ? '' : filenameNoExt;

  languages.forEach((l) => {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.hreflang = l;
    link.href = buildUrl(l === 'en' ? '' : l, pagePath);
    document.head.appendChild(link);
  });

  const defaultLink = document.createElement('link');
  defaultLink.rel = 'alternate';
  defaultLink.hreflang = 'x-default';
  defaultLink.href = buildUrl('', pagePath);
  document.head.appendChild(defaultLink);

  const localizedUrl = buildUrl(lang, pagePath);
  const canonicalUrl = buildUrl('', pagePath);
  ensureManifestLink(document);

  let canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.rel = 'canonical';
    document.head.appendChild(canonical);
  }
  canonical.href = canonicalUrl;

  const ogUrl = document.querySelector('meta[property="og:url"]');
  if (ogUrl) ogUrl.content = localizedUrl;
  const twitterUrl = document.querySelector('meta[name="twitter:url"]');
  if (twitterUrl) twitterUrl.content = localizedUrl;

  injectOrganizationLd(document);

  const localizedToolName = resolveToolName(translationKey, tools);
  if (localizedToolName) {
    injectToolBreadcrumb(document, lang, localizedToolName, localizedUrl);
  }

  const links = document.querySelectorAll('a[href]');
  links.forEach((link) => {
    const href = link.getAttribute('href');
    if (!href) return;

    if (
      href.startsWith('http') ||
      href.startsWith('//') ||
      href.startsWith('#') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:') ||
      href.startsWith('javascript:') ||
      href.startsWith('data:') ||
      href.startsWith('vbscript:')
    ) {
      return;
    }

    if (href.startsWith('/assets/') || href.includes('/assets/')) return;

    const langPrefixRegex = new RegExp(
      `^(${BASE_PATH})?/(${languages.join('|')})(/|$)`
    );
    if (langPrefixRegex.test(href)) return;

    let newHref;
    if (href.startsWith('/')) {
      const pathWithoutBase = href.startsWith(BASE_PATH)
        ? href.slice(BASE_PATH.length)
        : href;
      newHref = `${BASE_PATH}/${lang}${pathWithoutBase}`;
    } else {
      newHref = `${BASE_PATH}/${lang}/${href}`;
    }

    link.setAttribute('href', newHref);
  });

  const result = dom.serialize();

  dom.window.close();

  fs.writeFileSync(path.join(langDir, file), result);
}

function updateEnglishFile(filePath, originalContent) {
  const filenameNoExt = path.basename(filePath, '.html');
  const dom = new JSDOM(originalContent);
  const document = dom.window.document;

  document
    .querySelectorAll('link[rel="alternate"][hreflang]')
    .forEach((el) => el.remove());

  const pagePath = filenameNoExt === 'index' ? '' : filenameNoExt;
  const canonicalUrl = buildUrl('', pagePath);

  languages.forEach((l) => {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.hreflang = l;
    link.href = buildUrl(l === 'en' ? '' : l, pagePath);
    document.head.appendChild(link);
  });

  const defaultLink = document.createElement('link');
  defaultLink.rel = 'alternate';
  defaultLink.hreflang = 'x-default';
  defaultLink.href = canonicalUrl;
  document.head.appendChild(defaultLink);

  ensureManifestLink(document);

  let canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.rel = 'canonical';
    document.head.appendChild(canonical);
  }
  canonical.href = canonicalUrl;

  const ogUrl = document.querySelector('meta[property="og:url"]');
  if (ogUrl) ogUrl.content = canonicalUrl;
  const twitterUrl = document.querySelector('meta[name="twitter:url"]');
  if (twitterUrl) twitterUrl.content = canonicalUrl;

  injectOrganizationLd(document);

  // Every tool page (under src/pages) gets the header/breadcrumb/footer. The
  // name comes from the page's declared tools key, then its <h1> text, then a
  // prettified slug — so a filename/key mismatch can't drop the header.
  if (TOOL_PAGES.has(filenameNoExt)) {
    const key = resolveToolKey(document, filenameNoExt);
    let toolName = resolveToolName(key, ENGLISH_TOOLS);
    if (!toolName) {
      const h1 = document.querySelector('h1');
      const txt =
        h1 && h1.textContent ? h1.textContent.trim().replace(/\s+/g, ' ') : '';
      toolName =
        txt && txt.length <= 48 ? txt : prettifyToolName(filenameNoExt);
    }
    injectToolBreadcrumb(document, 'en', toolName, canonicalUrl);
  }

  const result = dom.serialize();

  dom.window.close();

  fs.writeFileSync(filePath, result);
}

async function generateI18nPages() {
  console.log('🌍 Generating i18n pages...');
  console.log(`   SITE_URL: ${SITE_URL}`);
  console.log(`   BASE_PATH: ${BASE_PATH || '/'}`);
  console.log(`   Languages: ${languages.length} (${languages.join(', ')})`);

  if (!fs.existsSync(DIST_DIR)) {
    console.error('❌ dist directory not found. Please run build first.');
    process.exit(1);
  }

  console.log('   Loading translations...');
  const translations = loadAllTranslations();

  const htmlFiles = fs
    .readdirSync(DIST_DIR)
    .filter((file) => file.endsWith('.html'));

  console.log(`   Processing ${htmlFiles.length} HTML files...`);

  for (const lang of languages) {
    if (lang === 'en') continue;
    const langDir = path.join(DIST_DIR, lang);
    if (!fs.existsSync(langDir)) {
      fs.mkdirSync(langDir, { recursive: true });
    }
  }

  let processed = 0;
  const total = htmlFiles.length * (languages.length - 1);

  for (const file of htmlFiles) {
    const filePath = path.join(DIST_DIR, file);
    const originalContent = fs.readFileSync(filePath, 'utf-8');

    for (const lang of languages) {
      if (lang === 'en') continue;

      const langDir = path.join(DIST_DIR, lang);

      processFileForLanguage(
        originalContent,
        file,
        lang,
        translations,
        langDir
      );

      processed++;
      if (processed % 10 === 0 || processed === total) {
        console.log(`   Progress: ${processed}/${total} pages`);
      }

      // Clean up JSDOM instances
      await new Promise((resolve) => setImmediate(resolve));
    }

    updateEnglishFile(filePath, originalContent);
  }

  console.log('✅ i18n pages generated successfully!');
}

generateI18nPages().catch((err) => {
  console.error('❌ i18n page generation failed:', err);
  process.exit(1);
});
