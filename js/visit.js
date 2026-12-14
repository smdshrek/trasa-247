// Статистика для власника сервісу. Без згоди надсилається лише сам візит.
// Зі згодою ще місце з GPS, траса й кілометр: не кожну секунду, а зрідка.
import { SHARED_API } from './config.js';
import { sessionToken } from './shared.js';
import { haversine } from './geo.js';

const CHOICE = 'trasa247:track';
const DEVICE = 'trasa247:device';
const FORGET = 'trasa247:forget'; // пристрої, дані яких сервер ще не прибрав
const store = () => globalThis.localStorage;
let last = null;
let sending = Promise.resolve();

// 'yes', 'no' або null, якщо людину ще не питали.
export const trackChoice = () => store()?.getItem(CHOICE) ?? null;

// Чи час надсилати нову точку: раз на три хвилини, а при зміні траси чи після 2 км раніше.
export function due(previous, point, now) {
  if (!previous) return true;
  const passed = now - previous.at;
  if (passed < 30000) return false;
  return passed >= 180000 || point.mode !== 'drive' || point.ref !== previous.ref || haversine(previous, point) >= 2000;
}

async function post(path, body) {
  if (!SHARED_API || globalThis.navigator?.onLine === false) return false;
  try {
    const response = await fetch(`${SHARED_API}${path}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return response.ok;
  } catch {
    return false;
  }
}

function send(point) {
  const device = trackChoice() === 'yes' && store().getItem(DEVICE);
  const token = sessionToken();
  sending = post('/visit', {
    ...(device && { device }),
    ...(token && { token }),
    ...(device && point && { point }),
    app: globalThis.matchMedia?.('(display-mode: standalone)').matches ?? false,
  });
  return sending;
}

const waiting = () => (store()?.getItem(FORGET) ?? '').split(' ').filter(Boolean);

async function forgetPending() {
  // Спершу чекаємо на вже надіслане, інакше воно записалося б після видалення.
  await sending;
  for (const device of waiting()) {
    if (!(await post('/visit/forget', { device }))) continue;
    const rest = waiting().filter((other) => other !== device);
    if (rest.length) store().setItem(FORGET, rest.join(' '));
    else store().removeItem(FORGET);
  }
}

export async function visit() {
  await forgetPending();
  await send();
}

export function track({ lat, lon, ref = null, km = null, accuracy, mode }) {
  if (trackChoice() !== 'yes') return;
  const point = { lat, lon, ref, km: km === null ? null : Math.round(km * 10) / 10, accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : null, mode };
  const now = Date.now();
  if (!due(last, point, now)) return;
  last = { ...point, at: now };
  send(point);
}

export async function chooseTracking(yes) {
  store().setItem(CHOICE, yes ? 'yes' : 'no');
  if (yes) {
    if (!store().getItem(DEVICE)) {
      const bytes = crypto.getRandomValues(new Uint8Array(24));
      store().setItem(DEVICE, btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_'));
    }
    last = null;
    return visit();
  }
  // Відмова прибирає й те, що вже записано; без зв'язку спробуємо наступного разу.
  const device = store().getItem(DEVICE);
  if (device) {
    store().setItem(FORGET, [...waiting(), device].join(' '));
    store().removeItem(DEVICE);
  }
  return forgetPending();
}
