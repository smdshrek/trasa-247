// «Де я зараз?»: траса й кілометр у місці людини або в точці, якої торкнулися на карті.
import { loadNear } from './shared.js';
import { addressAt } from './geocode.js';
import { nearestPost } from './data.js';
import { track } from './visit.js';
import { estimate } from './estimate.js';
import { sourceOf, approxOf } from './result.js';
import { t, tt } from './i18n.js';

const $ = (id) => document.getElementById(id);

// Адреса словами. Номер найближчого будинку завжди з відстанню: людина може стояти на дорозі навпроти нього.
function addressText({ address, nearest, exact }) {
  if (!nearest) return tt('locate.address', { address });
  return tt(exact ? 'locate.addressNear' : 'locate.addressOther', { address, house: nearest.title, meters: nearest.meters });
}

// result: відповідь у панелі, section: стовпчики траси на карті.
export function initLocate({ map, setSheet, result, section }) {
  const { pin, run, showPost, offerReport, offerLink, addDetails } = result;
  const { ribbon, hideSection, showRibbon } = section;

  // Номер останнього показу: щоб дописати адресу до відповіді про це місце, а не до наступної.
  let lastShown = 0;
  const show = (...args) => (lastShown = result.show(...args));

  // gps: є лише коли position це справжнє місце людини, а не дотик по карті.
  function whereAmI(position, gps) {
    show(tt('locate.searching'));
    // Адресу питаємо одразу, паралельно з розрахунком траси, і дописуємо, коли відповідь уже показана.
    const address = addressAt(position);
    const withAddress = (apply) => () => {
      apply();
      const id = lastShown;
      address.then((place) => place && addDetails(addressText(place), id));
    };
    run(async () => {
      const { ref, found } = await estimate(position);
      if (gps) track({ ...position, ref, km: found?.km ?? null, accuracy: gps.accuracy, mode: 'locate' });
      if (!ref) {
        await loadNear(position);
        // Далекий стовпчик іншої дороги лише збиває з пантелику, надто в місті.
        const apply = offRoad(position, await nearestPost(position, 500));
        return withAddress(() => {
          // Стрічка попередньої траси тут уже не про це місце. Після дотику по карті
          // позначки лишаємо: людина могла просто не влучити в дорогу.
          if (gps) hideSection();
          else ribbon.car(null);
          apply();
        });
      }
      return withAddress(() => {
        // Стрічка іншої траси не повинна стояти під відповіддю про цю.
        if (section.current()?.ref !== ref) hideSection();
        setSheet('mid');
        map.setView([position.lat, position.lon], 14);
        pin(position, t('common.you'), true);
        if (!found) {
          show(tt('common.roadTitle', { ref }), tt('locate.noPosts'), position);
          return;
        }
        pin(found.post, t('common.post', { km: found.post.km }));
        const distance = (found.meters / 1000).toFixed(1);
        const km = found.km.toFixed(1);
        const alt = found.alternative?.toFixed(1) ?? null;
        if (found.sure) {
          const nearest = found.post.guessed ? 'locate.nearestGuessed' : found.post.calculated ? 'locate.nearestGenerated' : 'locate.nearestKnown';
          show(tt('locate.aboutTitle', { ref, km }), tt(nearest, { km: found.post.km, distance }), position);
        } else {
          const title = alt === null ? tt('common.roadKm', { ref, km }) : tt('locate.orTitle', { ref, km, alt });
          show(title, tt('locate.onlyOne', { km: found.post.km, distance }), position);
        }
        const other = !found.sure && alt !== null ? tt('locate.orNote', { alt }) : '';
        showPost(ref, found.km, other, approxOf(found.post));
        offerReport(ref, found.post, sourceOf(found.post));
        if (found.sure) offerLink(ref, found.km);
        showRibbon(ref, found.km, true);
      });
    });
  }

  // Поруч немає траси, для якої є дані: називаємо найближчий стовпчик по прямій.
  function offRoad(position, post) {
    return () => {
      setSheet('mid');
      map.setView([position.lat, position.lon], 14);
      pin(position, t('common.you'), true);
      if (!post) return show(tt('locate.offRoad'), tt('locate.noRoad'), position);
      pin(post, t('common.refKm', { ref: post.ref, km: post.km }));
      show(tt('locate.nearPost', { ref: post.ref, km: post.km, distance: (post.meters / 1000).toFixed(1) }), tt('locate.otherRoad'), position);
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
    // Після зміни мови їх перекладе applyStatic, як і решту сторінки.
    button.title = t('locate.button');
    button.dataset.i18nTitle = 'locate.button';
    button.setAttribute('aria-label', t('locate.mapButton'));
    button.dataset.i18nAriaLabel = 'locate.mapButton';
    button.append($('locate').querySelector('svg').cloneNode(true));
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.on(button, 'click', () => $('locate').click());
    return box;
  };
  locateControl.addTo(map);

  $('locate').addEventListener('click', () => {
    if (!navigator.geolocation) return show(tt('common.noGeo'), tt('locate.tapMap'));
    show(tt('common.finding'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        showMe(coords);
        // Крапку видно одразу, доки шукається траса.
        map.setView([coords.latitude, coords.longitude], 14);
        whereAmI({ lat: coords.latitude, lon: coords.longitude }, coords);
      },
      (error) => (error.code === error.PERMISSION_DENIED
        ? show(tt('common.noGeoAccess'), tt('locate.allow'))
        : show(tt('common.noFix'), tt('locate.retry'))),
      { enableHighAccuracy: true, timeout: 30000 },
    );
  });

  return { whereAmI };
}
