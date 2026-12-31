// Автозаправки на карті: з OpenStreetMap (data/fuel.json) і додані людьми (спільна база),
// а також форма «Додати заправку».
import { haversine } from './geo.js';
import { sharing, loadFuel, sendFuel } from './shared.js';
import { t, tt, onLangChange } from './i18n.js';
import { KINDS } from './objects.js';

const $ = (id) => document.getElementById(id);
const SHOW = 'trasa247:fuel';
const MIN_ZOOM = 10; // здалеку тисячі позначок закрили б карту
const SAME = 100; // м: ближче це та сама заправка

// Файл читається один раз; після невдачі спробуємо знову.
let stations;
const osmStations = () => {
  stations ??= fetch(new URL('../data/fuel.json', import.meta.url))
    .then((response) => {
      if (!response.ok) throw new Error(response.status);
      return response.json();
    })
    .then((data) => data.stations.map(([lat, lon, name]) => ({ lat, lon, name })))
    .catch(() => {
      stations = undefined;
      return [];
    });
  return stations;
};

// Додані людьми, яких ще немає в OpenStreetMap.
export const extra = (own, added) => added.filter((a) => !own.some((s) => haversine(s, a) < SAME));

// Заправки біля місця для попереджень за кермом. Вимкнені в меню не попереджають.
export async function fuelObjects(position) {
  if (localStorage.getItem(SHOW) === 'off') return [];
  const [own, added] = await Promise.all([osmStations(), loadFuel(position)]);
  return [...own, ...extra(own, added)]
    .filter((s) => Math.abs(s.lat - position.lat) < 0.1 && Math.abs(s.lon - position.lon) < 0.15)
    .map(({ lat, lon, name }) => ({ t: 'fuel', lat, lon, name, b: null, r: [] }));
}

// Повертає pick(position): true, якщо дотик по карті призначався формі додавання.
export function initFuel({ map, marks, setSheet, result }) {
  map.createPane('fuel').style.zIndex = 350;
  const layer = L.layerGroup().addTo(map);
  let drawId = 0;
  let drawn = '';

  const wanted = () => localStorage.getItem(SHOW) !== 'off';

  function popup(name) {
    const node = document.createElement('span');
    node.textContent = name || t('fuel.unnamed');
    return node;
  }

  async function draw() {
    const id = ++drawId;
    if (!wanted() || map.getZoom() < MIN_ZOOM) {
      drawn = '';
      return void layer.clearLayers();
    }
    const view = map.getBounds().pad(0.2);
    const center = map.getCenter();
    const paint = (list) => {
      const inside = list.filter((s) => view.contains([s.lat, s.lon]));
      // Відкритий підпис не закриваємо, коли малювати нема чого нового.
      // Здалеку значки дрібніші, щоб не закрити карту.
      const size = map.getZoom() < 12 ? 16 : 24;
      const key = size + inside.map((s) => `${s.lat},${s.lon}`).join(';');
      if (key === drawn) return;
      drawn = key;
      layer.clearLayers();
      for (const s of inside) {
        L.marker([s.lat, s.lon], {
          pane: 'fuel', keyboard: false,
          icon: L.divIcon({ html: KINDS.fuel.svg, className: 'sign sign-fuel', iconSize: [size, size] }),
          // Дотик по заправці показує її назву, а не кілометр під нею.
          bubblingMouseEvents: false,
        }).bindPopup(popup(s.name), { autoPan: false }).addTo(layer);
      }
    };
    const own = await osmStations();
    if (id !== drawId) return;
    paint(own);
    const added = await loadFuel({ lat: center.lat, lon: center.lng });
    if (id === drawId && added.length) paint([...own, ...extra(own, added)]);
  }

  map.on('moveend', draw);
  onLangChange(() => {
    drawn = '';
    draw();
  });
  $('fuel-show').checked = wanted();
  $('fuel-show').addEventListener('change', () => {
    localStorage.setItem(SHOW, $('fuel-show').checked ? 'on' : 'off');
    draw();
  });
  draw();

  // Додавання: місце дотиком по карті або GPS, назва за бажанням.
  let adding = false;
  let place = null;
  let addId = 0;

  function close() {
    if (!adding) return;
    adding = false;
    addId++;
    place = null;
    $('fuel-form').hidden = true;
    marks.clearLayers();
  }

  function choose(position) {
    place = position;
    marks.clearLayers();
    result.pin(position, t('fuel.new'), true);
    $('fuel-save').disabled = false;
    result.show(tt('fuel.placed'), tt('fuel.placedHint'));
  }

  function pick(position) {
    if (!adding) return false;
    // Здалеку пальцем у потрібне місце не влучити, тому спершу наближаємо.
    if (map.getZoom() < 13) {
      map.setView([position.lat, position.lon], 14);
      result.show(tt('mark.zoomed'), tt('fuel.tapExactly'));
    } else choose(position);
    return true;
  }

  $('fuel-add').hidden = !sharing;
  $('fuel-add').addEventListener('click', () => {
    $('more').close();
    if ($('map-mark').getAttribute('aria-pressed') === 'true') $('map-mark').click();
    close();
    adding = true;
    // Свої позначки видно лише зі шаром заправок: щоб не додати ту, що вже є.
    $('fuel-show').checked = true;
    localStorage.setItem(SHOW, 'on');
    draw();
    $('mark').hidden = true;
    $('fuel-name').value = '';
    $('fuel-save').disabled = true;
    $('fuel-form').hidden = false;
    marks.clearLayers();
    setSheet('mid');
    result.show(tt('fuel.where'), tt('fuel.whereHint'));
  });

  $('fuel-here').addEventListener('click', () => {
    if (!navigator.geolocation) return void result.show(tt('common.noGeo'), tt('fuel.whereHint'));
    const id = addId;
    result.show(tt('common.finding'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (id !== addId || !adding) return;
        const accuracy = Math.round(coords.accuracy);
        if (accuracy > 50) return void result.show(tt('mark.gpsRough'), tt('mark.gpsRoughWait', { m: accuracy }));
        const position = { lat: coords.latitude, lon: coords.longitude };
        map.setView([position.lat, position.lon], 16);
        choose(position);
      },
      () => id === addId && adding && result.show(tt('common.noFix'), tt('fuel.whereHint')),
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
    );
  });

  $('fuel-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!place) return;
    const id = addId;
    if ((await osmStations()).some((s) => haversine(s, place) < SAME)) {
      if (id !== addId) return;
      close();
      return void result.show(tt('fuel.known'), tt('fuel.knownHint'));
    }
    if (id !== addId) return;
    $('fuel-save').disabled = true;
    result.show(tt('common.sending'));
    const outcome = await sendFuel(place, $('fuel-name').value.trim());
    if (id !== addId) return;
    drawn = '';
    if (outcome === 'sent' || outcome === 'known') {
      close();
      return void result.show(tt(outcome === 'sent' ? 'fuel.sent' : 'fuel.known'), tt(outcome === 'sent' ? 'fuel.sentHint' : 'fuel.knownHint'));
    }
    // Невдале лишається у формі, щоб не набирати вдруге.
    $('fuel-save').disabled = false;
    result.show(tt('common.failed'), tt({ limit: 'fuel.limit', blocked: 'fuel.blocked' }[outcome] ?? 'fuel.failed'));
  });

  $('fuel-cancel').addEventListener('click', () => {
    close();
    $('result').hidden = true;
  });
  // Інша дія з панелі скасовує додавання.
  for (const other of ['map-mark', 'at-post', 'locate', 'drive']) $(other).addEventListener('click', close);
  $('search').addEventListener('submit', close);

  return { pick, close };
}
