// Пошук за трасою й кілометром, вибір траси зі списку й посилання на кілометр чи трасу.
import { buildGraph, pointBetween, fillSection, haversine } from './geo.js';
import { loadKm, config } from './shared.js';
import { normalizeRef, roadAround, roadLines, roadCatalog, searchRoads, postsOnRoad, readKmHash, readRoadHash } from './data.js';
import { roadGraph } from './estimate.js';
import { sourceOf } from './result.js';

const $ = (id) => document.getElementById(id);

// Вибір траси зі списку: пошук за номером (а з назвами й за назвою).
const describe = ({ posts, from, to }) =>
  posts ? `стовпчиків: ${posts}, ${from === to ? from : `${from}–${to}`} км` : 'стовпчиків ще немає';

// setSheet потрібен, щоб підняти панель над клавіатурою.
export function attachPicker(input, list, setSheet, onPick) {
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

// result: відповідь у панелі, section: стовпчики траси на карті.
export function initSearch({ map, setSheet, result, section }) {
  const { show, pin, run, showPost, offerReport, offerLink } = result;
  const { showRibbon } = section;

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

  $('search').addEventListener('submit', (event) => {
    event.preventDefault();
    const ref = normalizeRef($('road').value);
    const km = parseFloat($('km').value.replace(',', '.'));
    if (!ref) return show('Незрозумілий номер траси', 'Приклади: М-06, Н-11, Т-10-12.');
    if (!(km >= 0)) return show('Вкажіть кілометр', 'Наприклад: 120 або 120,5.');
    findKm(ref, km);
  });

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

  attachPicker($('road'), $('road-list'), setSheet, showRoad);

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

  return { findKm, showRoad, openLinked };
}
