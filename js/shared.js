// Спільна база стовпчиків. Отримане тримаємо лише в пам'яті, поки застосунок відкритий.
// Місце надсилаємо округленим: сервер бачить квадрат близько 10 км, а не точку.
import { SHARED_API } from './config.js';

export const sharing = !!SHARED_API;
const found = new Map();
const asked = new Map();
const REF = /^([МНР]-\d\d|[ТОС]-\d\d-\d\d(-\d\d)?)$/;
// Після невдачі чекаємо, щоб у дорозі не засипати сервер запитами.
let pausedUntil = 0;
const pause = (ms) => {
  pausedUntil = Math.max(pausedUntil, Date.now() + ms);
};

export const sharedPosts = () => [...found.values()];
export const sharedCount = () => found.size;

// Повертає true, якщо з'явилися нові стовпчики. Без зв'язку застосунок просто працює без них.
function load(params) {
  if (!sharing || navigator.onLine === false || Date.now() < pausedUntil) return Promise.resolve(false);
  const query = String(new URLSearchParams(params));
  let request = asked.get(query);
  if (!request) {
    request = fetch(`${SHARED_API}/posts?${query}`, { signal: AbortSignal.timeout(3000) })
      .then((response) => {
        if (response.status === 429) pause(3600000);
        if (!response.ok) throw new Error(response.status);
        return response.json();
      })
      .then(({ posts }) => {
        const before = found.size;
        for (const { ref, km, lat, lon } of posts) {
          // Номер траси потрапляє в підписи на карті, тому пропускаємо лише справжні.
          if (![km, lat, lon].every(Number.isFinite) || !REF.test(ref)) continue;
          found.set(`${ref}|${km}|${lat}|${lon}`, { ref, km, lat, lon, shared: true });
        }
        return found.size > before;
      })
      .catch(() => {
        asked.delete(query);
        pause(60000);
        return false;
      });
    asked.set(query, request);
  }
  return request;
}

const cell = (value) => (Math.round(value * 10) / 10).toFixed(1);

export const loadNear = ({ lat, lon }, ref) => load({ lat: cell(lat), lon: cell(lon), ...(ref && { ref }) });
export const loadKm = (ref, km) => load({ ref, km: String(Math.round(km)) });

// Чому не вдалася остання спроба: щоб на телефоні було видно, а не лише «чекає».
let failure = '';
export const sendFailure = () => failure;

// 'sent': прийнято, 'refused': сервер не приймає такі дані, 'later': спробувати іншим разом.
export async function sendPost({ ref, km, lat, lon }) {
  if (!sharing) return 'later';
  try {
    // Без власного content-type: так браузер не робить перед надсиланням окремого запиту (preflight).
    const response = await fetch(`${SHARED_API}/posts`, {
      method: 'POST',
      body: JSON.stringify({ ref, km, lat, lon }),
      signal: AbortSignal.timeout(8000),
    });
    failure = response.ok ? '' : `відповідь сервера ${response.status}`;
    if (response.ok) return 'sent';
    return response.status === 400 ? 'refused' : 'later';
  } catch (error) {
    failure = `немає відповіді, ${error.name}`;
    return 'later';
  }
}
