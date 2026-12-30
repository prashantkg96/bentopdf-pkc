/**
 * PKC PDF Tools Service Worker
 * Caches WASM files and static assets for offline support and faster loading
 * Supports both local and CDN delivery with deduplication
 * Version: 1.1.0
 */

// NOTE: keep the literal 'bentopdf-' prefix. The activate handler purges old
// caches via startsWith('bentopdf-'), so the name must stay prefix-compatible
// with the historical bentopdf-v* / bentopdf-pkc-v* caches to evict them on
// upgrade. This is a storage key, not branding — renaming it strands every
// existing user's cache instead of clearing it.
//
// v16: the 2026-09 upstream sync. Bumped deliberately rather than incidentally —
// findCachedFile() used to match on pathname.endsWith(), so a cache populated by
// v15 may hold an entry that matcher would have mis-served. Tightening the
// matcher stops new bad matches but cannot un-cache old ones; only a version
// bump evicts them.
//
// v17: the 2026-12 upstream sync. Responses that arrived through a redirect are
// no longer cached, and findCachedFile() lost its file-name fallback entirely, so
// it only returns an exact-URL hit. A v16 cache may hold redirected responses;
// the bump evicts them.
const CACHE_VERSION = 'bentopdf-pkc-v17';
const CACHE_NAME = `${CACHE_VERSION}-static`;

const trustedCdnOrigins = new Set(['https://cdn.jsdelivr.net']);

const getBasePath = () => {
  const scope = self.registration?.scope || self.location.href;
  const url = new URL(scope);
  return url.pathname.replace(/\/$/, '') || '';
};

const buildCriticalAssets = () => [];

self.addEventListener('install', (event) => {
  const CRITICAL_ASSETS = buildCriticalAssets();
  // console.log('🚀 [ServiceWorker] Installing version:', CACHE_VERSION);
  // console.log('📍 [ServiceWorker] Base path detected:', basePath || '/');
  // console.log('📦 [ServiceWorker] Will cache', CRITICAL_ASSETS.length, 'critical assets');

  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => {
        // console.log('[ServiceWorker] Caching critical assets...');
        return cacheInBatches(cache, CRITICAL_ASSETS, 5);
      })
      .then(() => {
        // console.log('✅ [ServiceWorker] All critical assets cached successfully!');
        // Deliberately NO skipWaiting() here. An updated worker installs and
        // then WAITS, taking over once every tab in scope has closed. Calling
        // it made each deploy evict the running version mid-session, and since
        // activate() calls clients.claim(), that fired controllerchange and
        // reloaded the page out from under whoever was using a tool — with
        // files staged in memory that no reload can bring back. The explicit
        // SKIP_WAITING message below still exists for a caller that has asked
        // the user first.
        return undefined;
      })
      .catch((error) => {
        console.error('[ServiceWorker] Cache installation failed:', error);
      })
  );
});

self.addEventListener('activate', (event) => {
  // console.log('🔄 [ServiceWorker] Activating version:', CACHE_VERSION);

  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => {
            if (cacheName.startsWith('bentopdf-') && cacheName !== CACHE_NAME) {
              // console.log('[ServiceWorker] Deleting old cache:', cacheName);
              return caches.delete(cacheName);
            }
          })
        );
      })
      .then(() => {
        // console.log('✅ [ServiceWorker] Activated successfully!');
        // console.log('🎯 [ServiceWorker] Taking control of all pages...');
        return self.clients.claim();
      })
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  const isCDN = trustedCdnOrigins.has(url.origin);
  const isLocal = url.origin === location.origin;

  if (!isLocal && !isCDN) {
    return;
  }
  if (
    isLocal &&
    (url.searchParams.has('t') ||
      url.searchParams.has('import') ||
      url.searchParams.has('direct'))
  ) {
    // console.log('🔧 [Dev Mode] Skipping Vite HMR request:', url.pathname);
    return;
  }

  if (
    isLocal &&
    (url.pathname.includes('/@vite') ||
      url.pathname.includes('/@id') ||
      url.pathname.includes('/@fs'))
  ) {
    return;
  }

  // Site chrome owned by the main site (/assets/shared/top-pills.{css,js}).
  // This app is reverse-proxied onto prashantkumarchandra.in, so those files are
  // same-origin here and shouldCache() — which matches ANY path containing
  // /assets/ — used to serve them cache-first. That pinned a stale copy of the
  // nav until this app was next deployed, so a menu item added on the main site
  // simply would not appear here. Network-first keeps it current while still
  // falling back to cache, so the pill and footer survive offline mode.
  //
  // This must sit ABOVE the shouldCache() branch. Making shouldCache() return
  // false instead would NOT reach networkFirstStrategy: the only branch left
  // below matches navigations and .html, so a .js request would fall out of the
  // chain entirely to a plain fetch — fresh, but broken offline.
  if (isLocal && url.pathname.startsWith('/assets/shared/')) {
    event.respondWith(networkFirstStrategy(event.request));
  } else if (isLocal && url.pathname.includes('/locales/')) {
    event.respondWith(networkFirstStrategy(event.request));
  } else if (shouldCache(url.pathname, isCDN)) {
    event.respondWith(cacheFirstStrategyWithDedup(event.request, isCDN));
  } else if (
    isLocal &&
    (event.request.mode === 'navigate' ||
      url.pathname.endsWith('.html') ||
      url.pathname === '/' ||
      /^\/(en|fr|es|de|zh|zh-TW|vi|tr|id|it|pt|ru|nl|be)(\/|$)/.test(
        url.pathname
      ))
  ) {
    // Navigations (incl. the base index /toolkits/pdf-tools/, which matches none
    // of the patterns above) go network-first with cache fallback, so going
    // back to the tools index works offline.
    event.respondWith(networkFirstStrategy(event.request));
  }
});

/**
 * Cache-first strategy with deduplication
 * Ensures we only cache CDN OR local version, never both
 */
async function cacheFirstStrategyWithDedup(request, isCDN) {
  const url = new URL(request.url);
  const fileName = url.pathname.split('/').pop();

  try {
    const cachedResponse = await findCachedFile(request.url);
    if (cachedResponse) {
      // console.log('⚡ [Cache HIT] Instant load:', fileName);
      return cachedResponse;
    }

    // console.log(`📥 [Cache MISS] Downloading from ${isCDN ? 'CDN' : 'local'}:`, fileName);

    const networkResponse = await fetch(request);

    if (
      networkResponse &&
      networkResponse.status === 200 &&
      !networkResponse.redirected
    ) {
      const clone = networkResponse.clone();
      const buffer = await clone.arrayBuffer();
      if (buffer.byteLength > 0) {
        const cache = await caches.open(CACHE_NAME);
        await removeDuplicateCache(cache, fileName, isCDN);
        await cache.put(
          request,
          new Response(buffer, {
            status: networkResponse.status,
            statusText: networkResponse.statusText,
            headers: networkResponse.headers,
          })
        );
      }
    }

    return networkResponse;
  } catch (error) {
    if (isCDN) {
      console.warn(`⚠️ [CDN Failed] Trying local fallback for: ${fileName}`);
      const basePath = getBasePath();
      const localPath = getLocalPathForCDNUrl(url.pathname);

      if (localPath) {
        const localUrl = `${basePath}${localPath}${fileName}`;
        try {
          const cachedLocal = await findCachedFile(
            new URL(localUrl, location.origin).href
          );
          if (cachedLocal) {
            return cachedLocal;
          }
          const fallbackResponse = await fetch(localUrl);
          if (
            fallbackResponse &&
            fallbackResponse.status === 200 &&
            !fallbackResponse.redirected
          ) {
            const fbClone = fallbackResponse.clone();
            const fbBuffer = await fbClone.arrayBuffer();
            if (fbBuffer.byteLength > 0) {
              const cache = await caches.open(CACHE_NAME);
              await cache.put(
                localUrl,
                new Response(fbBuffer, {
                  status: fallbackResponse.status,
                  statusText: fallbackResponse.statusText,
                  headers: fallbackResponse.headers,
                })
              );
            }
            return fallbackResponse;
          }
        } catch (fallbackError) {
          console.error(
            '[ServiceWorker] Both CDN and local failed for:',
            fileName
          );
        }
      }
    }
    throw error;
  }
}

async function findCachedFile(requestUrl) {
  const cache = await caches.open(CACHE_NAME);

  const exactMatch = await cache.match(requestUrl);
  if (exactMatch) {
    const clone = exactMatch.clone();
    const buffer = await clone.arrayBuffer();
    if (buffer.byteLength > 0) {
      return exactMatch;
    }
    await cache.delete(requestUrl);
  }
  return null;
}

// PKC: only for LibreOffice, the one payload that can come from here or from a
// CDN (getLocalPathForCDNUrl). Matching on the bare file name for everything
// threw away PDF Editor's fallback NotoSans-Regular.ttf, kept from the wasm
// proxy, as soon as OCR stored its own font of that name from /fonts/noto/, and
// pages without embedded fonts then came out blank offline.
const LIBREOFFICE_PATH =
  /\/(libreoffice(-wasm)?|@matbee\/libreoffice-converter)/;

async function removeDuplicateCache(cache, fileName, isCDN) {
  const requests = await cache.keys();

  for (const req of requests) {
    const reqUrl = new URL(req.url);
    if (!LIBREOFFICE_PATH.test(reqUrl.pathname)) continue;
    if (reqUrl.pathname.split('/').pop() === fileName) {
      const reqIsCDN = trustedCdnOrigins.has(reqUrl.origin);
      if (reqIsCDN !== isCDN) {
        await cache.delete(req);
      }
    }
  }
}

/**
 * Network-first strategy: Try network first, fallback to cache
 * Perfect for HTML files that might update
 */
async function networkFirstStrategy(request) {
  try {
    const networkResponse = await fetch(request);

    if (
      networkResponse &&
      networkResponse.status === 200 &&
      !networkResponse.redirected
    ) {
      const clone = networkResponse.clone();
      const buffer = await clone.arrayBuffer();
      if (buffer.byteLength > 0) {
        const cache = await caches.open(CACHE_NAME);
        cache.put(
          request,
          new Response(buffer, {
            status: networkResponse.status,
            statusText: networkResponse.statusText,
            headers: networkResponse.headers,
          })
        );
      }
    }

    return networkResponse;
  } catch (error) {
    const cachedResponse = await caches.match(request);
    if (cachedResponse) {
      // console.log('[Offline Mode] Serving from cache:', request.url.split('/').pop());
      return cachedResponse;
    }
    throw error;
  }
}

/**
 * Map CDN URL path to local path
 * Returns the local directory path for a given CDN package
 */
function getLocalPathForCDNUrl(pathname) {
  if (pathname.includes('/@matbee/libreoffice-converter')) {
    return '/libreoffice-wasm/';
  }
  return null;
}

/**
 * Determine if a URL should be cached
 * Handles both local and CDN URLs
 */
const CACHEABLE_EXTENSIONS =
  /\.(js|mjs|css|wasm|whl|zip|json|png|jpg|jpeg|gif|svg|woff|woff2|ttf|gz|br)$/;

function shouldCache(pathname, isCDN = false) {
  if (isCDN) {
    return (
      pathname.includes('/@bentopdf/pymupdf-wasm') ||
      pathname.includes('/@bentopdf/gs-wasm') ||
      pathname.includes('/@matbee/libreoffice-converter') ||
      // The LibreOffice payload served by our own WASM proxy Worker
      // (/libreoffice/soffice.*), not just the jsDelivr package path.
      pathname.includes('/libreoffice/') ||
      CACHEABLE_EXTENSIONS.test(pathname)
    );
  }

  return (
    pathname.includes('/libreoffice-wasm/') ||
    pathname.includes('/embedpdf/') ||
    pathname.includes('/assets/') ||
    CACHEABLE_EXTENSIONS.test(pathname)
  );
}

/**
 * Cache assets in batches to avoid overwhelming the browser
 */
async function cacheInBatches(cache, urls, batchSize = 5) {
  for (let i = 0; i < urls.length; i += batchSize) {
    const batch = urls.slice(i, i + batchSize);

    await Promise.all(
      batch.map(async (url) => {
        try {
          const response = await fetch(url);
          if (response.ok && response.status === 200) {
            const clone = response.clone();
            const buffer = await clone.arrayBuffer();
            if (buffer.byteLength > 0) {
              await cache.put(url, response);
            }
          }
        } catch (error) {
          console.warn('[ServiceWorker] Failed to cache:', url, error.message);
        }
      })
    );
  }
}

/**
 * Precache an explicit list of URLs (used by the "Enable offline mode" toggle).
 * Caches in batches, skips already-cached URLs, and reports progress back to
 * the requesting page so it can show a progress bar.
 */
async function precacheUrls(urls, client, cacheMode = 'no-cache') {
  const cache = await caches.open(CACHE_NAME);
  const total = urls.length;
  let done = 0;
  let failed = 0;
  const BATCH = 6;
  for (let i = 0; i < total; i += BATCH) {
    const batch = urls.slice(i, i + BATCH);
    await Promise.all(
      batch.map(async (url) => {
        try {
          const absUrl = new URL(url, self.location.href).href;
          const hit = await cache.match(absUrl);
          if (!hit) {
            const res = await fetch(url, { cache: cacheMode });
            if (res && res.ok && res.status === 200) {
              const body = await res.arrayBuffer();
              // Reconstruct a fresh (non-redirected) response — a redirected
              // response can't be served to a navigation request, which would
              // break offline navigation to tool pages.
              const make = () =>
                new Response(body, {
                  status: 200,
                  statusText: 'OK',
                  headers: res.headers,
                });
              await cache.put(absUrl, make());
              // The server redirects .html -> clean URLs; cache the final URL
              // too so offline works whichever URL the browser lands on.
              if (res.url && res.url !== absUrl) {
                await cache.put(res.url, make());
              }
            } else {
              failed++;
            }
          }
        } catch (e) {
          failed++;
        } finally {
          done++;
        }
      })
    );
    if (client && client.postMessage) {
      client.postMessage({ type: 'PRECACHE_PROGRESS', done, total, failed });
    }
  }
  if (client && client.postMessage) {
    client.postMessage({ type: 'PRECACHE_DONE', total, failed });
  }
}

/** This app's pages and files, and the site's shared menu. Never an API. */
function isOwnFile(url) {
  try {
    const { origin, pathname, searchParams } = new URL(url);
    return (
      origin === self.location.origin &&
      !searchParams.has('t') &&
      (pathname.startsWith(`${getBasePath()}/`) ||
        pathname.startsWith('/assets/'))
    );
  } catch (e) {
    return false;
  }
}

self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.origin && event.origin !== self.location.origin) {
    return;
  }

  const source = event.source;
  if (source && typeof source === 'object' && 'url' in source) {
    try {
      const sourceOrigin = new URL(source.url).origin;
      if (sourceOrigin !== self.location.origin) {
        return;
      }
    } catch (e) {
      return;
    }
  }

  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (event.data.type === 'CLEAR_CACHE') {
    event.waitUntil(
      caches.delete(CACHE_NAME).then(() => {
        console.log('[ServiceWorker] Cache cleared');
      })
    );
    return;
  }

  if (event.data.type === 'PRECACHE_URLS' && Array.isArray(event.data.urls)) {
    const urls = event.data.urls.filter((u) => typeof u === 'string');
    event.waitUntil(precacheUrls(urls, event.source));
    return;
  }

  // PKC: the page a visitor opened first, which was loaded before this worker
  // could see it. force-cache reads the copy the browser has just fetched, so
  // this asks the server for nothing. No client: offline-mode.ts would take a
  // PRECACHE_DONE for its own.
  if (event.data.type === 'KEEP_PAGE' && Array.isArray(event.data.urls)) {
    const urls = event.data.urls.filter(isOwnFile);
    event.waitUntil(precacheUrls(urls, null, 'force-cache'));
    return;
  }

  if (
    event.data.type === 'SET_TRUSTED_CDN_HOSTS' &&
    Array.isArray(event.data.hosts)
  ) {
    for (const origin of event.data.hosts) {
      if (typeof origin !== 'string') continue;
      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          continue;
        }
        trustedCdnOrigins.add(parsed.origin);
      } catch (e) {
        console.warn(
          '[ServiceWorker] Ignoring malformed trusted-host origin:',
          origin,
          e
        );
      }
    }
  }
});

// console.log('🎉 [ServiceWorker] Script loaded successfully! Ready to cache assets.');
// console.log('📊 [ServiceWorker] Cache version:', CACHE_VERSION);
