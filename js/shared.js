// Спільна база стовпчиків. Отримане тримаємо лише в пам'яті, поки застосунок відкритий.
// Місце надсилаємо округленим: сервер бачить квадрат близько 10 км, а не точку.
import { SHARED_API } from './config.js';
import { photoFate } from './photo.js';
import { t, serverText } from './i18n.js';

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
        for (const { ref, km, lat, lon, photo } of posts) {
          // Номер траси потрапляє в підписи на карті, тому пропускаємо лише справжні.
          if (![km, lat, lon].every(Number.isFinite) || !REF.test(ref)) continue;
          // photo: номер фото на сервері; саме фото вантажиться лише на прохання людини.
          const shown = Number.isSafeInteger(photo) && photo > 0 ? { photo } : {};
          found.set(`${ref}|${km}|${lat}|${lon}`, { ref, km, lat, lon, shared: true, ...shown });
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
// Зберігаємо ключ тексту, а не сам текст, щоб показувати поточною мовою.
let failure = null;
export const sendFailure = () => (failure ? t(failure.key, failure.params) : '');

// outcome: 'sent' прийнято, 'refused' сервер не приймає такі дані, 'later' спробувати іншим разом.
// photo (лише коли фото надсилали): доля фото, див. photoFate і PHOTO_NOTES у photo.js.
export async function sendPost({ ref, km, lat, lon }, photo = null) {
  if (!sharing) return { outcome: 'later', photo: null };
  try {
    // Без власного content-type: так браузер не робить перед надсиланням окремого запиту (preflight).
    const response = await fetch(`${SHARED_API}/posts`, {
      method: 'POST',
      body: JSON.stringify({ ref, km, lat, lon, ...(photo && { photo }), ...(signedIn() && { token: store().getItem(SESSION) }) }),
      // Фото до 300 КБ на слабкому зв'язку в дорозі йде довше за звичайний запит.
      signal: AbortSignal.timeout(photo ? 45000 : 8000),
    });
    const data = await response.json().catch(() => ({}));
    // Фото відхилене (не JPEG, завелике): стовпчик тоді не записано, тож одразу шлемо його без фото.
    // 413 без тіла буває від проміжного сервера, але причина та сама: завеликий запит.
    if (photo && (data.badPhoto || response.status === 413)) {
      return { ...(await sendPost({ ref, km, lat, lon })), photo: 'bad' };
    }
    failure = response.ok ? null : { key: 'server.status', params: { status: response.status } };
    if (data.signedOut) store()?.removeItem(SESSION);
    if (response.ok) return { outcome: 'sent', photo: photo ? photoFate(data) : null };
    // 403 без позначки blocked означає помилку в налаштуваннях сервера: стовпчик ще зачекає.
    return { outcome: response.status === 400 || data.blocked ? 'refused' : 'later', photo: null };
  } catch (error) {
    failure = { key: 'server.noAnswer', params: { name: error.name } };
    return { outcome: 'later', photo: null };
  }
}

// Фото стовпчика зі спільної бази. Сервер віддає його лише запиту з Origin, тобто через fetch.
// { blob } або { problem }: пояснення для людини.
export async function loadPhoto(id) {
  if (!sharing || navigator.onLine === false) return { problem: t('photo.offline') };
  try {
    const response = await fetch(`${SHARED_API}/posts/photo?id=${encodeURIComponent(id)}`, { mode: 'cors', signal: AbortSignal.timeout(20000) });
    if (response.status === 429) return { problem: t('photo.viewLimit') };
    if (response.status === 404) return { problem: t('photo.gone') };
    if (!response.ok) return { problem: t('photo.loadFailed') };
    const blob = await response.blob();
    return blob.size ? { blob } : { problem: t('photo.loadFailed') };
  } catch {
    return { problem: t('photo.noConnection') };
  }
}

// Заправки, додані людьми, поблизу місця. Без зв'язку чи зі старим сервером просто порожньо.
const fuelCells = new Map();
export function loadFuel({ lat, lon }) {
  if (!sharing || navigator.onLine === false || Date.now() < pausedUntil) return Promise.resolve([]);
  const query = String(new URLSearchParams({ lat: cell(lat), lon: cell(lon) }));
  let request = fuelCells.get(query);
  if (!request) {
    request = fetch(`${SHARED_API}/fuel?${query}`, { signal: AbortSignal.timeout(3000) })
      .then((response) => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
      })
      .then(({ stations }) => stations.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon) && typeof s.name === 'string'))
      .catch(() => {
        // Окремо від стовпчиків: невдача із заправками не має зупиняти їх завантаження.
        setTimeout(() => fuelCells.delete(query), 60000);
        return [];
      });
    fuelCells.set(query, request);
  }
  return request;
}

// 'sent' прийнято, 'known' така вже є, 'limit' на сьогодні досить, 'blocked', 'failed'.
export async function sendFuel({ lat, lon }, name) {
  if (!sharing) return 'failed';
  try {
    const response = await fetch(`${SHARED_API}/fuel`, {
      method: 'POST',
      body: JSON.stringify({ lat, lon, name, ...(signedIn() && { token: store().getItem(SESSION) }) }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => ({}));
    if (data.signedOut) store()?.removeItem(SESSION);
    if (response.ok) {
      fuelCells.clear();
      return data.known ? 'known' : 'sent';
    }
    return data.blocked ? 'blocked' : response.status === 429 ? 'limit' : 'failed';
  } catch {
    return 'failed';
  }
}

// Дорожні знаки, додані людьми, поблизу місця. Без зв'язку чи зі старим сервером просто порожньо.
const signCells = new Map(); // клітинка → { at, request }
const signLast = new Map(); // клітинка → останні отримані знаки
export function loadSigns({ lat, lon }) {
  const query = String(new URLSearchParams({ lat: cell(lat), lon: cell(lon) }));
  const last = () => signLast.get(query) ?? [];
  if (!sharing || navigator.onLine === false || Date.now() < pausedUntil) return Promise.resolve(last());
  let entry = signCells.get(query);
  // Нові й щойно схвалені знаки мають дійти й до відкритого застосунку.
  if (!entry || Date.now() - entry.at > 300000) {
    const request = fetch(`${SHARED_API}/signs?${query}`, { signal: AbortSignal.timeout(3000) })
      .then((response) => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
      })
      // Номер стає частиною адреси картинки, тому перевіряємо його й тут.
      .then(({ signs }) => {
        const good = signs.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon) && /^[\d.-]+$/.test(s.code) && typeof s.name === 'string');
        signLast.set(query, good);
        return good;
      })
      .catch(() => {
        setTimeout(() => signCells.delete(query), 60000);
        return last();
      });
    entry = { at: Date.now(), request };
    signCells.set(query, entry);
  }
  return entry.request;
}

// 'sent' прийнято, 'known' такий уже є, 'limit' на сьогодні досить, 'blocked', 'failed'.
export async function sendSign({ lat, lon }, code, name, course) {
  if (!sharing) return 'failed';
  try {
    const response = await fetch(`${SHARED_API}/signs`, {
      method: 'POST',
      body: JSON.stringify({ lat, lon, code, name, ...(course !== null && { course }), ...(signedIn() && { token: store().getItem(SESSION) }) }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => ({}));
    if (data.signedOut) store()?.removeItem(SESSION);
    if (response.ok) {
      // Свій одразу схвалений знак має з'явитися без перезавантаження.
      signCells.clear();
      return data.known ? 'known' : 'sent';
    }
    return data.blocked ? 'blocked' : response.status === 429 ? 'limit' : 'failed';
  } catch {
    return 'failed';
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
  if (!response.ok) throw new Error(serverText(data.error, response.status));
  return data;
}

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function signIn() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  store().setItem(VERIFIER, verifier);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.assign(`${SHARED_API}/auth/start?to=app&c=${challenge}`);
}

const REASONS = ['cancelled', 'google', 'busy'];

// Повернення зі сторінки Google. null, якщо це звичайне відкриття; інакше порожній рядок або причина невдачі.
export async function finishSignIn() {
  const back = new URLSearchParams(location.hash.slice(1));
  if (!sharing || (!back.has('signin') && !back.has('signin-error'))) return null;
  history.replaceState(null, '', location.pathname + location.search);
  if (back.has('signin-error')) {
    const reason = back.get('signin-error');
    return t(REASONS.includes(reason) ? `signin.${reason}` : 'signin.failed');
  }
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
