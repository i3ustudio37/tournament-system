(() => {
  // L1 先輪替頁殼快取。正式發版時再與 package.json 同步。
  const VERSION = '2.6.8-refresh';
  const CACHE_NAME = `viewer-shell-${VERSION}`;

  function classifyRequest({ method, mode, url, origin }) {
    const parsed = new URL(url, origin);
    if (method !== 'GET' || parsed.origin !== origin) return 'passthrough';
    if (/^\/p\/[^/]+\/intro(\/|$)/.test(parsed.pathname)) return 'passthrough';
    if (parsed.pathname === '/offline.html' || parsed.pathname === '/offline.js') return 'shell-asset';
    if (mode === 'navigate' && (parsed.pathname === '/' || parsed.pathname.startsWith('/p/'))) {
      return 'viewer-navigation';
    }
    return 'passthrough';
  }

  // 比照 offline.js，讓 node:vm 測試直接載入同一份純函式。
  globalThis.__serviceWorkerTest = { VERSION, CACHE_NAME, classifyRequest };

  self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll([new Request('/offline.html', { credentials: 'omit' }), '/offline.js']);
      await self.skipWaiting();
    })());
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith('viewer-shell-') && name !== CACHE_NAME)
        .map((name) => caches.delete(name)));
      await self.clients.claim();
    })());
  });

  self.addEventListener('fetch', (event) => {
    const kind = classifyRequest({
      method: event.request.method,
      mode: event.request.mode,
      url: event.request.url,
      origin: self.location.origin,
    });

    if (kind === 'shell-asset') {
      event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        return await cache.match(new URL(event.request.url).pathname) || fetch(event.request);
      })());
      return;
    }

    if (kind === 'viewer-navigation') {
      event.respondWith((async () => {
        let response;
        try {
          response = await fetch(event.request);
        } catch {
          return (await caches.open(CACHE_NAME)).match('/offline.html');
        }
        if (response.status < 500) return response;
        return (await (await caches.open(CACHE_NAME)).match('/offline.html')) || response;
      })());
      return;
    }

    return;
  });
})();
