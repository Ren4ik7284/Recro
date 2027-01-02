const CACHE_NAME = 'recro-pwa-v106';
const OFFLINE_AUDIO_CACHE = 'recro-offline-tracks-v1';

const CORE_ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/manifest.json',
];

const SECONDARY_ASSETS_TO_CACHE = [
  '/favicon.svg',
  '/favicon.ico',
  '/icons/icon-32.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(CORE_ASSETS_TO_CACHE).catch(() => {});
      // Pre-cache secondary assets best-effort with a short timeout so slow icons never stall SW activation
      await Promise.allSettled(
        SECONDARY_ASSETS_TO_CACHE.map(async (asset) => {
          try {
            const controller = new AbortController();
            const t = setTimeout(() => controller.abort(), 4000);
            const res = await fetch(asset, { signal: controller.signal });
            clearTimeout(t);
            if (res && res.ok) {
              await cache.put(asset, res);
            }
          } catch {}
        })
      );
    }).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== OFFLINE_AUDIO_CACHE)
          .map((key) => {
            console.log('[SW] Purging old cache:', key);
            return caches.delete(key);
          })
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Bypass chunk slices and range requests so they never get trapped in SW
  if (url.searchParams.has('slice') || event.request.headers.get('range')) {
    return;
  }

  // Do not intercept non-GET requests, service worker updates, or backend API/cache proxy requests
  if (
    event.request.method !== 'GET' ||
    url.pathname === '/sw.js' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/cache/')
  ) {
    return;
  }

  // 1. Handle offline cached audio requests
  if (url.pathname.startsWith('/offline-audio/')) {
    event.respondWith(
      caches.open(OFFLINE_AUDIO_CACHE).then((cache) => {
        return cache.match(event.request.url).then((cached) => {
          return cached || fetch(event.request);
        });
      })
    );
    return;
  }

  // 2. Do not cache live audio streams, media files, or installer binaries in the main PWA cache
  if (
    url.pathname.includes('/api/stream') ||
    /\.(mp3|aac|m4a|opus|wav|flac|ogg|webm|mp4|m3u8|ts|apk|ipa|AppImage|deb|rpm|exe|dmg|zip)$/i.test(url.pathname)
  ) {
    return;
  }

  // 3. For Navigation / HTML: Network-First with short timeout, fallback to cache
  if (
    event.request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html'
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cachedShell = (await cache.match('/index.html')) || (await cache.match('/'));
        const navTimeoutMs = url.hostname.includes('onrender.com')
          ? 15000
          : (cachedShell ? 5000 : 12000);
        let timerId;
        const networkPromise = fetch(event.request, { cache: 'no-cache' })
          .then(async (networkResponse) => {
            const ct = (networkResponse && networkResponse.headers.get('content-type') || '').toLowerCase();
            if (networkResponse && networkResponse.status === 200 && ct.includes('text/html')) {
              await Promise.all([
                cache.put(event.request, networkResponse.clone()),
                cache.put('/index.html', networkResponse.clone()),
              ]).catch(() => {});
            }
            return networkResponse;
          });

        try {
          // Wait up to navTimeoutMs for fresh HTML; if server wakes up slightly later, background promise still refreshes cache
          const networkResponse = await Promise.race([
            networkPromise,
            new Promise((_, reject) => {
              timerId = setTimeout(() => reject(new Error('nav_timeout')), navTimeoutMs);
            }),
          ]);
          clearTimeout(timerId);

          if (networkResponse && networkResponse.status === 200) {
            return networkResponse;
          }
        } catch (_err) {
          clearTimeout(timerId);
          // Network failed or timed out -> keep background revalidation alive and fall back to cache below
          event.waitUntil(networkPromise.catch(() => {}));
        }

        const cached = cachedShell || (await cache.match('/index.html')) || (await cache.match('/'));
        if (cached) {
          return cached;
        }

        // Final fallback if nothing in cache
        return fetch(event.request);
      })()
    );
    return;
  }

  // 4. For static assets (JS, CSS, Icons): Cache-First for instant loads, network fallback
  if (url.origin === self.location.origin) {
    const isCodeAsset =
      url.pathname.endsWith('.js') ||
      url.pathname.endsWith('.mjs') ||
      url.pathname.endsWith('.css');
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) {
          const cachedType = (cached.headers.get('content-type') || '').toLowerCase();
          if (isCodeAsset && cachedType.includes('text/html')) {
            caches.open(CACHE_NAME).then((cache) => {
              cache.delete(event.request);
              cache.delete('/index.html');
              cache.delete('/');
            });
          } else {
            return cached;
          }
        }
        return fetch(event.request).then((networkResponse) => {
          const contentType = (networkResponse && networkResponse.headers.get('content-type') || '').toLowerCase();
          const isHtmlForCode = isCodeAsset && contentType.includes('text/html');
          if (networkResponse && networkResponse.status === 200 && !isHtmlForCode) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          } else if (
            networkResponse &&
            isCodeAsset &&
            (networkResponse.status === 404 || isHtmlForCode)
          ) {
            // Missing or HTML-fallback chunk after deployment: invalidate cached shell so next load fetches fresh index.html
            caches.open(CACHE_NAME).then((cache) => {
              return Promise.all([
                cache.delete('/index.html'),
                cache.delete('/'),
              ]);
            }).catch(() => {});
          }
          return networkResponse;
        });
      })
    );
  }
});
