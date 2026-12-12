// Режим водіння: кілометр великими цифрами, поки телефон їде, і SOS.
import { buildGraph, locate, haversine, nextPost } from './geo.js';
import { roadAt, surroundings } from './data.js';
import { roll } from './ui.js';

const $ = (id) => document.getElementById(id);

export function initDrive(button) {
  let watch = null;
  let lock = null;
  let timer = null;
  let latest = null;
  let busy = false;
  let here = null; // останнє відоме місце для SOS
  let area = null; // граф доріг навколо, щоб не будувати його щосекунди
  let last = null; // з чим порівнюємо, щоб знати напрямок
  let direction = 0;

  const status = (text) => ($('drive-status').textContent = text);

  function clear(road = '') {
    $('drive-road').textContent = road;
    roll($('drive-km'), '—');
    $('drive-next').textContent = '';
    $('drive-post').setAttribute('hidden', '');
  }

  async function read({ latitude: lat, longitude: lon, accuracy }) {
    const position = { lat, lon };
    here = { ...position, ref: null, km: null, time: Date.now() };
    if (accuracy > 100) {
      clear();
      return status(`Сигнал GPS слабкий: похибка близько ${Math.round(accuracy)} м.`);
    }
    const ref = await roadAt(position);
    if (!ref) {
      clear();
      return status('Поруч немає траси з відомим номером.');
    }
    if (!area || area.ref !== ref || haversine(area.center, position) > 10000) {
      const { ways, posts } = await surroundings(position, ref);
      area = { ref, center: position, graph: buildGraph(ways), posts };
    }
    here.ref = ref;
    const found = locate(area.graph, position, area.posts);
    if (!found) {
      clear(ref);
      return status('Поблизу немає відомих стовпчиків, тому кілометр невідомий.');
    }
    here.km = Math.round(found.km * 10) / 10;
    $('drive-road').textContent = ref;
    roll($('drive-km'), here.km.toFixed(1).replace('.', ','));
    status(found.sure || found.alternative === null ? '' : `Напрямок відліку невідомий: можливо ${found.alternative.toFixed(1)}.`);
    showNext(ref, found.km);
  }

  function showNext(ref, km) {
    if (last?.ref !== ref) {
      last = { ref, km };
      direction = 0;
    } else if (Math.abs(km - last.km) >= 0.03) {
      // Проїхали стовпчик: коротка вібрація, де телефон це вміє.
      if (Math.floor(km) !== Math.floor(last.km)) navigator.vibrate?.(80);
      direction = Math.sign(km - last.km);
      last = { ref, km };
    }
    const next = nextPost(km, direction);
    $('drive-next').textContent = direction
      ? `До стовпчика ${next.post}: ${next.meters} м`
      : `Наступний угору: ${next.post}, за ${next.meters} м`;
    // Стовпчик «наближається»: що менше лишилося, то він ближчий і більший.
    const share = Math.max(0, Math.min(1, 1 - next.meters / 1000)) ** 2;
    $('drive-post').removeAttribute('hidden');
    $('drive-post').setAttribute('transform', `translate(${118 + 62 * share} ${22 + 130 * share}) scale(${0.5 + share})`);
    $('drive-post-km').textContent = next.post;
    $('drive-dash').style.strokeDashoffset = -Math.round(km * 1000);
  }

  // Місця приходять частіше, ніж іноді встигаємо рахувати: беремо лише найсвіжіше.
  async function process() {
    if (busy) return;
    busy = true;
    while (latest) {
      const coords = latest;
      latest = null;
      await read(coords).catch((error) => status(error.message));
    }
    busy = false;
  }

  const keepAwake = async () => {
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
  };
  const onVisible = () => document.visibilityState === 'visible' && keepAwake();

  function start() {
    $('drive-view').hidden = false;
    $('sos-card').hidden = true;
    area = last = here = null;
    clear();
    if (!navigator.geolocation) return status('Геолокація недоступна.');
    status('Шукаю GPS…');
    keepAwake();
    document.addEventListener('visibilitychange', onVisible);
    watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        latest = coords;
        process();
      },
      () => status('Немає доступу до геолокації.'),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 },
    );
    // Старий кілометр не повинен виглядати як теперішній.
    timer = setInterval(() => {
      if (here && Date.now() - here.time > 15000) status('Немає нових даних GPS: кілометр міг змінитися.');
    }, 5000);
    $('drive-exit').focus();
  }

  function stop() {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    lock?.release().catch(() => {});
    watch = lock = latest = null;
    $('drive-view').hidden = true;
  }

  function sosText() {
    if (!here) return 'Місце ще не визначене. Назвіть оператору найближчий населений пункт.';
    const road = here.ref ? `Траса ${here.ref}${here.km === null ? '' : `, ${here.km.toFixed(1)} км`}. ` : '';
    return `${road}Координати: ${here.lat.toFixed(5)}, ${here.lon.toFixed(5)}`;
  }

  button.addEventListener('click', start);
  $('drive-exit').addEventListener('click', stop);
  $('drive-sos').addEventListener('click', () => {
    $('sos-text').textContent = sosText();
    $('sos-share').textContent = navigator.share ? 'Надіслати моє місце' : 'Скопіювати моє місце';
    $('sos-card').hidden = false;
  });
  $('sos-close').addEventListener('click', () => ($('sos-card').hidden = true));
  $('sos-share').addEventListener('click', async () => {
    const text = $('sos-text').textContent;
    if (navigator.share) return void (await navigator.share({ text }).catch(() => {}));
    await navigator.clipboard.writeText(text).then(
      () => ($('sos-share').textContent = 'Скопійовано'),
      () => {},
    );
  });
}
