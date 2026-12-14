import { buildGraph, locateWith, pointBetween, fillSection, haversine, closestOnRoad, checkKm } from './geo.js';
import { readSaved, addSaved, updateSaved, removeSaved, verdict, exportText } from './field.js';
import { sharing, loadNear, loadKm, sendPost, sendFailure, sendReport, sendFeedback, config, loadConfig, signedIn, signIn, finishSignIn, account, signOut, forgetAccount } from './shared.js';
import { TELEGRAM } from './config.js';
import { normalizeRef, roadAt, roadAround, roadLines, roadCatalog, searchRoads, surroundings, postsOnRoad, nearestPost, roadsInView, kmHash, readKmHash, readRoadHash, mapUrl } from './data.js';
import { savedMap, mapSize, downloadMap, removeMap, mapLayer } from './offline-map.js';
import { roll, initSheet, createRibbon } from './ui.js';
import { initDrive } from './drive.js';
import { initInstall } from './install.js';
import { visit, track, trackChoice, chooseTracking } from './visit.js';

const $ = (id) => document.getElementById(id);
const map = L.map('map', { zoomControl: false }).setView([49.0, 31.4], 6);
L.control.zoom({ position: 'bottomright' }).addTo(map);
const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
const marks = L.layerGroup().addTo(map);

// Власна карта доріг на випадок, коли зображення карти недоступне. Вона лежить під плитками,
// тому там, де плитки є, її не видно.
map.createPane('roads').style.zIndex = 150;
const ownMap = L.layerGroup().addTo(map);
const roadCanvas = L.canvas({ pane: 'roads' });
// Від другорядних до головних, щоб головні малювалися зверху.
const ROAD_STYLES = [['С', '#9e9e9e', 1], ['О', '#6d6d6d', 1], ['Т', '#1565c0', 1.5], ['Р', '#2e7d32', 2], ['Н', '#e65100', 2.5], ['М', '#c62828', 3]];
let ownMapNeeded = !navigator.onLine;
let drawId = 0;

async function drawOwnMap() {
  if (!ownMapNeeded) return;
  const id = ++drawId;
  const box = map.getBounds().pad(0.2);
  const roads = await roadsInView(
    { south: box.getSouth(), west: box.getWest(), north: box.getNorth(), east: box.getEast() },
    map.getZoom(),
  ).catch(() => null);
  if (!roads || id !== drawId) return;
  ownMap.clearLayers();
  for (const [letter, color, weight] of ROAD_STYLES) {
    const lines = roads.filter((r) => r.ref[0] === letter).flatMap((r) => r.lines);
    if (!lines.length) continue;
    L.polyline(lines.map((line) => line.map((p) => [p.lat, p.lon])), { color, weight, renderer: roadCanvas, interactive: false }).addTo(ownMap);
  }
  labelRoads(roads);
}

// Номери на дорогах: по одному на трасу, головні першими, нечасто, щоб не закривати назв.
// Місцевих так багато, що їхні номери показуємо лише зблизька.
function labelRoads(roads) {
  const view = map.getBounds();
  const taken = new Set();
  const order = ROAD_STYLES.map(([letter]) => letter).reverse();
  for (const { ref, lines } of [...roads].sort((a, b) => order.indexOf(a.ref[0]) - order.indexOf(b.ref[0]))) {
    if ('ОС'.includes(ref[0]) && map.getZoom() < 12) continue;
    const inside = lines.flat().filter((p) => view.contains([p.lat, p.lon]));
    if (!inside.length) continue;
    const point = inside[inside.length >> 1];
    const { x, y } = map.latLngToContainerPoint([point.lat, point.lon]);
    const column = Math.floor(x / 130), row = Math.floor(y / 70);
    if (taken.has(`${column}:${row}`)) continue;
    taken.add(`${column}:${row}`);
    const label = document.createElement('span');
    label.textContent = ref;
    L.marker([point.lat, point.lon], {
      pane: 'roads',
      icon: L.divIcon({ html: label, className: 'road-label', iconSize: null }),
      interactive: false,
      keyboard: false,
    }).addTo(ownMap);
  }
}

// Збережена офлайн-карта лежить ще нижче за наші дороги й теж вмикається лише без плиток.
map.createPane('offline').style.zIndex = 120;
let offlineLayer = null;

async function showOfflineMap() {
  if (!ownMapNeeded || offlineLayer) return;
  const file = await savedMap().catch(() => null);
  if (file && !offlineLayer) offlineLayer = mapLayer(file).addTo(map);
}

function needOwnMap() {
  if (ownMapNeeded) return;
  ownMapNeeded = true;
  drawOwnMap();
  showOfflineMap();
}
tiles.on('tileerror', needOwnMap);
addEventListener('offline', needOwnMap);
map.on('moveend', drawOwnMap);

const setSheet = initSheet($('grip'), () => map.invalidateSize({ animate: false }));
const drive = initDrive($('drive'), {
  async check({ position, ref, km }, confirmed) {
    const { spot, doubt } = await checkPost(position, ref, km, { confirmed });
    return { spot, doubt: doubt && doubtText(km, doubt) };
  },
  keep: keepPost,
  fill: (ref) => generatedPosts(ref),
});
$('demo').addEventListener('click', drive.demo);
initInstall($('install'), $('install-steps'), () => readSaved().length > 0);

$('more-open').addEventListener('click', () => {
  renderAccount();
  $('more').showModal();
});
$('more-close').addEventListener('click', () => $('more').close());
// Дотик поза меню закриває його.
$('more').addEventListener('click', (event) => event.target === $('more') && $('more').close());

// Зв'язок із розробником: форма (коли є сервер) і Telegram (коли вказаний нік).
$('contact').hidden = !sharing;
$('telegram').hidden = !TELEGRAM;
if (TELEGRAM) $('telegram').href = `https://t.me/${TELEGRAM}`;

$('contact-form').addEventListener('input', () => {
  $('contact-status').textContent = '';
});

$('contact-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = $('contact-text').value.trim();
  if (!text) {
    $('contact-status').textContent = 'Напишіть, будь ласка, повідомлення.';
    return;
  }
  $('contact-send').disabled = true;
  $('contact-status').textContent = 'Надсилаю…';
  const result = await sendFeedback(text, $('contact-reply').value.trim());
  $('contact-send').disabled = false;
  // Невдале повідомлення лишається в полі, щоб не набирати вдруге.
  if (result === 'sent') $('contact-text').value = '';
  $('contact-status').textContent = {
    sent: 'Дякуємо, повідомлення надіслано.',
    limit: 'На сьогодні повідомлень досить, спробуйте завтра.',
    failed: 'Не надіслано. Перевірте зв’язок і спробуйте ще раз.',
  }[result];
});

// Стрічка траси веде карту за собою.
const focus = L.layerGroup().addTo(map);
const ribbon = createRibbon(
  { section: $('ribbon'), title: $('ribbon-title'), count: $('ribbon-count'), progress: $('ribbon-progress'), list: $('ribbon-list') },
  (post, close) => {
    focus.clearLayers();
    L.circleMarker([post.lat, post.lon], { radius: 16, color: '#17211b', weight: 3, fillColor: '#ffcc00', fillOpacity: 0.45, interactive: false }).addTo(focus);
    map.setView([post.lat, post.lon], close ? 15 : Math.max(map.getZoom(), 13), { animate: false });
  },
);

let shareText = '';
let requestId = 0;

function show(title, details = '', point = null) {
  $('result').hidden = false;
  $('post-card').hidden = true;
  $('sheet-body').scrollTop = 0;
  $('result-title').textContent = title;
  $('result-details').textContent = details;
  $('copy').hidden = !point;
  $('copy').textContent = 'Скопіювати для рятувальників';
  offerReport();
  offerLink();
  if (point) shareText = `${title}. Координати: ${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}. Карта: ${mapUrl(point)}`;
}

// «Поділитися посиланням»: відкриває в застосунку той самий кілометр траси.
let linked = null;

function offerLink(ref, km) {
  linked = ref ? { ref, km: Math.round(km * 10) / 10, url: new URL(kmHash(ref, km), location.origin + location.pathname).href } : null;
  $('share-km').hidden = !linked;
  $('share-km').textContent = 'Поділитися посиланням';
}

$('share-km').addEventListener('click', async () => {
  const { ref, km, url } = linked;
  if (navigator.share) return void (await navigator.share({ text: `Траса ${ref}, ${km} км`, url }).catch(() => {}));
  try {
    await navigator.clipboard.writeText(url);
    $('share-km').textContent = 'Посилання скопійовано';
  } catch {
    $('result-details').textContent = url;
  }
});

// «Тут помилка»: про стовпчик, за яким показано відповідь. Свої стовпчики людина править сама.
let reportable = null;
const sourceOf = (post) => (post.own ? null : post.calculated ? 'generated' : post.shared ? 'shared' : 'osm');

function offerReport(ref, post, source) {
  reportable = sharing && source ? { ref, km: post.km, lat: post.lat, lon: post.lon, source } : null;
  $('report').hidden = !reportable;
  $('report').disabled = false;
  $('report').textContent = 'Тут помилка';
  $('report-form').hidden = true;
}

$('report').addEventListener('click', () => {
  $('report-title').textContent = `Що не так зі стовпчиком ${reportable.ref}, ${reportable.km} км? Надішлемо лише його місце, не ваше.`;
  $('report').hidden = true;
  $('report-form').hidden = false;
});

$('report-form').addEventListener('click', async (event) => {
  const kind = event.target.closest('button')?.dataset.kind;
  if (kind === undefined) return;
  const post = reportable;
  $('report-form').hidden = true;
  $('report').hidden = false;
  if (!kind) return;
  $('report').disabled = true;
  $('report').textContent = 'Надсилаю…';
  const result = await sendReport(post, kind);
  // Поки чекали, могли показати вже інший стовпчик.
  if (post !== reportable) return;
  $('report').disabled = result !== 'failed';
  $('report').textContent = {
    sent: 'Дякуємо, перевіримо',
    limit: 'На сьогодні скарг досить',
    failed: 'Не надіслано. Спробувати ще',
  }[result];
});

// Великий стовпчик над повідомленням: траса, кілометр і скільки до наступного.
async function showPost(ref, km, note = '') {
  const tenths = Math.round(km * 10);
  const whole = Math.floor(tenths / 10);
  const metres = (tenths % 10) * 100;
  $('post-card').hidden = false;
  $('post-road').textContent = ref;
  roll($('post-km'), String(whole));
  $('post-metres').textContent = metres ? `+ ${metres} м` : 'км';
  $('post-next').textContent = note || (metres ? `До стовпчика ${whole + 1}: ${1000 - metres} м` : '');
  $('post-name').textContent = '';
  const road = (await roadCatalog().catch(() => [])).find((r) => r.ref === ref);
  if ($('post-road').textContent === ref) $('post-name').textContent = road?.name ?? `Траса ${ref}`;
}

function pin(point, label, main = false) {
  L.circleMarker([point.lat, point.lon], {
    radius: main ? 10 : 6,
    color: main ? '#1b1b1b' : '#555',
    weight: 2,
    fillColor: main ? '#ffcc00' : '#fff',
    fillOpacity: 1,
  })
    .bindTooltip(label)
    .addTo(marks);
}

// Відповідь старого запиту не повинна перекрити новий.
async function run(work) {
  const id = ++requestId;
  marks.clearLayers();
  document.body.classList.add('busy');
  try {
    const apply = await work();
    if (id === requestId) apply();
  } catch (error) {
    if (id === requestId) show('Не вдалося', error.message);
  } finally {
    if (id === requestId) document.body.classList.remove('busy');
  }
}

// gps: є лише коли position це справжнє місце людини, а не дотик по карті.
function whereAmI(position, gps) {
  show('Шукаю трасу…');
  run(async () => {
    const { ref, found } = await estimate(position);
    if (gps) track({ ...position, ref, km: found?.km ?? null, accuracy: gps.accuracy, mode: 'locate' });
    if (!ref) {
      await loadNear(position);
      // Далекий стовпчик іншої дороги лише збиває з пантелику, надто в місті.
      const apply = offRoad(position, await nearestPost(position, 500));
      return () => {
        // Стрічка попередньої траси тут уже не про це місце. Після дотику по карті
        // позначки лишаємо: людина могла просто не влучити в дорогу.
        if (gps) hideSection();
        else ribbon.car(null);
        apply();
      };
    }
    return () => {
      // Стрічка іншої траси не повинна стояти під відповіддю про цю.
      if (current?.ref !== ref) hideSection();
      setSheet('mid');
      map.setView([position.lat, position.lon], 14);
      pin(position, 'Ви тут', true);
      if (!found) {
        show(`Траса ${ref}`, 'У радіусі 30 км немає відомих стовпчиків, тому кілометр невідомий.', position);
        return;
      }
      pin(found.post, `Стовпчик ${found.post.km} км`);
      const distance = (found.meters / 1000).toFixed(1);
      if (found.sure) {
        const kind = found.post.calculated ? 'згенерований' : 'відомий';
        show(`Траса ${ref}, приблизно ${found.km.toFixed(1)} км`, `Найближчий ${kind} стовпчик: ${found.post.km} км, за ${distance} км.`, position);
      } else {
        const or = found.alternative === null ? '' : ` або ${found.alternative.toFixed(1)}`;
        show(`Траса ${ref}, ${found.km.toFixed(1)}${or} км`, `Відомий лише стовпчик ${found.post.km} км (за ${distance} км), тому напрямок відліку невідомий.`, position);
      }
      const other = !found.sure && found.alternative !== null ? `Або ${found.alternative.toFixed(1)} км: напрямок невідомий` : '';
      showPost(ref, found.km, other);
      offerReport(ref, found.post, sourceOf(found.post));
      if (found.sure) offerLink(ref, found.km);
      showRibbon(ref, found.km, true);
    };
  });
}

// Траса поруч і кілометр на ній, наскільки це можна визначити.
async function estimate(position) {
  const ref = await roadAt(position);
  if (!ref) return { ref: null, found: null };
  await loadNear(position, ref);
  const { ways, posts } = await surroundings(position, ref);
  const graph = buildGraph(ways);
  const found = locateWith(graph, position, posts);
  if (found?.sure) return { ref, found };
  return { ref, found: locateWith(graph, position, posts, await generatedPosts(ref)) };
}

// Згенеровані стовпчики всієї траси, якщо власник їх не вимкнув.
async function generatedPosts(ref) {
  const known = await postsOnRoad(ref);
  if (!config().generated || known.length < 2) return [];
  const { posts } = await fillSection(known, roadGraph(ref));
  return posts.map((p) => ({ ...p, ref, calculated: true }));
}

// Поруч немає траси, для якої є дані: називаємо найближчий стовпчик по прямій.
function offRoad(position, post) {
  return () => {
    setSheet('mid');
    map.setView([position.lat, position.lon], 14);
    pin(position, 'Ви тут', true);
    const why = 'У радіусі 150 м немає траси з відомим номером.';
    if (!post) return show('Ви не на трасі', `${why} Кілометра тут немає.`, position);
    pin(post, `${post.ref}, ${post.km} км`);
    show(
      `Поруч стовпчик ${post.ref}, ${post.km} км (${(post.meters / 1000).toFixed(1)} км по прямій)`,
      `${why} Стовпчик стоїть на іншій дорозі.`,
      position,
    );
  };
}

function findKm(ref, km) {
  show(`Шукаю ${ref}, ${km} км…`);
  run(async () => {
    await loadKm(ref, km);
    const posts = await postsOnRoad(ref);
    if (!posts.length) {
      return () => show(`Траса ${ref}`, 'На цій трасі немає жодного відомого стовпчика.');
    }
    const sorted = [...posts].sort((a, b) => Math.abs(a.km - km) - Math.abs(b.km - km));
    const nearest = sorted[0];
    const done = (point, details, about) => () => {
      setSheet('mid');
      pin(point, `${ref}, ${km} км`, true);
      map.setView([point.lat, point.lon], 14);
      show(`Траса ${ref}, ${km} км`, details, point);
      showPost(ref, km);
      showRibbon(ref, km);
      offerReport(ref, about.post, about.source);
      offerLink(ref, km);
    };
    const source = nearest.own ? ', який ви записали' : nearest.shared ? ', який позначили користувачі' : ' з OpenStreetMap';
    if (Math.abs(nearest.km - km) < 0.05) return done(nearest, `За стовпчиком${source}.`, { post: nearest, source: sourceOf(nearest) });

    const lows = sorted.filter((p) => p.km < km).slice(0, 3);
    const highs = sorted.filter((p) => p.km > km).slice(0, 3);
    const pairs = lows
      .flatMap((low) => highs.map((high) => ({ low, high, straight: haversine(low, high) })))
      .filter(({ low, high, straight }) => high.km - low.km <= 40 && straight <= (high.km - low.km) * 1200 + 500);
    for (const { low, high, straight } of pairs) {
      const middle = { lat: (low.lat + high.lat) / 2, lon: (low.lon + high.lon) / 2 };
      const ways = await roadAround(middle, ref, Math.round(straight / 2 + 5000));
      const point = pointBetween(buildGraph(ways), low, high, km);
      if (point) return done(point, `Приблизно: обчислено між стовпчиками ${low.km} і ${high.km} км.`, { post: { km, lat: point.lat, lon: point.lon }, source: 'computed' });
    }
    // За крайніми відомими стовпчиками: беремо найближчий згенерований.
    if (config().generated) {
      const made = (await fillSection(posts, roadGraph(ref))).posts.find((p) => Math.abs(p.km - km) <= 0.5);
      if (made) return done(made, `Приблизно: згенерований стовпчик ${made.km} км. Перевірте на місці.`, { post: made, source: 'generated' });
    }
    return () => {
      pin(nearest, `Стовпчик ${nearest.km} км`);
      map.setView([nearest.lat, nearest.lon], 12);
      show(`${ref}, ${km} км: точно визначити не вдалося`, `На карті найближчий відомий стовпчик: ${nearest.km} км.`);
    };
  });
}

// Синя крапка з колом похибки: де був пристрій під час останнього визначення.
const me = L.layerGroup().addTo(map);
function showMe({ latitude, longitude, accuracy }) {
  me.clearLayers();
  const at = [latitude, longitude];
  L.circle(at, { radius: accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(me);
  L.marker(at, { icon: L.divIcon({ className: 'me-dot', iconSize: [18, 18] }), interactive: false, keyboard: false }).addTo(me);
}

// Кнопка з прицілом на карті робить те саме, що «Де я зараз?».
const locateControl = L.control({ position: 'bottomright' });
locateControl.onAdd = () => {
  const box = L.DomUtil.create('div', 'leaflet-control');
  const button = L.DomUtil.create('button', 'map-locate', box);
  button.type = 'button';
  button.title = 'Де я зараз?';
  button.setAttribute('aria-label', 'Визначити моє місце');
  button.append($('locate').querySelector('svg').cloneNode(true));
  L.DomEvent.disableClickPropagation(box);
  L.DomEvent.on(button, 'click', () => $('locate').click());
  return box;
};
locateControl.addTo(map);

$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) return show('Геолокація недоступна', 'Торкніться карти, щоб вказати місце вручну.');
  show('Визначаю ваше місце…');
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      showMe(coords);
      // Крапку видно одразу, доки шукається траса.
      map.setView([coords.latitude, coords.longitude], 14);
      whereAmI({ lat: coords.latitude, lon: coords.longitude }, coords);
    },
    () => show('Немає доступу до геолокації', 'Дозвольте її в браузері або торкніться карти.'),
    { enableHighAccuracy: true, timeout: 30000 },
  );
});

map.on('click', ({ latlng }) => {
  const position = { lat: latlng.lat, lon: latlng.lng };
  if (!marking) return whereAmI(position);
  // Здалеку пальцем у дорогу не влучити, тому спершу наближаємо.
  if (map.getZoom() < 13) {
    map.setView(latlng, 14);
    return show('Наблизив карту', 'Торкніться точно місця стовпчика.');
  }
  closeMark();
  openMark(position, { via: 'map' }, 'Яке число на цьому стовпчику?');
});

$('search').addEventListener('submit', (event) => {
  event.preventDefault();
  const ref = normalizeRef($('road').value);
  const km = parseFloat($('km').value.replace(',', '.'));
  if (!ref) return show('Незрозумілий номер траси', 'Приклади: М-06, Н-11, Т-10-12.');
  if (!(km >= 0)) return show('Вкажіть кілометр', 'Наприклад: 120 або 120,5.');
  findKm(ref, km);
});

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareText);
    $('copy').textContent = 'Скопійовано';
  } catch {
    $('result-details').textContent = shareText;
  }
});

// Запис стовпчика: в дорозі (місце фіксується в мить натискання) або дотиком по карті.
let pending = null;
let markId = 0;
let marking = false;

// Кнопка знову просто «Зберегти»: попередження про число більше не стосується того, що введено.
function resetSave() {
  if (pending) delete pending.confirmed;
  $('mark-save').textContent = 'Зберегти';
}
$('mark-km').addEventListener('input', resetSave);
$('mark-road').addEventListener('input', resetSave);

function closeMark() {
  markId++;
  resetSave();
  pending = null;
  $('mark').hidden = true;
}

// Відкриває форму для стовпчика в точці position. extra: звідки взялася точка.
async function openMark(position, extra, title, details = '') {
  const id = markId;
  try {
    const { ref, found } = await estimate(position);
    if (id !== markId) return;
    const shown = found && { ref, km: found.km, sure: found.sure, alternative: found.alternative ?? null };
    pending = { position, extra: { ...extra, shown } };
    resetSave();
    marks.clearLayers();
    pin(position, 'Новий стовпчик', true);
    // У режимі карти номер траси лишається з попереднього разу, якщо тут його не видно.
    $('mark-road').value = ref ?? (extra.via === 'map' ? $('mark-road').value : '');
    $('mark-km').value = '';
    $('mark').hidden = false;
    setSheet('mid');
    show(title, details);
    $('mark-km').focus();
  } catch (error) {
    show('Не вдалося', error.message);
  }
}

$('at-post').addEventListener('click', () => {
  if (!navigator.geolocation) return show('Геолокація недоступна', 'Без неї стовпчик записати не вийде.');
  setMarking(false);
  const id = markId;
  show('Визначаю ваше місце…', 'Стійте біля стовпчика.');
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (id !== markId) return;
      const accuracy = Math.round(coords.accuracy);
      if (accuracy > 50) {
        return show('Сигнал GPS ще неточний', `Похибка близько ${accuracy} м. Зачекайте й натисніть ще раз.`);
      }
      const position = { lat: coords.latitude, lon: coords.longitude };
      track({ ...position, accuracy, mode: 'mark' });
      openMark(position, { accuracy, gps: [position.lat, position.lon] }, 'Що написано на стовпчику?', `Місце запам’ятав, точність GPS ±${accuracy} м.`);
    },
    () => show('Немає доступу до геолокації', 'Без неї стовпчик записати не вийде.'),
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
  );
});

function setMarking(on) {
  closeMark();
  marking = on;
  $('map-mark').setAttribute('aria-pressed', on);
  $('map-mark').querySelector('span').textContent = on ? 'Завершити' : 'Позначити';
  if (on) {
    // Торкатися треба карти, тому звільняємо їй місце.
    document.activeElement?.blur();
    setSheet('peek');
  }
}

$('map-mark').addEventListener('click', () => {
  setMarking(!marking);
  if (marking) show('Торкніться карти там, де стоїть стовпчик', 'Позначте два або більше на одній трасі, і решта розставиться сама.');
  else $('result').hidden = true;
});

$('mark-cancel').addEventListener('click', () => {
  closeMark();
  $('result').hidden = true;
});

function doubtText(km, { expected, post, meters }) {
  const about = expected.length
    ? `За сусідніми стовпчиками тут приблизно ${expected.join(' або ')} км, а ви ввели ${km}.`
    : `Число ${km} не сходиться із сусіднім стовпчиком.`;
  const source = post.own ? 'ваш запис' : post.shared ? 'зі спільної бази' : 'з карти';
  const distance = meters < 950 ? `${Math.max(1, Math.round(meters / 100)) * 100} м` : `${(meters / 1000).toFixed(1)} км`;
  const own = post.own ? ' Якщо помиляється той запис, видаліть його в «Мої стовпчики».' : '';
  return `${about} Стовпчик ${post.km} км (${source}) стоїть за ${distance} по дорозі.${own} Якщо на стовпчику справді ${km}, натисніть «Все одно зберегти».`;
}

// Ставить стовпчик на саму дорогу (щоб неточність не заважала обчисленням)
// і перевіряє число за сусідніми: помилка зсуне всі згенеровані стовпчики.
async function checkPost(position, ref, km, { via, confirmed } = {}) {
  const ways = await roadAround(position, ref, 1000);
  const spot = closestOnRoad(ways, position);
  if (via === 'map' && ways.length && !spot) return { far: true };
  let doubt = null;
  if (ways.length && !confirmed) {
    await loadNear(position, ref);
    const around = await surroundings(position, ref);
    doubt = checkKm(buildGraph(around.ways), spot ?? position, km, around.posts);
  }
  return { ways, spot: spot ?? position, doubt };
}

function keepPost({ ref, km, position, extra, share }) {
  // Без поля share лишаються позначки, про які ще не питали.
  const entry = { time: new Date().toISOString(), ref, km, ...position, ...extra, ...(sharing ? { share } : {}) };
  addSaved(entry);
  if (entry.share) sendWaiting();
  navigator.vibrate?.(60);
  renderSaved();
  return entry;
}

$('mark').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!pending) return;
  const { position, extra } = pending;
  const ref = normalizeRef($('mark-road').value);
  const km = parseFloat($('mark-km').value.replace(',', '.'));
  if (!ref) return show('Незрозумілий номер траси', 'Приклади: М-06, Н-11, Т-10-12.');
  if (!(km >= 0 && km <= 2000)) return show('Вкажіть кілометр зі стовпчика', 'Наприклад: 120.');
  try {
    const asked = pending;
    const typed = `${ref} ${km}`;
    const checked = await checkPost(position, ref, km, { via: extra.via, confirmed: asked.confirmed === typed });
    if (pending !== asked) return;
    if (checked.far) return show(`Точка далеко від траси ${ref}`, 'Торкніться ближче до дороги або виправте номер.');
    if (checked.doubt) {
      pending.confirmed = typed;
      $('mark-save').textContent = 'Все одно зберегти';
      return show('Перевірте число на стовпчику', doubtText(km, checked.doubt));
    }
    closeMark();
    const entry = keepPost({ ref, km, position: checked.spot, extra, share: $('mark-share').checked });
    const { ways } = checked;
    marks.clearLayers();
    const filled = ways.length
      ? await showSection(ref)
      : 'Геометрії цієї траси тут немає, тому розставити стовпчики вздовж неї не вийде.';
    show(`Збережено: ${ref}, ${km} км`, `${verdict(entry)} ${filled}`);
  } catch {
    show('Не вдалося зберегти', 'Перевірте, чи браузер дозволяє зберігати дані (не приватний режим).');
  }
});

// Стовпчики ділянки: відомі та розставлені між ними.
const section = L.layerGroup().addTo(map);
let current = null;
let sectionId = 0;

function drawSection() {
  section.clearLayers();
  // Зовсім здалеку позначки злипаються в пляму.
  const zoom = map.getZoom();
  if (!current || zoom < 7) return;
  // Здалеку показуємо лише кожен п’ятий, десятий і так далі, щоб номери не налізали.
  // Телефон показує всю трасу дрібніше, ніж комп'ютер, тому позначки потрібні й там.
  const step = zoom >= 12 ? 1 : zoom >= 10 ? 5 : zoom >= 9 ? 10 : zoom >= 8 ? 20 : 50;
  for (const post of current.posts) {
    // Записане людиною біля стовпчика видно на будь-якому масштабі.
    const recorded = post.own || post.shared;
    if (!recorded && Math.round(post.km) % step) continue;
    const label = document.createElement('span');
    label.textContent = post.km;
    const kind = post.own ? 'own' : post.shared ? 'shared' : post.calculated ? 'calc' : 'known';
    L.marker([post.lat, post.lon], {
      icon: L.divIcon({ html: label, className: `km km-${kind}`, iconSize: recorded ? [42, 30] : kind === 'calc' ? [28, 18] : [34, 22] }),
      // Записані лежать поверх згенерованих, щоб ті їх не закривали.
      zIndexOffset: recorded ? 1000 : 0,
      // Дотик крізь позначку дістається карті.
      interactive: false,
      keyboard: false,
    }).addTo(section);
  }
}
map.on('zoomend', drawSection);

function hideSection() {
  sectionId++;
  current = null;
  drawSection();
  ribbon.hide();
  focus.clearLayers();
}

// Стрічка й позначки траси, якщо на ній відомо досить стовпчиків.
async function showRibbon(ref, km = null, here = false) {
  if ((await postsOnRoad(ref)).length < 2) return hideSection();
  await showSection(ref).catch((error) => {
    hideSection();
    // Мовчазна порожня карта нічого не пояснює, тому кажемо, що сталося.
    $('result-details').textContent += ` Стовпчики не намалювалися: ${error.message}`;
  });
  if (km !== null && current?.ref === ref) ribbon.show(km);
  if (current?.ref === ref) ribbon.car(here ? km : null);
}

// Дорога між двома стовпчиками траси та ще around метрів довкола.
const roadGraph = (ref) => async (low, high, around = 0) => {
  const middle = { lat: (low.lat + high.lat) / 2, lon: (low.lon + high.lon) / 2 };
  return buildGraph(await roadAround(middle, ref, Math.round(haversine(low, high) / 2 + around + 5000)));
};

// Малює стовпчики траси й повертає підсумок словами.
async function showSection(ref, { fit = false } = {}) {
  const id = ++sectionId;
  const known = await postsOnRoad(ref);
  if (known.length < 2) {
    if (id === sectionId) hideSection();
    return `Позначте ще ${2 - known.length === 2 ? 'два стовпчики' : 'один стовпчик'} на трасі ${ref}, і решта розставиться сама.`;
  }
  // Власник може вимкнути згенеровані стовпчики: тоді лишаються тільки відомі.
  const { posts, gaps } = !config().generated ? { posts: [], gaps: [] } : await fillSection(known, roadGraph(ref));
  if (id !== sectionId) return '';
  current = { ref, posts: [...posts.map((p) => ({ ...p, calculated: true })), ...known] };
  ribbon.render(ref, current.posts);
  if (fit) {
    // Якщо є власні позначки, показуємо ділянку між ними, а не всю трасу.
    const own = known.filter((p) => p.own).map((p) => p.km);
    const inView = own.length > 1 ? current.posts.filter((p) => p.km >= Math.min(...own) && p.km <= Math.max(...own)) : current.posts;
    map.fitBounds(inView.map((p) => [p.lat, p.lon]), { padding: [30, 30], maxZoom: 14 });
  }
  drawSection();
  rememberView();
  const missing = gaps.length
    ? ` Без даних між: ${gaps.slice(0, 3).map(([a, b]) => `${a} і ${b}`).join('; ')}${gaps.length > 3 ? ' та інші' : ''} км.`
    : '';
  if (!config().generated) return `На трасі відомих стовпчиків: ${known.length}.`;
  return `По всій трасі: згенеровано ${posts.length}, відомих ${known.length}.${missing}`;
}

$('fill').addEventListener('click', () => {
  localStorage.removeItem(VIEW);
  hideSection();
});

// Телефон перезапускає застосунок, щойно той побуває у фоні. Тому запам'ятовуємо трасу
// й місце на карті та повертаємо їх, щоб стовпчики не «зникали».
const VIEW = 'trasa247:view';

function rememberView() {
  if (!current) return;
  const { lat, lng } = map.getCenter();
  try {
    localStorage.setItem(VIEW, JSON.stringify({ ref: current.ref, lat, lng, zoom: map.getZoom() }));
  } catch {
    // Приватний режим: просто відкриємося з початкової карти.
  }
}
map.on('moveend', rememberView);

function restoreView() {
  let view = null;
  try {
    view = JSON.parse(localStorage.getItem(VIEW));
  } catch {
    return;
  }
  if (!view?.ref || ![view.lat, view.lng, view.zoom].every(Number.isFinite)) return;
  map.setView([view.lat, view.lng], view.zoom, { animate: false });
  showRibbon(view.ref)
    .then(() => {
      if (current?.ref !== view.ref) return;
      // Стрічка стає на стовпчик, найближчий до середини карти, а не на нульовий.
      const center = { lat: view.lat, lon: view.lng };
      const nearest = current.posts.reduce((best, p) => (haversine(center, p) < haversine(center, best) ? p : best));
      ribbon.show(nearest.km);
    })
    .catch(() => {});
}

// Надсилає позначки, якими користувач вирішив поділитися. Без зв'язку вони чекають.
let sendingNow = false;
// Відгалуження (М-10-01) старий сервер відхиляв: такі пробуємо ще раз, по разу за запуск.
const resent = new Set();
const refusedBranch = (p) => p.sent === 'refused' && /^[МНР]-\d\d-\d\d$/.test(p.ref) && !resent.has(p.time);
async function sendWaiting() {
  if (!sharing || sendingNow) return;
  sendingNow = true;
  const tried = new Set();
  try {
    for (;;) {
      const entry = readSaved().find((p) => p.share && (!p.sent || refusedBranch(p)) && !tried.has(p.time));
      if (!entry) break;
      tried.add(entry.time);
      if (entry.sent) resent.add(entry.time);
      const outcome = await sendPost(entry);
      if (outcome === 'later') break;
      updateSaved(entry.time, { sent: outcome });
    }
  } finally {
    sendingNow = false;
  }
  renderSaved();
}
addEventListener('online', sendWaiting);
addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sendWaiting());

const sharedState = ({ share, sent }) => {
  if (!sharing || !share) return '';
  if (sent === 'sent') return ' Надіслано в спільну базу.';
  if (sent === 'refused') return ' Спільна база цей стовпчик не прийняла.';
  return sendFailure() ? ` Чекає на надсилання (${sendFailure()}).` : ' Чекає на надсилання.';
};

function renderSaved() {
  const list = readSaved();
  $('share-all').hidden = !sharing || !list.some((p) => p.share === undefined);
  $('mine').hidden = !list.length;
  $('mine-count').textContent = list.length;
  $('mine-list').replaceChildren(
    ...list.reverse().map((entry) => {
      const item = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = `${entry.ref}, ${entry.km} км. ${verdict(entry)}${sharedState(entry)}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'outline';
      remove.textContent = 'Видалити';
      // Перший дотик питає, другий видаляє: щоб не стерти випадково.
      remove.addEventListener('click', () => {
        if (remove.textContent === 'Видалити') {
          remove.textContent = 'Точно?';
          return;
        }
        removeSaved(entry.time);
        renderSaved();
        if (current) showSection(current.ref);
      });
      item.append(text, remove);
      return item;
    }),
  );
}

// Позначене раніше йде в спільну базу лише після окремого натискання.
$('share-all').addEventListener('click', () => {
  for (const entry of readSaved()) if (entry.share === undefined) updateSaved(entry.time, { share: true });
  renderSaved();
  sendWaiting();
});

$('export').addEventListener('click', async () => {
  const name = `stovpchyky-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([exportText(readSaved())], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

// Вибір траси зі списку: пошук за номером (а з назвами й за назвою).
const describe = ({ posts, from, to }) =>
  posts ? `стовпчиків: ${posts}, ${from === to ? from : `${from}–${to}`} км` : 'стовпчиків ще немає';

function attachPicker(input, list, onPick) {
  const close = () => {
    list.hidden = true;
  };
  const open = async () => {
    const found = searchRoads(await roadCatalog(), input.value);
    if (document.activeElement !== input) return;
    // Доріг тисячі, тому показуємо перші й просимо уточнити.
    list.replaceChildren(
      ...found.slice(0, 100).map((road) => {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        const ref = document.createElement('strong');
        ref.textContent = road.ref;
        const about = document.createElement('span');
        about.textContent = [road.name, describe(road)].filter(Boolean).join(' · ');
        button.append(ref, about);
        button.addEventListener('click', () => {
          input.value = road.ref;
          close();
          input.blur();
          onPick?.(road);
        });
        item.append(button);
        return item;
      }),
    );
    if (found.length > 100) {
      const more = document.createElement('li');
      more.className = 'more';
      more.textContent = `Ще ${found.length - 100}. Уточніть номер або назву.`;
      list.append(more);
    }
    list.hidden = !found.length;
  };
  input.addEventListener('focus', () => {
    // Клавіатура займає пів екрана, тому піднімаємо панель і поле.
    setSheet('full');
    input.closest('form').scrollIntoView({ block: 'start' });
    input.select();
    open();
  });
  input.addEventListener('input', open);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  // Дотик по списку не має забирати фокус раніше, ніж спрацює вибір.
  list.addEventListener('pointerdown', (event) => event.preventDefault());
  input.addEventListener('blur', close);
}

const highlight = L.layerGroup().addTo(map);

// Обрану трасу підсвічуємо й показуємо цілком.
async function showRoad(road) {
  highlight.clearLayers();
  const lines = await roadLines(road.ref);
  // Спершу повертаємо карті місце, інакше вона прицілиться у вузьку смужку.
  setSheet('mid');
  if (lines.length) {
    const drawn = L.polyline(lines.map((line) => line.map((p) => [p.lat, p.lon])), {
      color: '#1565c0',
      weight: 4,
      opacity: 0.7,
      interactive: false,
    }).addTo(highlight);
    map.fitBounds(drawn.getBounds(), { padding: [20, 20] });
  }
  show(`Траса ${road.ref}`, [road.name, describe(road)].filter(Boolean).join(' · '));
  showRibbon(road.ref);
}

attachPicker($('road'), $('road-list'), showRoad);
attachPicker($('mark-road'), $('mark-road-list'));

// Кнопка офлайн-карти: завантажити, а коли вона вже є, видалити.
let mapBytes = null;
async function renderMapButton() {
  const button = $('offline-map');
  const saved = await savedMap().catch(() => null);
  mapBytes = saved ? null : await mapSize();
  button.dataset.saved = saved ? 'yes' : '';
  button.textContent = saved ? 'Видалити офлайн-карту' : `Завантажити офлайн-карту України (${Math.round(mapBytes / 1e6)} МБ)`;
  button.hidden = !saved && !mapBytes;
}

$('offline-map').addEventListener('click', async () => {
  const button = $('offline-map');
  if (button.dataset.saved) {
    // Перший дотик питає, другий видаляє: щоб не качати знову.
    if (button.dataset.saved !== 'sure') {
      button.dataset.saved = 'sure';
      button.textContent = 'Точно видалити карту?';
      return;
    }
    await removeMap();
    offlineLayer?.remove();
    offlineLayer = null;
    return renderMapButton();
  }
  button.disabled = true;
  try {
    await downloadMap((percent) => {
      button.textContent = `Завантажую карту: ${percent}%. Не закривайте сторінку.`;
    });
    $('more').close();
    show('Офлайн-карту збережено', 'Тепер міста, села й дороги видно і без інтернету.');
    await renderMapButton();
    showOfflineMap();
  } catch {
    show('Карту не вдалося зберегти', 'Перевірте зв’язок і вільне місце на телефоні та спробуйте ще раз.');
    await renderMapButton();
  } finally {
    button.disabled = false;
  }
});

renderSaved();
renderMapButton();
drawOwnMap();
showOfflineMap();

// Прийшли за посиланням на кілометр чи трасу: показуємо їх замість збереженого місця.
function openLinked() {
  const to = readKmHash(location.hash);
  const ref = to?.ref ?? readRoadHash(location.hash);
  if (!ref) return false;
  history.replaceState(null, '', location.pathname + location.search);
  $('road').value = ref;
  $('km').value = to ? String(to.km) : '';
  if (to) findKm(ref, to.km);
  else {
    roadCatalog()
      .then((list) => {
        const road = list.find((r) => r.ref === ref);
        if (road) return showRoad(road);
        show(`Траса ${ref}`, 'Такої траси застосунок не знає.');
      })
      .catch(() => show(`Траса ${ref}`, 'Не вдалося завантажити список трас.'));
  }
  return true;
}
window.addEventListener('hashchange', openLinked);
if (!openLinked()) restoreView();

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

// Обліковий запис у меню «Ще». Без налаштованого входу на сервері блок сховано.
const STATUSES = { trusted: 'довірений, стовпчики схвалюються самі', blocked: 'надсилання вимкнене', normal: 'стовпчики перевіряє власник' };

async function renderAccount() {
  const signed = signedIn();
  $('account').hidden = !sharing || !(config().signin || signed);
  $('signin').hidden = signed;
  $('signout').hidden = !signed;
  $('forget').hidden = !signed;
  $('forget').textContent = 'Видалити обліковий запис';
  $('account-text').textContent = signed ? 'Ви увійшли.' : 'Увійдіть, щоб ваші стовпчики враховувалися за вами.';
  if (!signed || $('account').hidden) return;
  try {
    const me = await account();
    $('account-text').textContent = `${me.email}: ${STATUSES[me.status]}. Схвалено ${me.approved}, відхилено ${me.rejected}, чекає ${me.pending}.`;
  } catch {
    if (!signedIn()) renderAccount();
  }
}

$('signin').addEventListener('click', signIn);
$('signout').addEventListener('click', async () => {
  await signOut();
  renderAccount();
});
// Перший дотик питає, другий видаляє.
$('forget').addEventListener('click', async () => {
  if ($('forget').textContent !== 'Точно видалити?') {
    $('forget').textContent = 'Точно видалити?';
    return;
  }
  try {
    await forgetAccount();
    // Разом з обліковим записом прибираємо й записане з цього пристрою до входу.
    if (trackChoice() === 'yes') {
      $('track').checked = false;
      await chooseTracking(false);
    }
    renderAccount();
  } catch (error) {
    $('account-text').textContent = error.message;
  }
});

if (sharing) {
  loadConfig().then(renderAccount);
  finishSignIn().then((problem) => {
    if (problem === null) return;
    show(problem ? 'Вхід не вдався' : 'Ви увійшли', problem);
    renderAccount();
    sendWaiting();
    visit();
  });
  // Ділитися людина вирішує сама; свій вибір не доводиться повторювати.
  $('mark-share').checked = localStorage.getItem('trasa247:share') === 'yes';
  $('mark-share').addEventListener('change', (event) => localStorage.setItem('trasa247:share', event.target.checked ? 'yes' : 'no'));
  $('mark-share-row').hidden = false;
  $('shared-hint').hidden = false;
  sendWaiting();
  initTracking();
}

// Згода ділитися місцем із власником: питаємо один раз, змінити можна в меню «Ще».
function initTracking() {
  const render = () => {
    $('consent').hidden = trackChoice() !== null;
    $('track').checked = trackChoice() === 'yes';
    $('track-row').hidden = false;
  };
  const choose = (yes) => {
    chooseTracking(yes);
    render();
  };
  $('consent-yes').addEventListener('click', () => choose(true));
  $('consent-no').addEventListener('click', () => choose(false));
  $('track').addEventListener('change', (event) => choose(event.target.checked));
  render();
  visit();
  // Повернення із фону через пів години рахується як новий візит.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) visit();
  });
}
