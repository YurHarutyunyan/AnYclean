// The map runs as a small web page (WebView on phones, iframe on web) so it works in Expo Go.
// With EXPO_PUBLIC_YANDEX_MAPS_KEY it uses Yandex Maps; without a key it falls back to OpenStreetMap,
// which is fine for development. The page sends JSON messages:
//   { type: 'move', lat, lng }                      when the map stops moving
//   { type: 'address', lat, lng, address, area, province }
//                                                   once the place under the pin is looked up (area: city
//                                                   districts; province: the marz, or Yerevan; all empty if
//                                                   nothing is there;
//                                                   `failed: true` if the lookup itself failed, e.g. offline)
// and accepts { type: 'center', lat, lng } to move the map.
import type { Location } from '@shared/districts';
import { colors } from '@/theme';

export const YANDEX_MAPS_KEY = process.env.EXPO_PUBLIC_YANDEX_MAPS_KEY || '';

/** Republic Square. */
export const YEREVAN_CENTER: Location = { lat: 40.1777, lng: 44.5126 };

export type MapMessage =
  | { type: 'move'; lat: number; lng: number }
  | { type: 'address'; lat: number; lng: number; address: string; area: string; province: string; failed?: boolean };

const PIN = `<svg width="40" height="52" viewBox="0 0 40 52" xmlns="http://www.w3.org/2000/svg">
  <path d="M20 51C20 51 38 31.5 38 19A18 18 0 0 0 2 19C2 31.5 20 51 20 51Z" fill="${colors.primary}"/>
  <circle cx="20" cy="19" r="7" fill="${colors.tuff}"/></svg>`;

const COMMON = `
const send = (m) => {
  const s = JSON.stringify(m);
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(s);
  else window.parent.postMessage(s, '*');
};
let timer;
const settle = (lat, lng) => {
  send({ type: 'move', lat, lng });
  clearTimeout(timer);
  timer = setTimeout(() => lookup(lat, lng), 500);
};
const lookupFailed = (lat, lng) =>
  send({ type: 'address', lat, lng, address: '', area: '', province: '', failed: true });
// Drops "Armenia, Yerevan, " so the address starts with the street.
const shorten = (s) => s.replace(/^(Armenia|Армения|Հայաստան),\\s*/i, '').replace(/^(Yerevan|Ереван|Երևան),\\s*/i, '');
window.addEventListener('message', (e) => {
  try {
    const m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    if (m && m.type === 'center') window.setCenter(m.lat, m.lng);
  } catch (err) {}
});`;

function yandex(center: Location, lang: string) {
  const ymLang = lang === 'ru' ? 'ru_RU' : 'en_US';
  return `
<script src="https://api-maps.yandex.ru/2.1/?apikey=${encodeURIComponent(YANDEX_MAPS_KEY)}&lang=${ymLang}"></script>
<script>${COMMON}
let map;
const lookup = (lat, lng) => {
  Promise.all([
    ymaps.geocode([lat, lng], { results: 1 }),
    ymaps.geocode([lat, lng], { kind: 'district', results: 3 }),
    ymaps.geocode([lat, lng], { kind: 'province', results: 2 }),
  ]).then(([house, districts, provinces]) => {
    const first = house.geoObjects.get(0);
    const lines = (res) => { const out = []; res.geoObjects.each((g) => out.push(g.getAddressLine())); return out.join('; '); };
    send({
      type: 'address', lat, lng, address: first ? shorten(first.getAddressLine()) : '',
      area: lines(districts), province: lines(provinces),
    });
  }).catch(() => lookupFailed(lat, lng));
};
window.setCenter = (lat, lng) => map && map.setCenter([lat, lng], 17, { duration: 300 });
ymaps.ready(() => {
  map = new ymaps.Map('map', { center: [${center.lat}, ${center.lng}], zoom: 16, controls: ['zoomControl'] },
    { suppressMapOpenBlock: true, yandexMapDisablePoiInteractivity: true });
  map.events.add('actionend', () => { const c = map.getCenter(); settle(c[0], c[1]); });
  settle(${center.lat}, ${center.lng});
});
</script>`;
}

function openStreetMap(center: Location, lang: string) {
  return `
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>${COMMON}
const lookup = (lat, lng) => {
  fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=${lang}&lat=' + lat + '&lon=' + lng)
    .then((r) => r.json())
    .then((d) => {
      const a = d.address || {};
      const street = [a.road || a.pedestrian || a.neighbourhood, a.house_number].filter(Boolean).join(' ');
      const area = [a.city_district, a.suburb, a.quarter].filter(Boolean).join('; ');
      const province = [a.state, a.province, a.region].filter(Boolean).join('; ');
      send({ type: 'address', lat, lng, address: street || shorten(d.display_name || ''), area, province });
    })
    .catch(() => lookupFailed(lat, lng));
};
document.addEventListener('DOMContentLoaded', () => {
  const map = L.map('map', { zoomControl: true, attributionControl: true }).setView([${center.lat}, ${center.lng}], 16);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  window.setCenter = (lat, lng) => map.setView([lat, lng], 17);
  map.on('moveend', () => { const c = map.getCenter(); settle(c.lat, c.lng); });
  settle(${center.lat}, ${center.lng});
});
</script>`;
}

export function mapHtml(center: Location, lang: string): string {
  return `<!doctype html>
<html><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  html, body, #map { margin: 0; height: 100%; background: ${colors.bg}; }
  .pin { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -100%); pointer-events: none; z-index: 1000;
    filter: drop-shadow(0 4px 6px rgba(26, 28, 54, 0.3)); }
</style>
${YANDEX_MAPS_KEY ? yandex(center, lang) : openStreetMap(center, lang)}
</head><body><div id="map"></div><div class="pin">${PIN}</div></body></html>`;
}
