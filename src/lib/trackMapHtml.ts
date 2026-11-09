// The client's "on the way" map: the address (pin) and the cleaner (dot), framed together. A small web page like the
// order map (lib/mapHtml.ts): Yandex Maps with a key, OpenStreetMap without. It accepts
// { type: 'cleaner', lat, lng } to move the cleaner's dot and reframe. Display only: no lookups, no messages back.
import type { Location } from '@shared/districts';
import { YANDEX_MAPS_KEY } from '@/lib/mapHtml';
import { lightColors as colors } from '@/theme';

// One line each: they go inside JavaScript string literals in the page.
const PIN =
  `<svg width="32" height="42" viewBox="0 0 40 52" xmlns="http://www.w3.org/2000/svg">` +
  `<path d="M20 51C20 51 38 31.5 38 19A18 18 0 0 0 2 19C2 31.5 20 51 20 51Z" fill="${colors.primary}"/>` +
  `<circle cx="20" cy="19" r="7" fill="${colors.heroSoft}"/></svg>`;
const DOT =
  `<div style="width:18px;height:18px;border-radius:50%;background:${colors.fresh};border:3px solid #fff;` +
  `box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>`;

const COMMON = (home: Location | null, cleaner: Location | null) => `
const home = ${home ? JSON.stringify(home) : 'null'};
let cleaner = ${JSON.stringify(cleaner)};  // null: only the address is shown
window.addEventListener('message', (e) => {
  try {
    const m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    if (m && m.type === 'cleaner') { cleaner = { lat: m.lat, lng: m.lng }; window.moveCleaner(); }
  } catch (err) {}
});
const el = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; };`;

function yandex(home: Location | null, cleaner: Location | null, lang: string) {
  const ymLang = lang === 'ru' ? 'ru_RU' : 'en_US';
  return `
<script src="https://api-maps.yandex.ru/v3/?apikey=${encodeURIComponent(YANDEX_MAPS_KEY)}&lang=${ymLang}"></script>
<script>${COMMON(home, cleaner)}
ymaps3.ready.then(() => {
  const { YMap, YMapDefaultSchemeLayer, YMapDefaultFeaturesLayer, YMapMarker } = ymaps3;
  // Coordinates are [lng, lat] in this API.
  const frame = () => {
    if (!home || !cleaner) { const c = home || cleaner || { lat: 40.18, lng: 44.51 }; return { center: [c.lng, c.lat], zoom: 15 }; }
    const pad = 0.004;
    return { bounds: [[Math.min(home.lng, cleaner.lng) - pad, Math.max(home.lat, cleaner.lat) + pad],
      [Math.max(home.lng, cleaner.lng) + pad, Math.min(home.lat, cleaner.lat) - pad]] };
  };
  const map = new YMap(document.getElementById('map'), { location: frame(), behaviors: ['drag', 'pinchZoom'] });
  map.addChild(new YMapDefaultSchemeLayer({}));
  map.addChild(new YMapDefaultFeaturesLayer({}));
  if (home) map.addChild(new YMapMarker({ coordinates: [home.lng, home.lat] }, el('<div style="transform:translate(-50%,-100%)">${PIN}</div>')));
  const dot = cleaner ? new YMapMarker({ coordinates: [cleaner.lng, cleaner.lat] }, el('<div style="transform:translate(-50%,-50%)">${DOT}</div>')) : null;
  if (dot) map.addChild(dot);
  window.moveCleaner = () => {
    if (dot && cleaner) dot.update({ coordinates: [cleaner.lng, cleaner.lat] });
    map.update({ location: { ...frame(), duration: 400 } });
  };
});
</script>`;
}

function openStreetMap(home: Location | null, cleaner: Location | null) {
  return `
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>${COMMON(home, cleaner)}
document.addEventListener('DOMContentLoaded', () => {
  const map = L.map('map', { zoomControl: false, attributionControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const icon = (html, size, anchor) => L.divIcon({ html, className: '', iconSize: size, iconAnchor: anchor });
  if (home) L.marker([home.lat, home.lng], { icon: icon(\`${PIN}\`, [32, 42], [16, 42]) }).addTo(map);
  const dot = cleaner ? L.marker([cleaner.lat, cleaner.lng], { icon: icon(\`${DOT}\`, [24, 24], [12, 12]) }).addTo(map) : null;
  const frame = () => home && cleaner
    ? map.fitBounds([[home.lat, home.lng], [cleaner.lat, cleaner.lng]], { padding: [40, 40], maxZoom: 16 })
    : (c => map.setView([c.lat, c.lng], 15))(home || cleaner || { lat: 40.18, lng: 44.51 });
  frame();
  window.moveCleaner = () => { if (dot && cleaner) dot.setLatLng([cleaner.lat, cleaner.lng]); frame(); };
});
</script>`;
}

export function trackMapHtml(home: Location | null, cleaner: Location | null, lang: string): string {
  return `<!doctype html>
<html><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>html, body, #map { margin: 0; height: 100%; background: ${colors.bg}; }</style>
${YANDEX_MAPS_KEY ? yandex(home, cleaner, lang) : openStreetMap(home, cleaner)}
</head><body><div id="map"></div></body></html>`;
}
