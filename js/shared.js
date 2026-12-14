// Спільна база стовпчиків. Отримане тримаємо лише в пам'яті, поки застосунок відкритий.
// Місце надсилаємо округленим: сервер бачить квадрат близько 10 км, а не точку.
import { SHARED_API } from './config.js';

export const sharing = !!SHARED_API;
const SESSION = 'trasa247:session';
const VERIFIER = 'trasa247:verifier';
const CONFIG = 'trasa247:config';
const store = () => globalThis.localStorage;
const found = new Map();
const asked = new Map();
const REF = /^([МНР]-\d\d(-\d\d)?|[ТОС]-\d\d-\d\d(-\d\d)?)$/;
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
      body: JSON.stringify({ ref, km, lat, lon, ...(signedIn() && { token: store().getItem(SESSION) }) }),
      signal: AbortSignal.timeout(8000),
    });
    failure = response.ok ? '' : `відповідь сервера ${response.status}`;
    const data = await response.json().catch(() => ({}));
    if (data.signedOut) store()?.removeItem(SESSION);
    if (response.ok) return 'sent';
    // 403 без позначки blocked означає помилку в налаштуваннях сервера: стовпчик ще зачекає.
    return response.status === 400 || data.blocked ? 'refused' : 'later';
  } catch (error) {
    failure = `немає відповіді, ${error.name}`;
    return 'later';
  }
}

// Скарга на стовпчик: надсилається місце самого стовпчика, а не людини.
// 'sent': прийнято, 'limit': на сьогодні досить, 'failed': не вдалося.
export async function sendReport({ ref, km, lat, lon, source }, kind) {
  if (!sharing) return 'failed';
  try {
    const response = await fetch(`${SHARED_API}/reports`, {
      method: 'POST',
      body: JSON.stringify({ ref, km, lat, lon, kind, source }),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? 'sent' : response.status === 429 ? 'limit' : 'failed';
  } catch {
    return 'failed';
  }
}

// Повідомлення розробнику. Результат як у скарги.
export async function sendFeedback(text, contact) {
  if (!sharing) return 'failed';
  try {
    const response = await fetch(`${SHARED_API}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ text, contact }),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? 'sent' : response.status === 429 ? 'limit' : 'failed';
  } catch {
    return 'failed';
  }
}

export const signedIn = () => !!store()?.getItem(SESSION);
export const sessionToken = () => store()?.getItem(SESSION) ?? null;

// Що вмикає власник на сервері. Зберігаємо, щоб без зв'язку поводитися так само.
export function config() {
  const usual = { signin: false, generated: true };
  try {
    return { ...usual, ...JSON.parse(store()?.getItem(CONFIG) ?? '{}') };
  } catch {
    return usual;
  }
}

export async function loadConfig() {
  if (!sharing || navigator.onLine === false) return config();
  try {
    const response = await fetch(`${SHARED_API}/config`, { signal: AbortSignal.timeout(5000) });
    if (response.ok) store()?.setItem(CONFIG, JSON.stringify(await response.json()));
  } catch {
    // Без зв'язку лишається те, що відомо з минулого разу.
  }
  return config();
}

// Запити входу теж без власних заголовків, щоб обійтися без preflight.
async function ask(path, body) {
  const response = await fetch(`${SHARED_API}${path}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  const data = await response.json();
  if (data.signedOut) store()?.removeItem(SESSION);
  if (!response.ok) throw new Error(data.error ?? `відповідь сервера ${response.status}`);
  return data;
}

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function signIn() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  store().setItem(VERIFIER, verifier);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.assign(`${SHARED_API}/auth/start?to=app&c=${challenge}`);
}

const REASONS = { cancelled: 'Вхід скасовано.', google: 'Google не підтвердив вхід, спробуйте ще раз.', busy: 'Забагато нових користувачів, спробуйте завтра.' };

// Повернення зі сторінки Google. null, якщо це звичайне відкриття; інакше порожній рядок або причина невдачі.
export async function finishSignIn() {
  const back = new URLSearchParams(location.hash.slice(1));
  if (!sharing || (!back.has('signin') && !back.has('signin-error'))) return null;
  history.replaceState(null, '', location.pathname + location.search);
  if (back.has('signin-error')) return REASONS[back.get('signin-error')] ?? 'Вхід не вдався.';
  try {
    const { token } = await ask('/auth/redeem', { grant: back.get('signin'), verifier: store().getItem(VERIFIER) ?? '' });
    store().setItem(SESSION, token);
    store().removeItem(VERIFIER);
    return '';
  } catch (error) {
    return error.message;
  }
}

export const account = () => ask('/auth/me', { token: store().getItem(SESSION) });

export async function signOut() {
  const token = store().getItem(SESSION);
  store().removeItem(SESSION);
  await ask('/auth/logout', { token }).catch(() => {});
}

export async function forgetAccount() {
  await ask('/auth/forget', { token: store().getItem(SESSION) });
  store().removeItem(SESSION);
}
