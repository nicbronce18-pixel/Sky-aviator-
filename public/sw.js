/* SkyAviator Progressive Web App Service Worker
 * Caches static app shell & icons for offline load resilience.
 * Live API (/api/*), WebSocket (/ws), and third-party auth/payment endpoints always bypass cache.
 */
const CACHE_VERSION = 'skyaviator-pwa-v2';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;

const PRECACHE_URLS = [
  '/',
  '/icon.svg?v=2',
  '/favicon-32x32.png?v=2',
  '/pwa-96x96.png?v=2',
  '/pwa-144x144.png?v=2',
  '/pwa-192x192.png?v=2',
  '/pwa-256x256.png?v=2',
  '/pwa-384x384.png?v=2',
  '/pwa-512x512.png?v=2',
  '/pwa-maskable-192x192.png?v=2',
  '/pwa-maskable-512x512.png?v=2',
  '/apple-touch-icon.png?v=2',
];

const BYPASS_PATH_PREFIXES = ['/api/', '/ws', '/.well-known/'];

function shouldBypassRequest(request, url) {
  if (request.method !== 'GET') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;

  // Never cache live game API, WebSocket upgrades, or payment/auth requests
  if (url.origin === self.location.origin) {
    if (BYPASS_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
      return true;
    }
    if (url.pathname.includes('sockjs-node') || url.pathname.includes('__vite')) {
      return true;
    }
  } else {
    // Allow Google Fonts caching; bypass Razorpay, Firebase, Identity Toolkit, etc.
    const isGoogleFonts =
      url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
    if (!isGoogleFonts) return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((assetUrl) =>
            cache.add(new Request(assetUrl, { cache: 'reload' })).catch(() => undefined)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !key.startsWith(CACHE_VERSION))
            .map((staleKey) => caches.delete(staleKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (shouldBypassRequest(request, url)) return;

  // Navigation requests: Network-first with cached shell fallback for offline mode
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches
            .match('/')
            .then((cached) => cached || new Response('Offline — reconnect to resume live play.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            }))
        )
    );
    return;
  }

  // Fonts & static images/icons: Cache-first with background revalidation
  const isStaticAsset =
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com' ||
    /\.(?:png|jpg|jpeg|svg|webp|ico|woff2?|css|js)$/i.test(url.pathname);

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && (response.status === 200 || response.type === 'opaque')) {
              const copy = response.clone();
              caches
                .open(RUNTIME_CACHE)
                .then((cache) => cache.put(request, copy))
                .catch(() => {});
            }
            return response;
          })
          .catch(() => cached);

        return cached || networkFetch;
      })
    );
  }
});
