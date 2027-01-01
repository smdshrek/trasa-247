// Дорожні знаки: каталог за ПДР, форма «Додати знак» і схвалені знаки на карті.
// Картинки: signs/<номер>.svg, перелік: data/signs.json.
import { haversine } from './geo.js';
import { sharing, loadSigns, sendSign } from './shared.js';
import { t, tt, onLangChange } from './i18n.js';

const $ = (id) => document.getElementById(id);
const SHOW = 'trasa247:signs';
const MIN_ZOOM = 14; // здалеку картинки злиплися б
// Знаки початку й кінця населеного пункту та забудови: на них пишуть назву.
export const PLACE = /^5\.(49|5[0-4])$/;
// м: як далеко від центра пункту зазвичай стоїть його знак: хутір, село, селище, місто.
const REACH = [600, 1200, 2500, 7000];

// Про які знаки попереджати за кермом: небезпеки, пріоритет, заборони руху й швидкість,
// житлова зона, пішохідний перехід, початок і кінець населеного пункту та камера. Стоянки й сервіс мовчать.
const WARN = /^(1\.|2\.[12]$|3\.(1|2[1-5]|27|29|31)(-|$)|5\.(34|38|49|5[0-2]|76)(\.|$))/;

const KIND = { '5.76': 'cam', '1.27': 'rail', '1.28': 'rail' };

// Схвалені знаки біля місця у вигляді, який розуміє alerts.js.
export async function signObjects(position) {
  const [added, names] = await Promise.all([loadSigns(position), catalog()]);
  const titles = new Map(names);
  return added.filter((s) => WARN.test(s.code) && titles.has(s.code)).map((s) => ({
    // Камера й переїзд від водіїв попереджають так само, як з OpenStreetMap.
    ...(KIND[s.code] ? { t: KIND[s.code] } : { t: 'sign', code: s.code, name: s.name, title: titles.get(s.code) }),
    lat: s.lat, lon: s.lon, r: [],
    // Без напрямку попереджаємо з обох боків.
    b: Number.isFinite(s.course) ? [s.course] : null,
    ...(s.code.startsWith('3.29-') && { v: Number(s.code.slice(5)) }),
  }));
}

// Пункт, біля якого найімовірніше стоїть знак, або порожній рядок. places: [lat, lon, назва, розмір].
export function nearestPlace(places, position) {
  let best = '';
  let closest = 2.5; // далі за два з половиною «розміри» вгадувати не варто
  for (const [lat, lon, name, size] of places) {
    if (Math.abs(lat - position.lat) > 0.2 || Math.abs(lon - position.lon) > 0.3) continue;
    const score = haversine(position, { lat, lon }) / REACH[size];
    if (score < closest) [closest, best] = [score, name];
  }
  return best;
}

// Файл читається один раз; після невдачі спробуємо знову.
const once = (file, pick) => {
  let loaded;
  return () => {
    loaded ??= fetch(new URL(`../data/${file}`, import.meta.url))
      .then((response) => {
        if (!response.ok) throw new Error(response.status);
        return response.json();
      })
      .then(pick)
      .catch(() => {
        loaded = undefined;
        return [];
      });
    return loaded;
  };
};
const catalog = once('signs.json', (data) => data.signs);
const settlements = once('settlements.json', (data) => data.places);

export const suggestPlace = async (position) => nearestPlace(await settlements(), position);

// Таблички з назвою: у картинках там зразок («Одеса»), тому малюємо самі з тією назвою, що ввели.
const PLATE = /^5\.(49|5[0-2])$/;

// Зсуває значок праворуч від дороги за напрямком знака: dx, dy у пікселях.
function aside(element, course, by) {
  if (Number.isFinite(course)) {
    element.style.setProperty('--dx', `${Math.round(Math.cos((course * Math.PI) / 180) * by)}px`);
    element.style.setProperty('--dy', `${Math.round(Math.sin((course * Math.PI) / 180) * Math.min(by, 22))}px`);
  }
  return element;
}

export const picture = (code, name = '') => {
  if (PLATE.test(code)) {
    const plate = document.createElement('span');
    const blue = code === '5.51' || code === '5.52';
    const end = code === '5.50' || code === '5.52';
    plate.className = `town-plate${blue ? ' town-plate-blue' : ''}${end ? ' town-plate-end' : ''}`;
    plate.textContent = name || t('sign.sample');
    return plate;
  }
  const image = document.createElement('img');
  image.src = new URL(`../signs/${code}.svg`, import.meta.url);
  image.alt = '';
  image.loading = 'lazy';
  return image;
};

// Повертає pick(position): true, якщо дотик по карті призначався формі додавання.
export function initSigns({ map, marks, setSheet, result }) {
  map.createPane('signs').style.zIndex = 595;
  const layer = L.layerGroup().addTo(map);
  let drawId = 0;
  let drawn = '';
  const wanted = () => localStorage.getItem(SHOW) !== 'off';
  const title = async (code) => (await catalog()).find(([c]) => c === code)?.[1] ?? '';

  async function draw() {
    const id = ++drawId;
    const clear = () => {
      drawn = '';
      layer.clearLayers();
    };
    if (!wanted() || map.getZoom() < MIN_ZOOM) return void clear();
    const center = map.getCenter();
    const added = await loadSigns({ lat: center.lat, lon: center.lng });
    const names = new Map(await catalog());
    if (id !== drawId) return;
    const view = map.getBounds().pad(0.2);
    const inside = added.filter((s) => view.contains([s.lat, s.lon]));
    // Відкритий підпис не закриваємо, коли малювати нема чого нового.
    const key = inside.map((s) => `${s.code},${s.lat},${s.lon}`).join(';');
    if (key === drawn) return;
    drawn = key;
    layer.clearLayers();
    for (const sign of inside) {
      const text = document.createElement('span');
      text.textContent = [sign.code, names.get(sign.code), sign.name].filter(Boolean).join(' · ');
      L.marker([sign.lat, sign.lon], {
        pane: 'signs',
        icon: PLATE.test(sign.code)
          ? L.divIcon({ html: aside(picture(sign.code, sign.name), sign.course, 55), className: 'road-plate', iconSize: [0, 0] })
          : L.divIcon({ html: aside(picture(sign.code), sign.course, 18), className: 'road-sign', iconSize: [30, 30] }),
        keyboard: false,
        bubblingMouseEvents: false,
      }).bindPopup(text, { autoPan: false }).addTo(layer);
    }
  }

  map.on('moveend', draw);
  onLangChange(() => {
    drawn = '';
    draw();
  });
  $('signs-show').checked = wanted();
  $('signs-show').addEventListener('change', () => {
    localStorage.setItem(SHOW, $('signs-show').checked ? 'on' : 'off');
    draw();
  });
  draw();

  // Додавання: спершу знак із каталогу, потім місце дотиком по карті або GPS.
  let adding = false;
  let code = null;
  let place = null;
  let addId = 0;
  let suggested = ''; // назва, яку підставили самі: набрану людиною не замінюємо

  function close() {
    if (!adding) return;
    adding = false;
    addId++;
    code = place = null;
    $('sign-form').hidden = true;
    marks.clearLayers();
  }

  let onPick = null; // хто чекає на вибір замість форми на карті

  async function showCatalog() {
    const group = $('sign-group').value;
    const query = $('sign-search').value.trim().toLowerCase();
    const found = (await catalog()).filter(([c, name]) =>
      query ? c.startsWith(query) || name.toLowerCase().includes(query) : c[0] === group);
    $('sign-grid').replaceChildren(...found.map(([c, name]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outline';
      button.title = `${c} ${name}`;
      button.setAttribute('aria-label', button.title);
      const number = document.createElement('span');
      number.textContent = c;
      button.append(picture(c), number);
      button.addEventListener('click', () => {
        const waiting = onPick;
        if (!waiting) return void choose(c, name);
        $('sign-dialog').close();
        waiting(c);
      });
      return button;
    }));
    $('sign-empty').hidden = found.length > 0;
  }

  async function choose(chosen, name) {
    $('sign-dialog').close();
    if ($('map-mark').getAttribute('aria-pressed') === 'true') $('map-mark').click();
    $('fuel-cancel').click();
    const before = place;
    close();
    adding = true;
    code = chosen;
    suggested = '';
    $('mark').hidden = true;
    $('sign-chosen').replaceChildren(picture(code), document.createTextNode(`${code} ${name}`));
    $('sign-name').value = '';
    $('sign-name-row').hidden = !PLACE.test(code);
    $('sign-course').value = '';
    ready();
    $('sign-form').hidden = false;
    marks.clearLayers();
    setSheet('mid');
    result.show(tt('sign.where'), tt('sign.whereHint'));
    // Інший знак на тому самому місці: вдруге вказувати не треба.
    if (before) setPlace(before);
  }

  // Табличка у формі показує ту назву, яка піде на карту.
  const preview = () => PLATE.test(code) && $('sign-chosen').firstChild.replaceWith(picture(code, $('sign-name').value.trim()));
  $('sign-name').addEventListener('input', preview);

  // Надіслати можна, коли є і місце, і напрямок.
  const ready = () => {
    $('sign-save').disabled = !place || !$('sign-course').value;
    $('sign-pair').hidden = !/^5\.(49|5[0-4]|3[4-7])$/.test(code) || ['', 'any'].includes($('sign-course').value);
  };
  $('sign-course').addEventListener('change', ready);

  async function setPlace(position) {
    place = position;
    marks.clearLayers();
    result.pin(position, t('sign.new'), true);
    ready();
    result.show(tt('sign.placed'), tt('sign.placedHint'));
    if (!PLACE.test(code)) return;
    const id = addId;
    const name = nearestPlace(await settlements(), position);
    if (id !== addId || place !== position || $('sign-name').value !== suggested) return;
    $('sign-name').value = suggested = name;
    preview();
  }

  function pick(position) {
    if (!adding) return false;
    // Здалеку пальцем у потрібне місце не влучити, тому спершу наближаємо.
    if (map.getZoom() < 15) {
      map.setView([position.lat, position.lon], 16);
      result.show(tt('mark.zoomed'), tt('sign.tapExactly'));
    } else setPlace(position);
    return true;
  }

  $('sign-add').hidden = !sharing;
  $('sign-add').addEventListener('click', () => {
    $('more').close();
    close();
    onPick = null;
    showCatalog();
    $('sign-dialog').showModal();
  });
  $('sign-group').addEventListener('change', () => {
    $('sign-search').value = '';
    showCatalog();
  });
  $('sign-search').addEventListener('input', showCatalog);
  $('sign-dialog-close').addEventListener('click', () => $('sign-dialog').close());
  $('sign-change').addEventListener('click', () => $('sign-dialog').showModal());

  $('sign-here').addEventListener('click', () => {
    if (!navigator.geolocation) return void result.show(tt('common.noGeo'), tt('sign.whereHint'));
    const id = addId;
    result.show(tt('common.finding'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (id !== addId || !adding) return;
        const accuracy = Math.round(coords.accuracy);
        if (accuracy > 50) return void result.show(tt('mark.gpsRough'), tt('mark.gpsRoughWait', { m: accuracy }));
        const position = { lat: coords.latitude, lon: coords.longitude };
        map.setView([position.lat, position.lon], 17);
        // Під час руху телефон сам знає, куди їдуть.
        if (Number.isFinite(coords.heading) && coords.speed >= 3) $('sign-course').value = String((Math.round(coords.heading / 45) % 8) * 45);
        setPlace(position);
      },
      () => id === addId && adding && result.show(tt('common.noFix'), tt('sign.whereHint')),
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
    );
  });

  $('sign-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const chosen = $('sign-course').value;
    if (!place || !chosen) return;
    const id = addId;
    $('sign-save').disabled = true;
    result.show(tt('common.sending'));
    const name = PLACE.test(code) ? $('sign-name').value.trim() : '';
    const outcome = await sendSign(place, code, name, chosen === 'any' ? null : Number(chosen));
    if (id !== addId) return;
    if (outcome === 'sent' || outcome === 'known') {
      close();
      drawn = '';
      return void result.show(tt(outcome === 'sent' ? 'sign.sent' : 'sign.known'), tt(outcome === 'sent' ? 'sign.sentHint' : 'sign.knownHint'));
    }
    // Невдале лишається у формі, щоб не вибирати вдруге.
    ready();
    result.show(tt('common.failed'), tt({ limit: 'sign.limit', blocked: 'sign.blocked' }[outcome] ?? 'sign.failed'));
  });

  $('sign-cancel').addEventListener('click', () => {
    close();
    $('result').hidden = true;
  });
  // Інша дія з панелі скасовує додавання.
  for (const other of ['map-mark', 'at-post', 'locate', 'drive', 'fuel-add']) $(other).addEventListener('click', close);
  $('search').addEventListener('submit', close);

  // Каталог для режиму водіння: вибраний номер отримує onChoose.
  function catalogue(onChoose) {
    onPick = onChoose;
    showCatalog();
    $('sign-dialog').showModal();
  }

  return { pick, close, catalogue };
}
