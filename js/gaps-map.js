// Карта «де бракує стовпчиків»: кольорові ділянки трас і список, де записи найпотрібніші.
// Рахується на пристрої з тих самих даних, що й кілометр, тому працює й без зв'язку.
import { gapRoads } from './data.js';
import { roadGaps, roadLength } from './gaps.js';
import { readSaved } from './field.js';
import { sharedCount, loadNear } from './shared.js';
import { t, onLangChange } from './i18n.js';

const $ = (id) => document.getElementById(id);
const STYLES = { covered: ['#2e7d32', 3], far: ['#ef6c00', 5], none: ['#c62828', 4] };
const ROWS = 12;
// Здалеку лише головні траси, як і на власній карті доріг: інакше лінії зливаються.
const lettersAt = (zoom) => (zoom >= 9 ? 'МНРТ' : zoom >= 7 ? 'МНР' : 'МН');

export function initGaps({ map, setSheet, result, section }) {
  const layer = L.layerGroup();
  const canvas = L.canvas({ padding: 0.3 });
  const done = new Map(); // порахована траса, доки на ній не змінилися стовпчики
  let roads = null; // null: карта прогалин вимкнена
  let counted = ''; // за якими стовпчиками пораховано
  let drawn = '';
  let chosen = null; // траса, якої торкнулися в списку
  let run = 0;

  const signature = () => `${readSaved().length}/${sharedCount()}`;

  function measure({ ref, name, lines, posts, length }) {
    const key = posts.map((p) => `${p.km}:${p.lat}:${p.lon}`).join();
    const before = done.get(ref);
    if (before?.key === key) return before;
    const total = before?.length ?? length ?? roadLength(lines);
    const gaps = roadGaps(lines, posts, total);
    const boxes = [...gaps.parts.none, ...gaps.parts.far].map((line) => L.latLngBounds(line.map((p) => [p.lat, p.lon])));
    const road = { ref, name, key, length: total, ...gaps, boxes };
    done.set(ref, road);
    return road;
  }

  async function count() {
    const id = ++run;
    const now = signature();
    const list = await gapRoads();
    // Розрахунок займає мить, на слабкому телефоні й довше: спершу даємо показати «Рахую».
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (id !== run) return false;
    roads = list.map(measure).sort((a, b) => b.km - a.km);
    counted = now;
    drawn = '';
    return true;
  }

  function draw() {
    const letters = lettersAt(map.getZoom());
    const now = `${letters}/${chosen}`;
    if (drawn === now) return;
    drawn = now;
    layer.clearLayers();
    // Жовта облямівка під вибраною трасою.
    const picked = roads.find((r) => r.ref === chosen);
    if (picked) L.polyline([...picked.parts.none, ...picked.parts.far].map((line) => line.map((p) => [p.lat, p.lon])), { color: '#ffcc00', weight: 13, renderer: canvas, interactive: false }).addTo(layer);
    for (const [kind, [color, weight]] of Object.entries(STYLES)) {
      const lines = roads.filter((r) => letters.includes(r.ref[0])).flatMap((r) => r.parts[kind]);
      if (!lines.length) continue;
      L.polyline(lines.map((line) => line.map((p) => [p.lat, p.lon])), { color, weight, opacity: 0.85, renderer: canvas, interactive: false }).addTo(layer);
    }
  }

  function about({ posts, span }) {
    if (posts < 2) return t(posts ? 'gaps.one' : 'gaps.zero');
    if (!span) return t('gaps.sparse');
    if (span.low === null) return t('gaps.before', { km: span.high });
    if (span.high === null) return t('gaps.after', { km: span.low });
    return t('gaps.between', { low: span.low, high: span.high });
  }

  function row(road) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stacked';
    if (road.ref === chosen) button.setAttribute('aria-current', 'true');
    const title = document.createElement('strong');
    title.textContent = t('gaps.row', { ref: road.ref, km: Math.round(road.km) });
    const note = document.createElement('span');
    note.textContent = [about(road), road.name].filter(Boolean).join(' · ');
    button.append(title, note);
    button.addEventListener('click', () => open(road.ref));
    item.append(button);
    return item;
  }

  // Список лише про ту частину карти, яку видно: так прогалини біля себе знаходять без геолокації.
  function list() {
    const letters = lettersAt(map.getZoom());
    const view = map.getBounds();
    const here = roads.filter((r) => letters.includes(r.ref[0]) && r.km >= 1 && r.boxes.some((box) => view.intersects(box)));
    // Вибрана перша, щоб не загубилася в довгому списку.
    here.sort((a, b) => Number(b.ref === chosen) - Number(a.ref === chosen));
    $('gaps-list').replaceChildren(...here.slice(0, ROWS).map(row));
    $('gaps-list').scrollTop = 0;
    $('gaps-list').hidden = !here.length;
    const more = letters.length < 4 ? ` ${t('gaps.zoomIn')}` : '';
    $('gaps-note').textContent = (here.length ? t('gaps.inView', { n: here.length }) : t('gaps.none')) + more;
  }

  async function refresh() {
    if (!roads) return;
    // Щойно записаний чи отриманий стовпчик міг закрити прогалину.
    if (counted !== signature() && !(await count())) return;
    if (!roads) return;
    draw();
    list();
  }

  async function open(ref) {
    const road = roads.find((r) => r.ref === ref);
    chosen = ref;
    const box = L.latLngBounds(road.focus.map((p) => [p.lat, p.lon]));
    map.fitBounds(box, { padding: [30, 30], maxZoom: 13 });
    // Карта могла й не зрушити, тоді moveend не буде.
    draw();
    list();
    // Чужі стовпчики відомі лише там, де ми вже питали сервер: перевіряємо середину прогалини.
    const { lat, lng } = box.getCenter();
    if (await loadNear({ lat, lon: lng }, ref)) await refresh();
  }

  async function show() {
    $('more').close();
    $('result').hidden = true;
    section.hideSection();
    $('gaps').hidden = false;
    $('gaps-list').hidden = true;
    $('gaps-note').textContent = t('gaps.counting');
    setSheet('mid');
    try {
      if (!(await count())) return;
      layer.addTo(map);
      draw();
      list();
    } catch (error) {
      hide();
      result.show(t('common.failed'), error.message);
    }
  }

  function hide() {
    run++;
    roads = chosen = null;
    layer.clearLayers();
    layer.remove();
    $('gaps').hidden = true;
  }

  map.on('moveend', () => refresh().catch(() => {}));
  onLangChange(() => roads && list());
  $('gaps-open').addEventListener('click', show);
  $('gaps-close').addEventListener('click', hide);
}
