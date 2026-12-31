// Камери швидкості й залізничні переїзди на карті: з OpenStreetMap (data/objects.json).
const $ = (id) => document.getElementById(id);
const SHOW = 'trasa247:objects';

// zoom: здалеку позначки закрили б карту. Невідомий тип у файлі пропускаємо.
export const KINDS = {
  // zoom: Infinity: заправки малює fuel.js, тут лише для плашки в дорозі.
  fuel: {
    zoom: Infinity,
    name: 'alert.fuel',
    voice: 'voice.fuel',
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V5h9v15M5 11h9M14 9h3l2 2v7h-2v-4h-3"/></svg>',
  },
  cam: {
    zoom: 11,
    name: 'alert.cam',
    voice: 'voice.cam',
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  },
  rail: {
    zoom: 12,
    name: 'alert.rail',
    voice: 'voice.rail',
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>',
  },
};

// Файл читається один раз; після невдачі спробуємо знову.
let loaded;
export const objects = () => {
  loaded ??= fetch(new URL('../data/objects.json', import.meta.url))
    .then((response) => {
      if (!response.ok) throw new Error(response.status);
      return response.json();
    })
    .then((data) => data.objects)
    .catch(() => {
      loaded = undefined;
      return [];
    });
  return loaded;
};

// Один перемикач на значки й попередження.
export const wanted = () => localStorage.getItem(SHOW) !== 'off';

export function initObjects({ map }) {
  // Під стовпчиками: вони головні.
  map.createPane('objects').style.zIndex = 590;
  const layer = L.layerGroup().addTo(map);
  let drawId = 0;

  async function draw() {
    const id = ++drawId;
    const zoom = map.getZoom();
    if (!wanted() || !Object.values(KINDS).some((kind) => zoom >= kind.zoom)) return void layer.clearLayers();
    const list = await objects();
    if (id !== drawId) return;
    const view = map.getBounds().pad(0.2);
    layer.clearLayers();
    for (const { t, lat, lon } of list) {
      const kind = KINDS[t];
      if (!kind || zoom < kind.zoom || !view.contains([lat, lon])) continue;
      L.marker([lat, lon], {
        pane: 'objects',
        icon: L.divIcon({ html: kind.svg, className: `sign sign-${t}`, iconSize: [24, 24] }),
        // Дотик крізь позначку дістається карті.
        interactive: false,
        keyboard: false,
      }).addTo(layer);
    }
  }

  map.on('moveend', draw);
  $('objects-show').checked = wanted();
  $('objects-show').addEventListener('change', () => {
    localStorage.setItem(SHOW, $('objects-show').checked ? 'on' : 'off');
    draw();
  });
  draw();
}
