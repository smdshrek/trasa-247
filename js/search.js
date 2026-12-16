// Пошук за трасою й кілометром, вибір траси зі списку й посилання на кілометр чи трасу.
import { buildGraph, pointBetween, haversine } from './geo.js';
import { loadKm, config } from './shared.js';
import { typedRef, roadAround, roadLines, roadCatalog, searchRoads, searchPlaces, postsOnRoad, readKmHash, readRoadHash } from './data.js';
import { generatedPosts } from './estimate.js';
import { sourceOf } from './result.js';
import { t, tt } from './i18n.js';

const $ = (id) => document.getElementById(id);

// Вибір траси зі списку: пошук за номером (а з назвами й за назвою).
const describe = ({ posts, from, to }) =>
  posts ? t('search.posts', { n: posts, range: from === to ? from : `${from}–${to}` }) : t('search.noPostsYet');

// setSheet потрібен, щоб підняти панель над клавіатурою. onPlace: що робити, коли обрали населений пункт
// (без нього пункти не пропонуються, як у полі траси при позначенні стовпчика).
export function attachPicker(input, list, setSheet, onPick, onPlace) {
  const close = () => {
    list.hidden = true;
  };
  let latest = 0;
  const open = async () => {
    const mine = ++latest;
    const [catalog, places] = await Promise.all([roadCatalog(), onPlace ? searchPlaces(input.value).catch(() => []) : []]);
    // Відповідь на старіший запит не має затирати новішу.
    if (mine !== latest) return;
    const found = searchRoads(catalog, input.value);
    if (document.activeElement !== input) return;
    // Населені пункти першими: людина, що пише «Львів», шукає місто.
    const placeItems = places.map((place) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const name = document.createElement('strong');
      name.textContent = place.name;
      const about = document.createElement('span');
      about.textContent = place.ref ? t('search.placeNear', { ref: place.ref }) : t('search.place');
      button.append(name, about);
      button.addEventListener('click', () => {
        input.value = place.name;
        close();
        input.blur();
        onPlace(place);
      });
      item.append(button);
      return item;
    });
    // Доріг тисячі, тому показуємо перші й просимо уточнити.
    list.replaceChildren(
      ...placeItems,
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
      more.textContent = t('search.more', { n: found.length - 100 });
      list.append(more);
    }
    list.hidden = !found.length && !placeItems.length;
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
    show(tt('search.searching', { ref, km }));
    run(async () => {
      await loadKm(ref, km);
      const posts = await postsOnRoad(ref);
      const done = (point, details, about) => () => {
        setSheet('mid');
        pin(point, t('common.refKm', { ref, km }), true);
        map.setView([point.lat, point.lon], 14);
        show(tt('common.roadKm', { ref, km }), details, point);
        showPost(ref, km);
        showRibbon(ref, km);
        offerReport(ref, about.post, about.source);
        offerLink(ref, km);
      };
      // Згенеровані, а без двох відомих стовпчиків — орієнтовні, від початку траси.
      const made = async () => (config().generated ? (await generatedPosts(ref)).find((p) => Math.abs(p.km - km) <= 0.5) : null);
      const found = (post) => done(post, tt(post.guessed ? 'search.guessed' : 'search.generated', { km: post.km }), { post, source: 'generated' });
      if (!posts.length) {
        const guess = await made();
        return guess ? found(guess) : () => show(tt('common.roadTitle', { ref }), tt('search.noPosts'));
      }
      const sorted = [...posts].sort((a, b) => Math.abs(a.km - km) - Math.abs(b.km - km));
      const nearest = sorted[0];
      const by = nearest.own ? 'search.byOwn' : nearest.shared ? 'search.byShared' : 'search.byOsm';
      if (Math.abs(nearest.km - km) < 0.05) return done(nearest, tt(by), { post: nearest, source: sourceOf(nearest) });

      const lows = sorted.filter((p) => p.km < km).slice(0, 3);
      const highs = sorted.filter((p) => p.km > km).slice(0, 3);
      const pairs = lows
        .flatMap((low) => highs.map((high) => ({ low, high, straight: haversine(low, high) })))
        .filter(({ low, high, straight }) => high.km - low.km <= 40 && straight <= (high.km - low.km) * 1200 + 500);
      for (const { low, high, straight } of pairs) {
        const middle = { lat: (low.lat + high.lat) / 2, lon: (low.lon + high.lon) / 2 };
        const ways = await roadAround(middle, ref, Math.round(straight / 2 + 5000));
        const point = pointBetween(buildGraph(ways), low, high, km);
        if (point) return done(point, tt('search.between', { low: low.km, high: high.km }), { post: { km, lat: point.lat, lon: point.lon }, source: 'computed' });
      }
      // За крайніми відомими стовпчиками: беремо найближчий згенерований.
      const guess = await made();
      if (guess) return found(guess);
      return () => {
        pin(nearest, t('common.post', { km: nearest.km }));
        map.setView([nearest.lat, nearest.lon], 12);
        show(tt('search.notExact', { ref, km }), tt('search.nearest', { km: nearest.km }));
      };
    });
  }

  $('search').addEventListener('submit', (event) => {
    event.preventDefault();
    const ref = typedRef($('road').value);
    const km = parseFloat($('km').value.replace(',', '.'));
    if (!ref) return show(tt('common.badRef'), tt('common.refExamples'));
    if (!(km >= 0)) return show(tt('search.askKm'), tt('search.kmExample'));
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
    show(tt('common.roadTitle', { ref: road.ref }), () => [road.name, describe(road)].filter(Boolean).join(' · '));
    showRibbon(road.ref);
    // Поле «км» лежить під стрічкою: підсуваємо його, щоб не шукати.
    $('search').scrollIntoView({ block: 'nearest' });
  }

  // Обраний населений пункт: показуємо його на карті й підказуємо, що далі.
  function showPlace(place) {
    highlight.clearLayers();
    setSheet('mid');
    map.setView([place.lat, place.lon], 13);
    // Стандартна шпилька Leaflet потребує картинок, яких у застосунку немає, тож малюємо коло.
    L.circleMarker([place.lat, place.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#c62828', fillOpacity: 1, interactive: false }).addTo(highlight);
    show(place.name, place.ref ? tt('search.placeHint', { ref: place.ref }) : tt('search.placeHintPlain'));
  }

  attachPicker($('road'), $('road-list'), setSheet, showRoad, showPlace);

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
          show(tt('common.roadTitle', { ref }), tt('search.unknownRoad'));
        })
        .catch(() => show(tt('common.roadTitle', { ref }), tt('search.listFailed')));
    }
    return true;
  }

  return { findKm, showRoad, openLinked };
}
