// «Де я зараз?»: траса й кілометр у місці людини або в точці, якої торкнулися на карті.
import { loadNear } from './shared.js';
import { nearestPost } from './data.js';
import { track } from './visit.js';
import { estimate } from './estimate.js';
import { sourceOf } from './result.js';

const $ = (id) => document.getElementById(id);

// result: відповідь у панелі, section: стовпчики траси на карті.
export function initLocate({ map, setSheet, result, section }) {
  const { show, pin, run, showPost, offerReport, offerLink } = result;
  const { ribbon, hideSection, showRibbon } = section;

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
        if (section.current()?.ref !== ref) hideSection();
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

  return { whereAmI };
}
