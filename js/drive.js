// Режим водіння: кілометр великими цифрами, поки телефон їде, і SOS.
// Демонстрація показує той самий екран на вигаданій поїздці по М-06.
import { buildGraph, locateWith, haversine, nextPost } from './geo.js';
import { roadsAt, surroundings, mapUrl } from './data.js';
import { loadNear, sharedCount, sharing } from './shared.js';
import { roll } from './ui.js';
import { createVoice, spokenRef, passedPost } from './voice.js';
import { track } from './visit.js';

const $ = (id) => document.getElementById(id);

// posts.check перевіряє число за сусідніми стовпчиками, posts.keep зберігає запис,
// posts.fill дає згенеровані стовпчики траси.
export function initDrive(button, posts) {
  let watch = null;
  let lock = null;
  let timer = null;
  let latest = null;
  let busy = false;
  let here = null; // останнє відоме місце для SOS
  let area = null; // граф доріг навколо, щоб не будувати його щосекунди
  let last = null; // з чим порівнюємо, щоб знати напрямок
  let direction = 0;
  let speed = 0; // м/с
  let fix = null; // попереднє місце, щоб порахувати швидкість самим
  let shown = null; // кілометр, який зараз на екрані, і коли його отримали
  let demoStart = null;
  let frame = null;
  let chosen = null; // траса, яку водій сам вибрав серед тих, що тут поруч
  let listed = ''; // які траси вже є на кнопках
  let lastCoords = null; // щоб перерахувати одразу після вибору
  const voice = createVoice();
  let said = null; // стовпчик, який уже озвучили: GPS може «тремтіти» на межі
  let spot = null; // останнє опрацьоване місце: з нього записують стовпчик
  let marked = null; // де й коли натиснули «Записати стовпчик»
  let noteTimer = null;
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Стовпчики через 100 м обабіч дороги.
  const poles = Array.from({ length: 12 }, () => {
    const pole = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    pole.setAttribute('class', 'pole');
    $('drive-poles').append(pole);
    return pole;
  });

  // Дорога в перспективі. metres: пройдений шлях за кілометражем траси, way: куди їдемо.
  function drawRoad(metres, way, step = 1.5) {
    const travel = way * metres;
    $('drive-dash').style.strokeDashoffset = -(((travel * step) % 30) + 30) % 30;
    const passed = ((travel % 100) + 100) % 100;
    poles.forEach((pole, i) => {
      const ahead = Math.floor(i / 2) * 100 + 100 - passed;
      const share = (1 - ahead / 700) ** 3;
      const side = i % 2 ? 1 : -1;
      const height = 3 + 22 * share;
      pole.setAttribute('x', 100 + side * (16 + 86 * share) - 1 - share * 2);
      pole.setAttribute('y', 4 + 172 * share - height);
      pole.setAttribute('width', 2 + share * 3);
      pole.setAttribute('height', height);
    });
    const km = metres / 1000;
    const next = nextPost(km, way);
    const share = Math.max(0, Math.min(1, 1 - Math.abs(next.post - km))) ** 2;
    $('drive-post').removeAttribute('hidden');
    $('drive-post').setAttribute('transform', `translate(${118 + 62 * share} ${22 + 130 * share}) scale(${0.5 + share})`);
    $('drive-post-km').textContent = next.post;
  }

  // Між показами GPS дорога рухається далі зі швидкістю авто (цифри лишаються виміряними).
  function animate(now) {
    if (demoStart !== null) demoTick(now);
    else if (shown && speed > 1 && !calm()) {
      const seconds = Math.min((Date.now() - shown.time) / 1000, 2);
      drawRoad(shown.km * 1000 + (direction || 1) * speed * seconds, direction || 1);
    }
    frame = requestAnimationFrame(animate);
  }

  // Вигадана поїздка: 771–776 км, пришвидшено, щоб усе було видно за пів хвилини.
  function demoTick(now) {
    demoStart ??= now;
    const km = 771 + ((now - demoStart) / 1000 * 0.12) % 5;
    const tenths = Math.floor(km * 10) / 10;
    const post = shown && km > shown.km ? passedPost(shown.km, km) : null;
    if (post !== null) {
      navigator.vibrate?.(80);
      voice.say(`Кілометр ${post}`);
    }
    shown = { km, time: Date.now() };
    $('drive-km').classList.remove('empty');
    roll($('drive-km'), tenths.toFixed(1).replace('.', ','));
    const next = nextPost(km, 1);
    $('drive-next').textContent = `До стовпчика ${next.post}: ${next.meters} м`;
    drawRoad(km * 1000, 1, 0.25);
  }

  const status = (text) => ($('drive-status').textContent = text);

  function km(text) {
    $('drive-km').classList.toggle('empty', !/\d/.test(text));
    roll($('drive-km'), text);
  }

  function clear(road = '') {
    shown = null;
    $('drive-road').textContent = road;
    km('···');
    $('drive-next').textContent = '';
    $('drive-post').setAttribute('hidden', '');
  }

  // Інші траси в цьому місці: дрібніші кнопки, натиск перемикає на вибрану.
  function showOthers(refs) {
    // Ті самі кнопки не перемальовуємо, щоб вони не зникали з-під пальця.
    if (refs.join() === listed) return;
    listed = refs.join();
    const label = document.createElement('span');
    label.textContent = 'Також тут:';
    const buttons = refs.map((ref) => {
      const other = document.createElement('button');
      other.type = 'button';
      other.textContent = ref;
      other.addEventListener('click', () => {
        chosen = ref;
        latest ??= lastCoords;
        process();
      });
      return other;
    });
    $('drive-others').replaceChildren(...(refs.length ? [label, ...buttons] : []));
  }

  async function read({ latitude: lat, longitude: lon, accuracy, speed: reported, time }) {
    const position = { lat, lon };
    const now = Date.now();
    speed = Number.isFinite(reported) ? reported : fix ? haversine(fix, position) / Math.max(1, (now - fix.time) / 1000) : 0;
    fix = { ...position, time: now };
    $('drive-speed').textContent = accuracy > 100 ? '' : `${Math.round(speed * 3.6)} км/год`;
    // Перерахунок після вибору траси не робить старе місце свіжим.
    lastCoords = { latitude: lat, longitude: lon, accuracy, speed, time: time ?? now };
    here = { ...position, ref: null, km: null, time: lastCoords.time };
    const point = { position, accuracy, time: lastCoords.time };
    if (accuracy > 100) {
      spot = { ...point, ref: null };
      clear();
      showOthers([]);
      return status(`Сигнал GPS слабкий: похибка близько ${Math.round(accuracy)} м.`);
    }
    const refs = await roadsAt(position);
    // Вибір водія діє, доки ця траса поруч.
    if (!refs.includes(chosen)) chosen = null;
    const ref = chosen ?? refs[0];
    showOthers(refs.filter((other) => other !== ref));
    if (!ref) {
      spot = { ...point, ref: null };
      clear();
      track({ ...position, accuracy, mode: 'drive' });
      return status('Поруч немає траси з відомим номером.');
    }
    if (!area || area.ref !== ref || area.shared !== sharedCount() || haversine(area.center, position) > 10000) {
      const { ways, posts } = await surroundings(position, ref);
      area = { ref, center: position, graph: buildGraph(ways), posts, shared: sharedCount() };
    }
    here.ref = ref;
    // Не чекаємо сервер: коли прийдуть нові стовпчики, наступне місце порахуємо вже з ними.
    loadNear(position, ref);
    let found = locateWith(area.graph, position, area.posts, area.made);
    if (!found?.sure && !area.made) {
      area.made = await posts.fill(ref);
      found = locateWith(area.graph, position, area.posts, area.made);
    }
    spot = { ...point, ref, found };
    track({ ...position, ref, km: found?.km ?? null, accuracy, mode: 'drive' });
    if (!found) {
      clear(ref);
      return status('Поблизу немає відомих стовпчиків, тому кілометр невідомий.');
    }
    here.km = Math.round(found.km * 10) / 10;
    $('drive-road').textContent = ref;
    km(here.km.toFixed(1).replace('.', ','));
    status(found.sure || found.alternative === null ? '' : `Напрямок відліку невідомий: можливо ${found.alternative.toFixed(1)}.`);
    showNext(ref, found.km, found.sure);
  }

  function showNext(ref, km, sure) {
    if (last?.ref !== ref) {
      last = { ref, km };
      direction = 0;
      said = null;
      // Непевний кілометр уголос не кажемо: перепитати ні в кого.
      if (sure) voice.say(`Траса ${spokenRef(ref)}, кілометр ${Math.floor(km)}`);
    } else if (Math.abs(km - last.km) >= 0.03) {
      // Проїхали стовпчик: коротка вібрація, де телефон це вміє, і голос, якщо ввімкнений.
      const post = passedPost(last.km, km);
      if (post !== null && post !== said) {
        navigator.vibrate?.(80);
        if (sure) voice.say(`Кілометр ${post}`);
        said = post;
      }
      direction = Math.sign(km - last.km);
      last = { ref, km };
    }
    const next = nextPost(km, direction);
    $('drive-next').textContent = direction
      ? `До стовпчика ${next.post}: ${next.meters} м`
      : `Між стовпчиками ${Math.floor(km)} і ${Math.floor(km) + 1}`;
    shown = { km, time: Date.now() };
    drawRoad(km * 1000, direction || 1);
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

  function open() {
    $('drive-view').hidden = false;
    $('sos-card').hidden = true;
    area = last = here = fix = demoStart = chosen = lastCoords = spot = null;
    closeMark();
    note('');
    speed = direction = 0;
    showOthers([]);
    $('drive-speed').textContent = '';
    status('');
    clear();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(animate);
    said = null;
    showVoice();
    // Перша фраза з натиску кнопки: інакше iPhone не дасть говорити пізніше.
    voice.say('Режим водіння');
    $('drive-exit').focus();
  }

  function demo() {
    open();
    demoStart = undefined; // відлік почнеться з першого кадру
    $('drive-road').textContent = 'М-06';
    $('drive-speed').textContent = 'демонстрація, пришвидшено';
    status('Це приклад, а не ваше місце.');
    demoTick(performance.now());
  }

  function start() {
    open();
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
  }

  function stop() {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    clearInterval(timer);
    cancelAnimationFrame(frame);
    demoStart = null;
    document.removeEventListener('visibilitychange', onVisible);
    lock?.release().catch(() => {});
    watch = lock = latest = null;
    voice.hush();
    closeMark();
    note('');
    $('drive-view').hidden = true;
  }

  function note(text) {
    clearTimeout(noteTimer);
    $('drive-note').textContent = text;
    if (text) noteTimer = setTimeout(() => ($('drive-note').textContent = ''), 6000);
  }

  function closeMark() {
    marked = null;
    $('drive-mark-card').hidden = true;
  }

  // Кнопка просто «Зберегти»: попередження про число більше не стосується того, що введено.
  function resetMark() {
    if (marked) delete marked.confirmed;
    $('drive-mark-doubt').textContent = '';
    $('drive-mark-save').textContent = 'Зберегти';
  }

  // Місце беремо в мить натискання, а число людина підтверджує вже спокійно.
  function openMark() {
    if (demoStart !== null) return note('У демонстрації стовпчики не записуються.');
    // На місці телефон може рідко оновлювати координати, а під час руху стара точка вже хибна.
    if (!spot || Date.now() - spot.time > (speed < 1 ? 30000 : 5000)) return note('Немає свіжого місця GPS. Спробуйте ще раз.');
    if (spot.accuracy > 50) return note(`Сигнал GPS ще неточний: похибка близько ${Math.round(spot.accuracy)} м.`);
    if (!spot.ref) return note('Тут не видно траси з відомим номером.');
    note('');
    marked = { ...spot };
    const { ref, found } = marked;
    const guess = found?.sure ? String(Math.round(found.km)) : '';
    $('drive-mark-title').textContent = `${ref}: яке число на стовпчику?`;
    $('drive-mark-km').value = guess;
    $('drive-share-row').hidden = !sharing;
    $('drive-share').checked = localStorage.getItem('trasa247:share') === 'yes';
    resetMark();
    $('sos-card').hidden = true;
    $('drive-mark-card').hidden = false;
    // Клавіатуру відкриваємо лише коли числа немає.
    if (guess) $('drive-mark-save').focus();
    else $('drive-mark-km').focus();
  }

  function step(by) {
    const value = parseFloat($('drive-mark-km').value.replace(',', '.'));
    if (!Number.isFinite(value)) return $('drive-mark-km').focus();
    $('drive-mark-km').value = String(Math.max(0, Math.round(value) + by));
    resetMark();
  }

  async function saveMark() {
    const asked = marked;
    if (!asked) return;
    const km = parseFloat($('drive-mark-km').value.replace(',', '.'));
    if (!(km >= 0 && km <= 2000)) return void ($('drive-mark-doubt').textContent = 'Вкажіть кілометр зі стовпчика, наприклад 120.');
    const { position, accuracy, ref, found } = asked;
    try {
      const checked = await posts.check({ position, ref, km }, asked.confirmed === km);
      if (marked !== asked) return;
      if (checked.doubt) {
        asked.confirmed = km;
        $('drive-mark-save').textContent = 'Все одно зберегти';
        return void ($('drive-mark-doubt').textContent = checked.doubt);
      }
      const shown = found && { ref, km: found.km, sure: found.sure, alternative: found.alternative ?? null };
      posts.keep({ ref, km, position: checked.spot, share: $('drive-share').checked, extra: { accuracy: Math.round(accuracy), gps: [position.lat, position.lon], shown } });
      area = null; // новий стовпчик одразу уточнює кілометр
      closeMark();
      note(`Збережено: ${ref}, ${km} км`);
    } catch {
      $('drive-mark-doubt').textContent = 'Не вдалося зберегти. Перевірте, чи це не приватний режим браузера.';
    }
  }

  function sosText() {
    if (demoStart !== null) return 'Це демонстрація. Тут буде ваша траса, кілометр і координати.';
    if (!here) return 'Місце ще не визначене. Назвіть оператору найближчий населений пункт.';
    const road = here.ref ? `Траса ${here.ref}${here.km === null ? '' : `, ${here.km.toFixed(1)} км`}. ` : '';
    return `${road}Координати: ${here.lat.toFixed(5)}, ${here.lon.toFixed(5)}. Карта: ${mapUrl(here)}`;
  }

  function showVoice() {
    $('drive-voice').hidden = !voice.supported;
    $('drive-voice').setAttribute('aria-pressed', String(voice.on));
    $('drive-voice').textContent = voice.on ? 'Голос увімкнено' : 'Голос вимкнено';
  }

  button.addEventListener('click', start);
  $('drive-voice').addEventListener('click', () => {
    voice.toggle();
    showVoice();
    voice.say('Голосові підказки увімкнено');
    if (voice.on && voice.missing()) status('На цьому телефоні немає українського голосу.');
  });
  $('drive-exit').addEventListener('click', stop);
  $('drive-mark').addEventListener('click', openMark);
  $('drive-mark-less').addEventListener('click', () => step(-1));
  $('drive-mark-more').addEventListener('click', () => step(1));
  $('drive-mark-km').addEventListener('input', resetMark);
  $('drive-mark-cancel').addEventListener('click', closeMark);
  $('drive-share').addEventListener('change', (event) => {
    localStorage.setItem('trasa247:share', event.target.checked ? 'yes' : 'no');
    $('mark-share').checked = event.target.checked;
  });
  $('drive-mark-card').addEventListener('submit', (event) => {
    event.preventDefault();
    saveMark();
  });
  $('drive-sos').addEventListener('click', () => {
    closeMark();
    $('sos-text').textContent = sosText();
    $('sos-share').textContent = navigator.share ? 'Надіслати моє місце' : 'Скопіювати моє місце';
    // У демонстрації нікуди не дзвонимо й нічого не надсилаємо.
    $('sos-call').hidden = $('sos-share').hidden = demoStart !== null;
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

  return { demo };
}
