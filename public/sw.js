// Offline support.
//
// The rules that matter here:
//   1. Never serve stale app code. index.html and app.js are network-first, so a deploy always
//      wins when there is a connection. The cache is only a fallback for a dead network.
//   2. Scores are network-first too, with the last successful response kept so the app can open
//      on one bar at the course and show what it last knew, stamped with when that was.
//   3. Nothing that changes data is ever cached or replayed.
//
// Bump CACHE_VERSION on any deploy that changes the shell.

// Matches APP_VERSION in app.js. Changing it on a deploy is what makes the app offer the
// update, so it moves every time the shell does.
const CACHE_VERSION = '2026.12.07.10';
const SHELL = `shell-${CACHE_VERSION}`;
const DATA = `data-${CACHE_VERSION}`;
const SHELL_FILES = ['/', '/index.html', '/app.js', '/crop.mjs', '/styles.css', '/manifest.webmanifest', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png'];

// Read-only API paths worth keeping a copy of. Anything else (picks, admin, PIN checks) is not.
const CACHEABLE_API = /\/api\/(meta|drafts|history|draft\/[^/]+(\/(scores|cut|field|scorecard))?)(\?|$)/;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    await Promise.allSettled(SHELL_FILES.map((f) => c.add(new Request(f, { cache: 'reload' }))));
    // No skipWaiting: a new version waits until the page offers it and the person says yes,
    // so nobody has the app swapped out from under them mid-pick.
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isApi = (url) => url.pathname.startsWith('/api/');

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;                       // never touch writes
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;            // fonts and anything else: straight through

  if (isApi(url)) {
    if (!CACHEABLE_API.test(url.pathname + url.search)) return;
    e.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if (fresh.ok) {
          const c = await caches.open(DATA);
          const copy = new Response(await fresh.clone().blob(), fresh);
          copy.headers.append('x-cached-at', new Date().toISOString());
          c.put(request, copy);
        }
        return fresh;
      } catch (err) {
        const hit = await caches.match(request);
        if (hit) {
          const body = await hit.json().catch(() => null);
          if (body && typeof body === 'object') {
            body.offline = true;
            body.cachedAt = hit.headers.get('x-cached-at') || null;
            return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
          }
          return hit;
        }
        throw err;
      }
    })());
    return;
  }

  // App shell: network first so a deploy always wins, cache as the fallback.
  e.respondWith((async () => {
    try {
      const fresh = await fetch(request);
      if (fresh.ok) {
        const c = await caches.open(SHELL);
        c.put(request, fresh.clone());
      }
      return fresh;
    } catch (err) {
      const hit = await caches.match(request) || await caches.match('/index.html');
      if (hit) return hit;
      throw err;
    }
  })());
});

// ---------- notifications ----------
// Payloads come from lib/push.mjs. iOS only delivers these when the app has been added to the
// Home Screen, which the account page explains.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Fantasy Golf Draft', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Fantasy Golf Draft', {
    body: d.body || '',
    icon: '/icon-192.png',
    badge: '/favicon-32.png',
    tag: d.tag || 'golf',
    renotify: true,
    data: { url: d.url || '/' },
  }));
});

// Tapping one lands on the page that notification is about: an open window is reused and moved
// there, otherwise a new one opens.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of windows) {
      if (!c.url.startsWith(self.location.origin)) continue;
      await c.focus();
      if ('navigate' in c) await c.navigate(url).catch(() => {});
      return;
    }
    await self.clients.openWindow(url);
  })());
});

// The page asks for the new version to take over once the person taps Reload.
self.addEventListener('message', (e) => { if (e.data?.type === 'SKIP_WAITING') self.skipWaiting(); });
