// Loquivox Service Worker — RESEAU-D-ABORD
//
// Le code (HTML, JS) est TOUJOURS pris sur le reseau quand il est joignable,
// et servi depuis le cache seulement si le reseau echoue. C'est ce qui
// empeche les appareils de rester figes sur une vieille version : un correctif
// deploye est recu au chargement suivant, sans attendre un changement de nom
// de cache. Le cache ne sert que de secours hors ligne.
//
// NE PAS revenir a une strategie cache-d'abord (caches.match d'abord) : cela
// a fige les telephones sur de vieux fichiers le 5 aout, puis de nouveau le
// 10 aout (cache v3). Voir le controle automatique .github/workflows.
const CACHE = 'loquivox-v5';
const ASSETS = ['/', '/index.html', '/cp-remote.js', '/cp-meet.js', '/cp-kreyol.js', '/manifest.json', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('loquivox-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const request = e.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/')) return;

  // Only documents may fall back to HTML. Missing scripts must fail normally.
  const navigation = request.mode === 'navigate';
  const network = fetch(request);
  e.waitUntil(network.then((response) => {
    if (!response.ok || response.status === 206) return;
    const copy = response.clone();
    return caches.open(CACHE).then((cache) => cache.put(request, copy));
  }).catch(() => {}));

  e.respondWith(network.catch(async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    if (navigation) return await cache.match('/index.html') || Response.error();
    return Response.error();
  }));
});
