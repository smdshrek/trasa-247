// Мова інтерфейсу: українська (основна, у самій сторінці) або англійська.
// Англійські тексти вантажаться лише тоді, коли вибрано англійську.
// Назви трас і міст лишаються українськими, номери трас — кирилицею, як на знаках.
import uk from './lang/uk.js';

export const LANGS = ['uk', 'en'];
const KEY = 'trasa247:lang';
const dicts = { uk };
let current = 'uk';
const listeners = new Set();
// Елементи, текст яких поставив put(): після зміни мови перекладаються самі.
const placed = new Map();

export const lang = () => current;

// Мова за посиланням (?lang=), потім збережений вибір, потім перша з мов браузера,
// що починається на uk або en; інакше українська.
export function pickLang({ search = '', saved = null, languages = [] } = {}) {
  const asked = new URLSearchParams(search).get('lang');
  if (LANGS.includes(asked)) return asked;
  if (LANGS.includes(saved)) return saved;
  for (const language of languages) {
    const base = String(language).toLowerCase().split('-')[0];
    if (LANGS.includes(base)) return base;
  }
  return 'uk';
}

const plurals = {};
const pluralOf = (n) => (plurals[current] ??= new Intl.PluralRules(current)).select(n);

// Текст за ключем із підстановками {name}. Форми за числом беруться з params.n.
export function t(key, params = {}) {
  const value = dicts[current]?.[key] ?? uk[key];
  if (value === undefined) return key;
  const text = typeof value === 'string' ? value : value[pluralOf(params.n)] ?? value.other;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
}

// Текст, що перекладається заново після зміни мови: передається туди, де його покажуть пізніше.
export const tt = (key, params) => () => t(key, params);
// Рядок або функція, що його дає (як tt).
export const text = (value) => (typeof value === 'function' ? value() : value ?? '');

// Одиниці. Числа приходять уже округлені, як їх показував застосунок і раніше.
export const metres = (n) => t('unit.m', { n });
export const km = (n) => t('unit.km', { n });
export const speed = (n) => t('unit.kmh', { n });
// Десятковий знак на великих цифрах: кома українською, крапка англійською.
export const decimal = (value) => (current === 'uk' ? String(value).replace('.', ',') : String(value));

// Номер траси латиницею для англомовних (диспетчер, синтезатор мови): Н-18 → N-18.
const LATIN = { М: 'M', Н: 'N', Р: 'R', Т: 'T', О: 'O', С: 'S' };
export const latinRef = (ref) => ref.replace(/[МНРТОС]/g, (c) => LATIN[c]);
// Для рятувальників англійською: латиницею, а якщо на знаку інакше, то й як на знаку.
export function rescueRef(ref) {
  if (current === 'uk') return ref;
  const latin = latinRef(ref);
  return /[НРС]/.test(ref) ? `${latin} (${ref})` : latin;
}
// Те саме для всіх номерів у тексті.
export const rescueRefs = (line) => (current === 'uk' ? line : line.replace(/[МНРТОС]-\d\d(?:-\d\d){0,2}/g, rescueRef));

// Відповідь сервера: точні відомі тексти перекладаються, невідомі показуються як є,
// а без тексту — запасний за кодом відповіді.
export function serverText(message, status) {
  if (!message) return t('server.status', { status });
  if (current === 'uk') return message;
  const key = Object.keys(uk).find((k) => k.startsWith('server.') && uk[k] === message);
  return key ? t(key) : message;
}

const ATTRS = ['placeholder', 'aria-label', 'title', 'alt', 'content'];
const same = (a, b) => typeof b === 'string' && a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

// Тексти сторінки за data-i18n (вміст) і data-i18n-placeholder, -aria-label, -title, -alt, -content.
// Міняємо лише те, що досі показує текст попередньої мови: решту виставив код і перемалює сам.
export function applyStatic(root = document, previous = 'uk') {
  const before = dicts[previous] ?? uk;
  for (const element of root.querySelectorAll('[data-i18n]')) {
    const key = element.dataset.i18n;
    if (same(element.textContent, before[key])) element.textContent = t(key);
  }
  for (const attr of ATTRS) {
    for (const element of root.querySelectorAll(`[data-i18n-${attr}]`)) {
      const key = element.getAttribute(`data-i18n-${attr}`);
      if (same(element.getAttribute(attr) ?? '', before[key])) element.setAttribute(attr, t(key));
    }
  }
}

// Текст постійного елемента сторінки, який після зміни мови перекладеться сам,
// якщо його відтоді не замінили чимось іншим.
export function put(element, key, params) {
  const shown = t(key, params);
  element.textContent = shown;
  placed.set(element, { key, params, shown });
}

export const onLangChange = (listener) => listeners.add(listener);

const store = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

async function load(code) {
  if (!dicts[code]) dicts[code] = (await import('./lang/en.js')).default;
}

function show(previous) {
  document.documentElement.lang = current;
  applyStatic(document, previous);
  for (const [element, { key, params, shown }] of placed) {
    if (element.textContent !== shown) placed.delete(element);
    else put(element, key, params);
  }
}

// Параметр ?lang прибираємо з адреси: вибір запам'ятовано, а посилання лишаються чистими.
function dropParam() {
  const url = new URL(location.href);
  if (!url.searchParams.has('lang')) return;
  url.searchParams.delete('lang');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

// Під час запуску, до того як частини застосунку щось покажуть.
export async function initLang() {
  const asked = new URLSearchParams(location.search).get('lang');
  const code = pickLang({ search: location.search, saved: store()?.getItem(KEY), languages: navigator.languages ?? [navigator.language] });
  if (LANGS.includes(asked)) {
    store()?.setItem(KEY, asked);
    dropParam();
  }
  if (code === 'uk') return;
  try {
    await load(code);
  } catch {
    return; // без англійських текстів (не завантажилися) лишаємося з українськими
  }
  current = code;
  show('uk');
}

// Вибір у меню «Ще»: застосовується одразу, без перезавантаження.
export async function setLang(code) {
  if (!LANGS.includes(code)) return;
  store()?.setItem(KEY, code);
  dropParam();
  if (code === current) return;
  await load(code);
  const previous = current;
  current = code;
  show(previous);
  for (const listener of listeners) listener(code);
}
