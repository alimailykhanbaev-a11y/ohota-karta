// Без связи: страница и границы работают всегда, снимки только там, где карту уже смотрели.
const APP = 'app-v1', TILES = 'tiles-v1', MAX_TILES = 2500;
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'vendor/leaflet.js', 'vendor/leaflet.css', 'data/data.json', 'manifest.json', 'icon.svg'];
self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![APP, TILES].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())));

async function fresh(req) {
  const c = await caches.open(APP);
  try {
    const r = await fetch(req);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch (e) {
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  }
}
async function tile(req) {
  const c = await caches.open(TILES), hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok && r.type === 'cors') {
    c.put(req, r.clone());
    if (Math.random() < .02) c.keys().then(k => k.slice(0, Math.max(0, k.length - MAX_TILES)).forEach(x => c.delete(x)));
  }
  return r;
}
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (/arcgisonline|eox\.at|opentopomap|openstreetmap/.test(u.hostname)) e.respondWith(tile(e.request));
  else if (u.origin === location.origin || /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) e.respondWith(fresh(e.request));
});
