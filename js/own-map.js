// Власна карта доріг і збережена офлайн-карта: на випадок, коли зображення карти недоступне.
import { roadsInView } from './data.js';
import { savedMap, mapSize, downloadMap, removeMap, mapLayer } from './offline-map.js';
import { t, tt, onLangChange } from './i18n.js';

const $ = (id) => document.getElementById(id);

// Від другорядних до головних, щоб головні малювалися зверху.
const ROAD_STYLES = [['С', '#9e9e9e', 1], ['О', '#6d6d6d', 1], ['Т', '#1565c0', 1.5], ['Р', '#2e7d32', 2], ['Н', '#e65100', 2.5], ['М', '#c62828', 3]];

// Наші дороги лежать під плитками, тому там, де плитки є, їх не видно.
export function initOwnMap(map, tiles) {
  map.createPane('roads').style.zIndex = 150;
  const ownMap = L.layerGroup().addTo(map);
  const roadCanvas = L.canvas({ pane: 'roads' });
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
    if (!file || offlineLayer) return;
    const layer = await mapLayer(file).catch(() => null);
    // Поки вантажилися бібліотеки, плитки могли повернутися або шар уже додали.
    if (layer && ownMapNeeded && !offlineLayer) offlineLayer = layer.addTo(map);
  }

  function dropOfflineMap() {
    offlineLayer?.remove();
    offlineLayer = null;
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
  // Підписи офлайн-карти тією самою мовою, що й застосунок.
  onLangChange(() => {
    if (!offlineLayer) return;
    dropOfflineMap();
    showOfflineMap();
  });

  return { drawOwnMap, showOfflineMap, dropOfflineMap };
}

// Кнопка офлайн-карти в меню «Ще»: завантажити, а коли вона вже є, видалити.
export function initMapButton({ show, showOfflineMap, dropOfflineMap }) {
  let mapBytes = null;
  async function renderMapButton() {
    const button = $('offline-map');
    const saved = await savedMap().catch(() => null);
    mapBytes = saved ? null : await mapSize();
    button.dataset.saved = saved ? 'yes' : '';
    button.textContent = saved ? t('map.delete') : t('map.download', { mb: Math.round(mapBytes / 1e6) });
    button.hidden = !saved && !mapBytes;
  }

  $('offline-map').addEventListener('click', async () => {
    const button = $('offline-map');
    if (button.dataset.saved) {
      // Перший дотик питає, другий видаляє: щоб не качати знову.
      if (button.dataset.saved !== 'sure') {
        button.dataset.saved = 'sure';
        button.textContent = t('map.deleteSure');
        return;
      }
      await removeMap();
      dropOfflineMap();
      return renderMapButton();
    }
    button.disabled = true;
    try {
      await downloadMap((percent) => {
        button.textContent = t('map.progress', { percent });
      });
      $('more').close();
      show(tt('map.saved'), tt('map.savedText'));
      await renderMapButton();
      showOfflineMap();
    } catch {
      show(tt('map.failed'), tt('map.failedText'));
      await renderMapButton();
    } finally {
      button.disabled = false;
    }
  });

  // Під час завантаження кнопка сама показує відсотки.
  onLangChange(() => $('offline-map').disabled || renderMapButton());
  return renderMapButton;
}
