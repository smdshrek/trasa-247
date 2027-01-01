// Точка входу: створює карту й збирає частини застосунку.
// Порядок ініціалізації важливий: initSheet одразу міняє розмір карти, і на moveend
// уже має бути підписана власна карта доріг, а запам'ятовування місця ще ні, як і досі.
import { initErrors } from './errors.js';
import { readSaved } from './field.js';
import { sharing, loadConfig, finishSignIn } from './shared.js';
import { initSheet } from './ui.js';
import { initDrive } from './drive.js';
import { initInstall } from './install.js';
import { visit } from './visit.js';
import { initOwnMap, initMapButton } from './own-map.js';
import { initResult } from './result.js';
import { initSection } from './section.js';
import { initSaved } from './saved.js';
import { checkPost, doubtText, generatedPosts } from './estimate.js';
import { initMenu } from './menu.js';
import { initLocate } from './locate.js';
import { initSearch } from './search.js';
import { initMark } from './mark.js';
import { initGaps } from './gaps-map.js';
import { initFuel } from './fuel.js';
import { initObjects } from './objects.js';
import { initWarnings } from './prefs.js';
import { initSigns } from './signs.js';
import { runShortcut } from './shortcut.js';
import { initLang, setLang, lang, tt } from './i18n.js';

const $ = (id) => document.getElementById(id);
// Помилки збираємо з самого початку, ще до карти й мови.
initErrors();
// Мова потрібна раніше за все інше: частини застосунку одразу пишуть свої тексти.
await initLang();
const map = L.map('map', { zoomControl: false }).setView([49.0, 31.4], 6);
L.control.zoom({ position: 'bottomright' }).addTo(map);
const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
// Позначки відповіді: їх очищає кожен новий запит.
const marks = L.layerGroup().addTo(map);

const ownMap = initOwnMap(map, tiles);
const setSheet = initSheet($('grip'), () => map.invalidateSize({ animate: false }));
// Спершу вся країна: на вузькому екрані масштаб 6 обрізав би схід і захід.
map.setView([48.9, 31.2], map.getSize().x < 600 ? 5 : 6, { animate: false });
const result = initResult({ marks });
const section = initSection(map, result);
const saved = initSaved(section);

const drive = initDrive($('drive'), {
  async check({ position, ref, km }, confirmed) {
    const { spot, doubt } = await checkPost(position, ref, km, { confirmed });
    return { spot, doubt: doubt && doubtText(km, doubt) };
  },
  keep: saved.keepPost,
  catalogue: (onChoose) => signs.catalogue(onChoose),
  fill: (ref) => generatedPosts(ref),
});
$('demo').addEventListener('click', drive.demo);
initInstall($('install'), $('install-steps'), () => readSaved().length > 0);

const menu = initMenu();
// Перемикач мови в меню «Ще»: діє одразу, без перезавантаження.
const showLang = () => {
  for (const button of $('lang').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.lang === lang()));
};
$('lang').addEventListener('click', (event) => {
  const code = event.target.closest('button')?.dataset.lang;
  if (code) setLang(code).catch(() => {}).finally(showLang);
});
showLang();
const { whereAmI } = initLocate({ map, setSheet, result, section });
const search = initSearch({ map, setSheet, result, section });
const fuel = initFuel({ map, marks, setSheet, result });
initObjects({ map });
initWarnings();
const signs = initSigns({ map, marks, setSheet, result });
// Під час додавання заправки чи знака дотик по карті вказує місце.
initMark({ map, marks, setSheet, result, section, saved, whereAmI: (position) => fuel.pick(position) || signs.pick(position) || whereAmI(position) });
initGaps({ map, setSheet, result, section });
const renderMapButton = initMapButton({ show: result.show, ...ownMap });

saved.renderSaved();
renderMapButton();
ownMap.drawOwnMap();
ownMap.showOfflineMap();

window.addEventListener('hashchange', search.openLinked);
if (!search.openLinked()) section.restoreView();

// Нова версія чекає, доки застосунок закриють повністю, а на телефоні це буває рідко.
// Тому пропонуємо ввімкнути її кнопкою.
async function watchUpdates() {
  const workers = navigator.serviceWorker;
  const registration = await workers.register('sw.js');
  // Без controller це перше встановлення, а не оновлення.
  const offer = () => {
    $('update').hidden = !(registration.waiting && workers.controller);
  };
  const follow = () => registration.installing?.addEventListener('statechange', offer);
  offer();
  follow();
  registration.addEventListener('updatefound', follow);
  // З фону телефон повертає застосунок без перезавантаження, тому перевіряємо самі.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) registration.update().catch(() => {});
  });
  $('update-apply').addEventListener('click', () => {
    if (!registration.waiting) return location.reload();
    workers.addEventListener('controllerchange', () => location.reload(), { once: true });
    registration.waiting.postMessage('update');
  });
}
if ('serviceWorker' in navigator) watchUpdates().catch(() => {});

if (sharing) {
  loadConfig().then(menu.renderAccount);
  finishSignIn().then((problem) => {
    if (problem === null) return;
    result.show(tt(problem ? 'account.failed' : 'account.welcome'), problem);
    menu.renderAccount();
    saved.sendWaiting();
    visit();
  });
  // Ділитися людина вирішує сама; свій вибір не доводиться повторювати.
  $('mark-share').checked = localStorage.getItem('trasa247:share') === 'yes';
  $('mark-share').addEventListener('change', (event) => localStorage.setItem('trasa247:share', event.target.checked ? 'yes' : 'no'));
  $('mark-share-row').hidden = false;
  $('shared-hint').hidden = false;
  saved.sendWaiting();
  menu.initTracking();
}

// Ярлик з іконки (./?go=…) спрацьовує, коли все вже готове, як і натиск кнопки.
runShortcut();
