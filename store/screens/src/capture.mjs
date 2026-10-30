// Captures raw app screenshots from the Expo web dev server for the store screenshots.
// The API is mocked in the browser (CDP Fetch domain), so no server or database is needed.
//   npx expo start --web --port 8092      (in the project root)
//   node store/screens/src/capture.mjs    (writes store/screens/src/raw/<lang>-<screen>.png)
// Needs Node 22+ (global WebSocket) and Google Chrome.
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = process.env.APP_URL ?? 'http://localhost:8092';
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const PORT = 9347;
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'raw');
// The phone screen inside the frame: iPhone 16 Pro points, rendered at 3x.
const VIEW = { width: 402, height: 874, deviceScaleFactor: 3 };
const LANGS = (process.env.LANGS ?? 'hy,en').split(',');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Mock data -------------------------------------------------------------------------------

const DAY = 24 * 3600 * 1000;
// A weekday morning a couple of days ahead, 11:00 Yerevan (07:00 UTC).
function nextWeekday(offset) {
  let d = new Date(Date.now() + offset * DAY);
  while ([0, 6].includes(d.getUTCDay())) d = new Date(d.getTime() + DAY);
  d.setUTCHours(7, 0, 0, 0);
  return d.toISOString();
}

const ADDR = {
  hy: { street: 'Աբովյան փողոց 12', full: 'Աբովյան փողոց 12, բն. 8', past: 'Կոմիտասի պողոտա 41, բն. 23', district: 'Կենտրոն', cleaner: 'Անահիտ', name: 'Լիլիթ', notes: 'Մուտքի կոդը՝ 412, 3-րդ հարկ' },
  en: { street: 'Abovyan Street 12', full: 'Abovyan Street 12, apt 8', past: 'Komitas Avenue 41, apt 23', district: 'Kentron', cleaner: 'Anahit', name: 'Lilit', notes: 'Door code 412, 3rd floor' },
  ru: { street: 'улица Абовяна 12', full: 'улица Абовяна 12, кв. 8', past: 'проспект Комитаса 41, кв. 23', district: 'Кентрон', cleaner: 'Анаит', name: 'Лилит', notes: 'Код двери 412, 3 этаж' },
};

function mocks(lang) {
  const a = ADDR[lang];
  const scheduled = nextWeekday(1);
  // Ordered the day before; the cleaner left 28 minutes before the time.
  const at = (minutes) => new Date(new Date(scheduled).getTime() + minutes * 60 * 1000).toISOString();
  const created = at(-21 * 60 - 3);
  const order = {
    id: 128,
    status: 'on_the_way',
    address: a.full,
    scheduledAt: scheduled,
    district: 'kentron',
    hours: 5,
    total: 37_700,
    createdAt: created,
    apartmentSize: '2',
    deep: true,
    windows: true,
    notes: a.notes,
    location: { lat: 40.1811, lng: 44.5136 },
    basePrice: 20_700,
    deepPrice: 12_300,
    windowsPrice: 4_700,
    weekendSurcharge: 0,
    paymentMethod: 'cash',
    paymentStatus: 'not_required',
    cleaner: { id: 3, name: a.cleaner, phone: '+37491000000', rating: 4.9 },
    events: [
      { status: 'searching', at: created },
      { status: 'assigned', at: at(-20 * 60 - 44) },
      { status: 'on_the_way', at: at(-28) },
    ],
    photos: [],
    rating: null,
    ratingComment: null,
  };
  const past = {
    id: 97,
    status: 'done',
    address: a.past,
    scheduledAt: new Date(Date.now() - 16 * DAY).toISOString().slice(0, 11) + '08:00:00.000Z',
    district: 'arabkir',
    hours: 3,
    total: 20_700,
    createdAt: new Date(Date.now() - 17 * DAY).toISOString(),
  };
  const slotTimes = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];
  return {
    'GET /auth/me': { user: { id: 1, name: a.name, phone: '+37499123456' } },
    'GET /config': { cardPayments: true },
    'GET /orders': process.env.EMPTY ? [] : [order, past],
    'GET /orders/128': order,
    'GET /slots': (url) => ({
      date: url.searchParams.get('date'),
      hours: 3,
      slots: slotTimes.map((time) => ({ time, available: !['10:00', '15:00'].includes(time) })),
    }),
  };
}

function nominatim(lang) {
  const a = ADDR[lang];
  const [road, num] = [a.street.replace(/ \d+$/, ''), '12'];
  return {
    display_name: `${a.street}, ${a.district}`,
    address: { road, house_number: num, city_district: a.district },
  };
}

// ---- CDP -------------------------------------------------------------------------------------

class Page {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) this.handlers.get(msg.method)?.(msg.params);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(method, fn) {
    this.handlers.set(method, fn);
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed');
    return r.result.value;
  }
}

const CORS = [
  { name: 'Access-Control-Allow-Origin', value: '*' },
  { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, Accept' },
  { name: 'Access-Control-Allow-Methods', value: 'GET, POST, DELETE, OPTIONS' },
];

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
      const { webSocketDebuggerUrl } = await res.json();
      const ws = new WebSocket(webSocketDebuggerUrl);
      await new Promise((r, j) => {
        ws.onopen = r;
        ws.onerror = j;
      });
      return new Page(ws);
    } catch {
      await sleep(200);
    }
  }
  throw new Error('Chrome did not start');
}

// Center of the deepest visible element whose own text is `text` (or whose aria-label is).
async function find(page, text) {
  const pt = await page.eval(`(() => {
    const want = ${JSON.stringify(text)};
    const all = [...document.querySelectorAll('body *')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      return el.getAttribute('aria-label') === want || el.textContent.trim() === want;
    });
    const el = all.filter((e) => !all.some((o) => o !== e && e.contains(o))).pop();
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!pt) throw new Error(`Not found: ${text}`);
  return pt;
}

async function tap(page, text) {
  const { x, y } = await find(page, text);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(400);
}

async function type(page, label, value) {
  await tap(page, label);
  await page.send('Input.insertText', { text: value });
  await sleep(200);
}

// Scrolls the form's scroll view so the element with `text` sits `offset` px from the top.
async function scrollTo(page, text, offset) {
  await page.eval(`(() => {
    const want = ${JSON.stringify(text)};
    const el = [...document.querySelectorAll('body *')].filter((e) => e.textContent.trim() === want).pop();
    let s = el.parentElement;
    while (s && !(s.scrollHeight > s.clientHeight + 4 && getComputedStyle(s).overflowY !== 'visible')) s = s.parentElement;
    s.scrollTop += el.getBoundingClientRect().top - ${offset};
  })()`);
  await sleep(500);
}

async function shot(page, name) {
  // Hide the text caret and any focus ring.
  await page.eval(`document.activeElement && document.activeElement.blur(); true`);
  await sleep(300);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  console.log('saved', name);
}

// ---- Run ---------------------------------------------------------------------------------------

async function strings(lang) {
  const file = join(dirname(fileURLToPath(import.meta.url)), `../../../src/i18n/${lang}.json`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

mkdirSync(OUT, { recursive: true });
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=/tmp/havaqarar-capture-${PORT}`,
  '--no-first-run',
  '--hide-scrollbars',
  '--force-color-profile=srgb',
  'about:blank',
], { stdio: 'ignore' });

try {
  for (const lang of LANGS) {
    const s = await strings(lang);
    const page = await connect();
    const data = mocks(lang);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { ...VIEW, mobile: true });
    await page.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Yerevan' });
    await page.send('Emulation.setLocaleOverride', { locale: lang === 'hy' ? 'hy-AM' : lang === 'ru' ? 'ru-RU' : 'en-US' }).catch(() => {});
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('havaqarar.session', 'mock'); localStorage.setItem('havaqarar.language', '${lang}');`,
    });
    await page.send('Fetch.enable', {
      patterns: [{ urlPattern: 'http://localhost:3000/*' }, { urlPattern: 'https://nominatim.openstreetmap.org/*' }],
    });
    page.on('Fetch.requestPaused', async ({ requestId, request }) => {
      const url = new URL(request.url);
      let status = 200;
      let body;
      if (request.method === 'OPTIONS') status = 204;
      else if (url.host.startsWith('nominatim')) body = nominatim(lang);
      else {
        const m = data[`${request.method} ${url.pathname}`];
        if (m === undefined) {
          console.warn('unmocked', request.method, url.pathname);
          status = 404;
          body = { error: 'not_found' };
        } else body = typeof m === 'function' ? m(url) : m;
      }
      await page.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: [...CORS, { name: 'Content-Type', value: 'application/json' }],
        body: body === undefined ? '' : Buffer.from(JSON.stringify(body)).toString('base64'),
      });
    });

    const go = async (path, wait = 2500) => {
      await page.send('Page.navigate', { url: APP + path });
      await sleep(wait);
    };

    // 1. Home
    await go('/', 6000);
    await shot(page, `${lang}-1-home`);

    // Map pin (opened from the order form, so "Use this place" returns to it)
    await tap(page, s.home.cta);
    await sleep(1500);
    await tap(page, s.map.pin);
    await sleep(5000);
    await shot(page, `${lang}-4-map`);
    await tap(page, s.map.confirm);
    await sleep(1200);

    // Fill the form: apartment details, a weekday time, size and deep cleaning
    await type(page, s.map.details, ADDR[lang].full.split(', ')[1]);
    await tap(page, s.order.schedule);
    await sleep(1200);
    await tap(page, '11:00');
    await tap(page, s.order.sizes['2']);
    await tap(page, s.order.addons.deep);

    // 2. Apartment size and price
    await scrollTo(page, s.order.size, 70);
    await shot(page, `${lang}-2-price`);

    // 3. Pick a time
    await scrollTo(page, s.order.when, 70);
    await shot(page, `${lang}-3-time`);

    // 5. Order status
    await go('/order/128', 4000);
    await shot(page, `${lang}-5-status`);

    await page.send('Page.close').catch(() => {});
    page.ws.close();
  }
} finally {
  chrome.kill();
}
