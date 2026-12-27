'use strict';
const $ = id => document.getElementById(id);
const FIRE = '#ff5a00', WARN = '#ffd21f';
const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const day = s => new Date(s.length > 10 ? s : s + 'T12:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).replace(' г.', '');

// Данные приходят с чужих сайтов, поэтому вставляем их только как текст, не как HTML.
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k != null && k !== false));
  return n;
}
const link = (href, text, cls = '') => el('a', { href, className: cls, target: '_blank', rel: 'noopener', textContent: text });

// ── Карта ──
const map = L.map('map', { zoomControl: false, preferCanvas: true, minZoom: 5, maxZoom: 19 }).setView([44, 77.3], 7);
map.attributionControl.setPrefix(false);
const esri = n => `https://server.arcgisonline.com/ArcGIS/rest/services/${n}/MapServer/tile/{z}/{y}/{x}`;
function tile(url, maxNativeZoom, attribution, more) {
  const l = L.tileLayer(url, { maxNativeZoom, maxZoom: 19, crossOrigin: true, attribution, ...more });
  // Связь в дороге рвётся: сорвавшуюся картинку просим ещё трижды, с паузой.
  l.on('tileerror', ({ tile: t }) => {
    const n = (t.tries || 0) + 1, src = t.src;
    if (n > 3) return;
    t.tries = n;
    setTimeout(() => { if (t.isConnected) t.src = src; }, 2000 * n);
  });
  return l;
}
const views = [
  // Снизу второй спутник от другого поставщика: если Esri не отвечает, местность всё равно видна.
  ['Спутник', L.layerGroup([tile('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg', 13, 'Sentinel-2 cloudless © EOX (Copernicus 2020)', { zIndex: 1 }),
    tile(esri('World_Imagery'), 17, '© Esri, Maxar, Earthstar Geographics', { zIndex: 2 }),
    tile(esri('Reference/World_Transportation'), 17, '', { zIndex: 3, minZoom: 10 }), tile(esri('Reference/World_Boundaries_and_Places'), 17, '', { zIndex: 4 })])],
  ['Рельеф', tile('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', 16, '© OpenStreetMap, SRTM, OpenTopoMap (CC-BY-SA)')],
  ['Схема', tile('https://tile.openstreetmap.org/{z}/{x}/{y}.png', 18, '© OpenStreetMap')],
];
let view = 0;
views[0][1].addTo(map);
$('layer').onclick = () => {
  map.removeLayer(views[view][1]);
  view = (view + 1) % views.length;
  views[view][1].addTo(map);
  $('layer').textContent = views[view][0];
};
L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);

// ── Геометрия ──
const inRing = ([x, y], r) => {
  let hit = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [a, b] = r[i], [c, d] = r[j];
    if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) hit = !hit;
  }
  return hit;
};
const contains = (z, p) => !!z.geometry && z.geometry.coordinates.some(poly => inRing(p, poly[0]) && !poly.slice(1).some(h => inRing(p, h)));
// Метры до ближайшей линии границы: на таких расстояниях хватает плоской проекции вокруг точки.
function toBorder(z, [x, y]) {
  const ky = 111320, kx = ky * Math.cos(y * Math.PI / 180);
  let best = Infinity;
  for (const poly of z.geometry.coordinates) for (const r of poly) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const ax = (r[j][0] - x) * kx, ay = (r[j][1] - y) * ky, dx = (r[i][0] - x) * kx - ax, dy = (r[i][1] - y) * ky - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
const dist = m => m < 1000 ? `${Math.round(m / 10) * 10} м` : `${(m / 1000).toFixed(m < 1e4 ? 1 : 0).replace('.', ',')} км`;

// ── Данные ──
let data = null, stamp = '', picked = null, me = null, layers = new Map();
const zones = () => data.zones.filter(z => z.geometry);
const style = z => z === picked
  ? { color: '#fff', weight: 5, fillColor: FIRE, fillOpacity: .22, dashArray: null }
  : { color: z.conflict ? WARN : FIRE, weight: 2.5, fillColor: z.conflict ? WARN : FIRE, fillOpacity: .07, dashArray: z.conflict ? '10 7' : null };

async function load() {
  let next;
  try {
    const r = await fetch('data/data.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    next = await r.json();
  } catch {
    if (!data) { $('fresh').textContent = 'Границы не загрузились. Нажмите, чтобы повторить'; $('fresh').classList.add('bad'); }
    return;
  }
  if (next.checked === stamp) return freshness();
  const first = !data, keep = picked && picked.id;
  data = next; stamp = next.checked;
  layers.forEach(l => l.remove()); layers.clear();
  for (const z of zones()) {
    const l = L.geoJSON(z.geometry, { style: () => style(z), bubblingMouseEvents: false }).addTo(map);
    l.on('click', () => pick(z, false));
    l.bindTooltip(document.createTextNode(z.name).data.replace(/[<>&]/g, ''), { permanent: true, direction: 'center', className: 'name' });
    layers.set(z.id, l);
  }
  picked = data.zones.find(z => z.id === keep) || null;
  if (picked?.geometry) layers.get(picked.id).setStyle(style(picked));
  if (first) map.invalidateSize({ animate: false }).fitBounds(L.featureGroup([...layers.values()]).getBounds(), { padding: [10, 10], animate: false });
  labels(); freshness(); whereAmI();
}

// Подписи показываем, только когда угодье на экране шире своего названия.
function labels() {
  for (const z of data ? zones() : []) {
    const l = layers.get(z.id), b = l.getBounds();
    const w = map.latLngToContainerPoint(b.getSouthEast()).x - map.latLngToContainerPoint(b.getNorthWest()).x;
    l.getTooltip().setOpacity(w > z.name.length * 9 ? 1 : 0);
  }
}
map.on('zoomend', labels);

function freshness() {
  const old = (Date.now() - new Date(data.checked)) / 864e5 > 3;
  const broken = Object.values(data.sources).some(s => !s.ok);
  $('fresh').textContent = `Проверено ${day(data.checked)}`;
  $('fresh').classList.toggle('bad', old || broken);
}

// ── Панель ──
const show = (...nodes) => { $('body').replaceChildren(...nodes.filter(Boolean)); $('sheet').hidden = false; $('sheet').scrollTop = 0; };
function pick(z, fly = true) {
  const was = picked; picked = z;
  if (was?.geometry) layers.get(was.id)?.setStyle(style(was));
  if (!z) { $('sheet').hidden = true; return; }
  const l = layers.get(z.id);
  l.setStyle(style(z)); l.bringToFront();
  card(z);
  if (fly) {
    const wide = innerWidth >= 760;
    map.fitBounds(l.getBounds(), { paddingTopLeft: [wide ? 430 : 20, $('where').hidden ? 90 : 185], paddingBottomRight: [20, wide ? 40 : innerHeight * .62], maxZoom: 14 });
  }
}
const phone = p => p.replace(/^\+7(\d{3})(\d{3})(\d\d)(\d\d)$/, '+7 $1 $2 $3 $4');

function card(z) {
  const c = layers.get(z.id).getBounds().getCenter(), at = `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`;
  const pos = me && (contains(z, me) ? `Вы внутри. До границы ${dist(toBorder(z, me))}` : `До границы от вас ${dist(toBorder(z, me))} по прямой`);
  show(
    el('h2', { textContent: z.name }),
    el('p', { className: 'dim', textContent: [z.district, `${nf.format(z.area)} га`].filter(Boolean).join(' · ') }),
    pos && el('p', { textContent: pos }),
    z.conflict && el('div', { className: 'warn' }, `Граница может быть устаревшей. В госреестре у хозяйства с этим названием ${nf.format(z.conflict.area)} га, а на карте ${nf.format(z.area)} га. `, link(z.conflict.url, 'Открыть реестр')),
    el('div', { className: 'acts' },
      ...(z.phones || []).map((p, i) => el('a', { href: 'tel:' + p, className: i ? '' : 'main', textContent: phone(p) })),
      link(`https://www.google.com/maps/dir/?api=1&destination=${at}`, 'Маршрут'),
      el('button', { type: 'button', textContent: 'Скачать границу', onclick: () => kml([z], z.name) })),
    z.company && el('p', {}, el('b', { textContent: 'Кто держит: ' }), z.company),
    z.animals?.length && el('p', {}, el('b', { textContent: 'Дичь: ' }), z.animals.join(', ').toLowerCase()),
    z.types?.length && el('p', {}, el('b', { textContent: 'Охота: ' }), z.types.join(', ').toLowerCase()),
    z.about && el('p', { className: 'dim', textContent: z.about }),
    el('p', { className: 'dim', textContent: `Центр угодья: ${at.replace(',', ', ')}` }),
    el('p', { className: 'dim', textContent: 'Перед выездом уточните границы и путёвку у хозяйства.' }));
}

function list() {
  if (!data) return;
  const q = $('q').value.trim().toLowerCase().replaceAll('ё', 'е');
  const far = z => me && z.geometry ? (contains(z, me) ? 0 : toBorder(z, me)) : null;
  const rows = data.zones.filter(z => `${z.name} ${z.district || ''} ${z.company || ''}`.toLowerCase().replaceAll('ё', 'е').includes(q))
    .map(z => [z, far(z)]).sort((a, b) => me ? (a[1] ?? 1e9) - (b[1] ?? 1e9) : a[0].name.localeCompare(b[0].name, 'ru'));
  const fresh = data.registry.filter(r => !r.onMap && r.status !== 'deleted' && r.name.toLowerCase().includes(q));
  show(
    el('h2', { textContent: q ? 'Нашлось' : 'Угодья' }),
    el('p', { className: 'dim', textContent: me ? 'Сначала ближайшие к вам' : 'По алфавиту. Нажмите «Где я», и ближайшие встанут первыми' }),
    !rows.length && !fresh.length && el('p', { textContent: 'Такого угодья нет. Попробуйте первые буквы названия.' }),
    el('ul', { className: 'rows' }, ...rows.map(([z, d]) => el('li', {}, el('button', { type: 'button', disabled: !z.geometry, onclick: () => pick(z) },
      el('b', { textContent: z.name }), el('span', { textContent: !z.geometry ? 'границы не опубликованы' : d === 0 ? 'вы здесь' : d ? dist(d) : `${nf.format(z.area)} га` }))))),
    fresh.length > 0 && el('h3', { textContent: 'Есть в госреестре, нет на карте' }),
    ...fresh.map(r => el('p', {}, link(r.url, r.name), ` · ${r.district}, ${nf.format(r.area)} га`)));
}

function news() {
  if (!data) return load();
  const s = data.sources;
  show(
    el('h2', { textContent: 'Обновления' }),
    el('p', { textContent: `Последняя проверка: ${day(data.checked)}. Источники проверяются каждый день.` }),
    s.zones.published && el('div', { className: 'warn', textContent: `Сами границы опубликованы ${day(s.zones.published)}. Более новой открытой карты у источника пока нет.` }),
    ...Object.entries(s).filter(([, v]) => !v.ok).map(([k]) => el('div', { className: 'warn', textContent: `${k === 'zones' ? 'Карта «Кансонара»' : 'Госреестр'} сейчас не отвечает. Показаны последние сохранённые данные.` })),
    el('h3', { textContent: 'Что изменилось' }),
    data.changes.length ? el('ul', { className: 'log' }, ...data.changes.map(c => el('li', {}, el('span', { className: 'dim', textContent: day(c.date) + ' ' }), c.text)))
      : el('p', { className: 'dim', textContent: 'С запуска карты изменений не было.' }),
    el('h3', { textContent: 'Для навигатора' }),
    el('div', { className: 'acts' }, el('button', { type: 'button', textContent: 'Скачать все границы (KML)', onclick: () => kml(zones(), 'Охотугодья Алматинской области') })),
    el('p', { className: 'dim', textContent: 'Файл открывается в Guru Maps, OsmAnd, Google Earth.' }),
    el('h3', { textContent: 'Откуда данные' }),
    el('p', {}, 'Границы и контакты: ', link('https://map.almaty-kansonar.kz/', 'карта «Кансонар Алматы»')),
    el('p', {}, 'Новые угодья: ', link('https://anshylyq.e-qazyna.kz/ru/registers/object/list', 'госреестр «Аңшылық»')),
    el('p', { className: 'dim', textContent: 'Карта справочная и не заменяет официальных документов. Место без контура не означает, что там можно охотиться: заповедники и нацпарки здесь не отмечены.' }));
}

function kml(items, title) {
  const x = s => String(s).replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
  const ring = r => { const c = r.map(p => p.join(',')); if (c[0] !== c.at(-1)) c.push(c[0]); return `<LinearRing><coordinates>${c.join(' ')}</coordinates></LinearRing>`; };
  const body = items.map(z => `<Placemark><name>${x(z.name)}</name><description>${x(nf.format(z.area))} га</description><Style><LineStyle><color>ff005aff</color><width>3</width></LineStyle><PolyStyle><color>22005aff</color></PolyStyle></Style><MultiGeometry>${
    z.geometry.coordinates.map(p => `<Polygon><outerBoundaryIs>${ring(p[0])}</outerBoundaryIs>${p.slice(1).map(h => `<innerBoundaryIs>${ring(h)}</innerBoundaryIs>`).join('')}</Polygon>`).join('')}</MultiGeometry></Placemark>`).join('');
  const url = URL.createObjectURL(new Blob([`<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${x(title)}</name>${body}</Document></kml>`], { type: 'application/vnd.google-earth.kml+xml' }));
  el('a', { href: url, download: title + '.kml' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ── Где я ──
let watch = null, dot = null, ring = null, acc = 0;
function whereAmI() {
  const w = $('where');
  if (!me || !data) return;
  const z = zones().find(z => contains(z, me));
  const near = z || zones().reduce((a, b) => toBorder(a, me) < toBorder(b, me) ? a : b);
  const m = toBorder(near, me);
  w.hidden = false; w.classList.toggle('out', !z);
  w.replaceChildren(z ? `Вы в угодье: ${z.name}` : 'Вы вне известных угодий',
    el('small', { textContent: (z ? `До границы ${dist(m)}` : `Ближайшее: ${near.name}, ${dist(m)}`) + ` · точность GPS ${Math.round(acc)} м` + (m < acc ? '. Граница рядом, GPS может ошибаться' : '') }));
  w.onclick = () => pick(near);
}
function stopGps(msg) {
  navigator.geolocation?.clearWatch(watch); watch = null; me = null;
  dot?.remove(); ring?.remove(); dot = ring = null;
  $('gps').setAttribute('aria-pressed', 'false');
  $('where').hidden = !msg; $('where').className = 'where out'; $('where').textContent = msg || ''; $('where').onclick = () => { $('where').hidden = true; };
}
$('gps').onclick = () => {
  if (watch !== null) return stopGps();
  if (!navigator.geolocation) return stopGps('На этом устройстве нет GPS');
  $('gps').setAttribute('aria-pressed', 'true');
  watch = navigator.geolocation.watchPosition(({ coords: c }) => {
    const first = !me; me = [c.longitude, c.latitude]; acc = c.accuracy;
    const at = [c.latitude, c.longitude];
    if (!dot) {
      ring = L.circle(at, { radius: acc, color: '#fff', weight: 1, fillOpacity: .1, interactive: false }).addTo(map);
      dot = L.marker(at, { icon: L.divIcon({ className: 'me', iconSize: [22, 22] }), interactive: false }).addTo(map);
    }
    dot.setLatLng(at); ring.setLatLng(at).setRadius(acc);
    if (first) map.setView(at, 13);
    whereAmI();
  }, e => { if (e.code === 1 || !me) stopGps(e.code === 1 ? 'Разрешите доступ к геопозиции в настройках браузера' : 'Не удалось поймать GPS. Выйдите на открытое место и нажмите ещё раз'); },
  { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
};

$('close').onclick = () => pick(null);
$('openList').onclick = list;
$('q').oninput = list;
$('fresh').onclick = news;
map.on('click', () => pick(null));
load();
// Свежие данные при каждом возврате на страницу и раз в час, если она открыта.
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
setInterval(load, 36e5);
// Снимки первого захода загрузились раньше офлайн-режима: как только он включился, сохраняем и их.
navigator.serviceWorker?.addEventListener('controllerchange', () => {
  for (const t of document.querySelectorAll('.leaflet-tile')) fetch(t.src, { mode: 'cors' }).catch(() => {});
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
