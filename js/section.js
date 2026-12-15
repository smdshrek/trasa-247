// Стовпчики траси на карті (відомі та розставлені між ними), стрічка траси
// і запам'ятоване місце на карті.
import { haversine } from './geo.js';
import { config } from './shared.js';
import { postsOnRoad } from './data.js';
import { createRibbon } from './ui.js';
import { fillRoad } from './estimate.js';
import { t, tt, onLangChange } from './i18n.js';

const $ = (id) => document.getElementById(id);

// Телефон перезапускає застосунок, щойно той побуває у фоні. Тому запам'ятовуємо трасу
// й місце на карті та повертаємо їх, щоб стовпчики не «зникали».
const VIEW = 'trasa247:view';

// addDetails: дописати до відповіді в панелі (result.js).
export function initSection(map, { addDetails }) {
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

  const section = L.layerGroup().addTo(map);
  // Траса, стовпчики якої зараз на карті: { ref, posts } або null.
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
      const kind = post.own ? 'own' : post.shared ? 'shared' : post.calculated ? (post.guessed ? 'guess' : 'calc') : 'known';
      L.marker([post.lat, post.lon], {
        icon: L.divIcon({ html: label, className: `km km-${kind}`, iconSize: recorded ? [42, 30] : (kind === 'calc' || kind === 'guess') ? [28, 18] : [34, 22] }),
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

  // Стрічка й позначки траси: за відомими стовпчиками, а коли їх менше двох — орієнтовні.
  async function showRibbon(ref, km = null, here = false) {
    await showSection(ref).catch((error) => {
      hideSection();
      // Мовчазна порожня карта нічого не пояснює, тому кажемо, що сталося.
      addDetails(tt('section.drawFailed', { error: error.message }));
    });
    if (km !== null && current?.ref === ref) ribbon.show(km);
    if (current?.ref === ref) ribbon.car(here ? km : null);
  }

  // Малює стовпчики траси й повертає підсумок словами (функцією, як tt з i18n.js).
  async function showSection(ref, { fit = false } = {}) {
    const id = ++sectionId;
    const known = await postsOnRoad(ref);
    // Власник може вимкнути згенеровані стовпчики: тоді лишаються тільки відомі.
    const { posts, gaps, guessed } = config().generated ? await fillRoad(ref, known) : { posts: [], gaps: [], guessed: false };
    if (known.length < 2 && !guessed) {
      if (id === sectionId) hideSection();
      return tt('section.markMore', { n: 2 - known.length, ref });
    }
    if (id !== sectionId) return () => '';
    current = { ref, posts: [...posts.map((p) => ({ ...p, calculated: true, ...(guessed && { guessed }) })), ...known] };
    ribbon.render(ref, current.posts);
    if (fit) {
      // Якщо є власні позначки, показуємо ділянку між ними, а не всю трасу.
      const own = known.filter((p) => p.own).map((p) => p.km);
      const inView = own.length > 1 ? current.posts.filter((p) => p.km >= Math.min(...own) && p.km <= Math.max(...own)) : current.posts;
      map.fitBounds(inView.map((p) => [p.lat, p.lon]), { padding: [30, 30], maxZoom: 14 });
    }
    drawSection();
    rememberView();
    if (!config().generated) return tt('section.known', { n: known.length });
    // Орієнтовна розмітка: числа порахували за довжиною дороги, тож вони можуть розходитися з дійсними.
    if (guessed) return () => `${t('section.guessed', { n: posts.length })} ${t('section.markMore', { n: 2 - known.length, ref })}`;
    return () => {
      const list = gaps.slice(0, 3).map(([low, high]) => t('section.gapPair', { low, high })).join('; ');
      const missing = gaps.length ? ` ${t(gaps.length > 3 ? 'section.gapsMore' : 'section.gaps', { list })}` : '';
      return `${t('section.summary', { generated: posts.length, known: known.length })}${missing}`;
    };
  }

  onLangChange(() => current && ribbon.relabel());

  $('fill').addEventListener('click', () => {
    localStorage.removeItem(VIEW);
    hideSection();
  });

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

  return { ribbon, current: () => current, hideSection, showSection, showRibbon, restoreView };
}
