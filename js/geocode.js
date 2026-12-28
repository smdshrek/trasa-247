// Пошук адрес (місто, вулиця, будинок) і назва місця за координатами. Запити йдуть на наш сервер,
// який питає OpenStreetMap, тож сторонні сервіси IP-адреси людини не бачать (server/geocode.js).
// Для пошуку надсилаємо текст запиту й округлене до 0,1° місце карти (щоб віддати перевагу ближчим результатам),
// для назви місця: точку, яку людина визначила чи торкнулася.
import { SHARED_API } from './config.js';
import { lang } from './i18n.js';

const found = new Map();
// Після відмови чи ліміту не засипаємо сервер запитами.
let pausedUntil = 0;
const pause = (ms) => {
  pausedUntil = Math.max(pausedUntil, Date.now() + ms);
};

const tenth = (value) => (Math.round(value * 10) / 10).toFixed(1);
const usable = () => !!SHARED_API && navigator.onLine !== false && Date.now() >= pausedUntil;

// Запис однієї відповіді сервера: захист від чужих чи зіпсованих даних.
function clean(entry) {
  const { title, detail, lat, lon, kind, zoom } = entry ?? {};
  if (typeof title !== 'string' || !title || ![lat, lon].every(Number.isFinite)) return null;
  return { title: title.slice(0, 160), detail: typeof detail === 'string' ? detail.slice(0, 200) : '', lat, lon, kind: String(kind ?? ''), zoom: Number.isFinite(zoom) ? Math.min(19, Math.max(5, zoom)) : 14 };
}

async function get(path, params, timeout) {
  const response = await fetch(`${SHARED_API}${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(timeout) });
  if (response.status === 429) pause(3600000);
  if (response.status === 503) pause(20000);
  if (!response.ok) throw new Error(response.status);
  return response.json();
}

// Чи варто шукати це як адресу: від трьох знаків і хоча б дві літери підряд.
export const looksLikeAddress = (text) => {
  const value = text.trim();
  return value.length >= 3 && /\p{L}{2}/u.test(value);
};

// Результати з пам'яті, якщо цей запит уже робили: показуємо одразу.
export const cachedAddresses = (text, near) => found.get(key(text, near, false)) ?? null;
const key = (text, near, best) => `${best ? 'best' : 'hint'}|${lang()}|${near ? `${tenth(near.lat)},${tenth(near.lon)}` : ''}|${text.trim().toLowerCase()}`;

// { items, failed }: failed, коли відповіді не було (немає зв'язку, ліміт, збій сервера).
// best: точний пошук за повним текстом (коли людина натиснула «Знайти»); без нього підказки під час набору,
// які доповнюють останнє слово.
export async function findAddresses(text, near = null, best = false) {
  const id = key(text, near, best);
  if (found.has(id)) return { items: found.get(id), failed: false };
  if (!usable()) return { items: [], failed: true };
  try {
    const data = await get(best ? '/geocode' : '/suggest', { q: text.trim().slice(0, 120), lang: lang(), ...(near && { lat: tenth(near.lat), lon: tenth(near.lon) }) }, 9000);
    const items = (Array.isArray(data.results) ? data.results : []).map(clean).filter(Boolean);
    found.set(id, items);
    return { items, failed: false };
  } catch {
    pause(15000);
    return { items: [], failed: true };
  }
}

// Найближчий будинок, коли в самій точці номера немає (людина на дорозі): {title, meters} або null.
function cleanNearest(nearest) {
  const { title, meters } = nearest ?? {};
  return typeof title === 'string' && title && Number.isFinite(meters) ? { title: title.slice(0, 160), meters: Math.max(5, Math.round(meters / 5) * 5) } : null;
}

// Адреса чи назва місця в точці: { address: «вулиця Шевченка, 5, Львів, Львівська область», nearest, exact } або null.
// exact: address уже містить номер найближчого будинку, інакше той стоїть на іншій вулиці.
const named = new Map();
export async function addressAt({ lat, lon }) {
  const id = `${lang()}|${lat.toFixed(5)}|${lon.toFixed(5)}`;
  if (named.has(id)) return named.get(id);
  if (!usable()) return null;
  try {
    const data = await get('/reverse', { lat: lat.toFixed(5), lon: lon.toFixed(5), lang: lang() }, 9000);
    const place = clean(data.place);
    const nearest = place && cleanNearest(data.place.nearest);
    const answer = place && { address: [place.title, place.detail].filter(Boolean).join(', '), nearest, exact: nearest?.title === place.title };
    named.set(id, answer);
    return answer;
  } catch {
    pause(15000);
    return null;
  }
}
