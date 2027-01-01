// Режим водіння: кілометр великими цифрами, поки телефон їде, і SOS.
// Демонстрація показує той самий екран на вигаданій поїздці по М-06.
import { buildGraph, locateWith, haversine, nextPost } from './geo.js';
import { roadsAt, surroundings } from './data.js';
import { sosText, WEAK } from './sos.js';
import { loadNear, sharedCount, sharing } from './shared.js';
import { roll } from './ui.js';
import { createVoice, spokenRef, passedPost } from './voice.js';
import { track } from './visit.js';
import { createAlerts } from './alerts.js';
import { objects, KINDS } from './objects.js';
import { warns, category } from './prefs.js';
import { signObjects, picture } from './signs.js';
import { fuelObjects } from './fuel.js';
import { initDriveAdd } from './drive-add.js';
import { approxOf } from './result.js';
import { t, speed as kmh, decimal } from './i18n.js';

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
  let good = null; // останнє точне місце: коли сигнал слабне, SOS називає і його
  let place = null; // місце, яке саме опрацьовуємо: стане here, коли знайдемо трасу й кілометр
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
  let alerts = createAlerts();
  let signs = []; // знаки водіїв поблизу
  let stations = []; // заправки поблизу
  let warned = 0; // коли вібрувало попередження, щоб стовпчик його не обірвав
  let session = 0; // після виходу незавершений розрахунок уже не озвучуємо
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
      voice.say(t('voice.km', { km: post }));
    }
    shown = { km, time: Date.now() };
    $('drive-km').classList.remove('empty');
    roll($('drive-km'), decimal(tenths.toFixed(1)));
    const next = nextPost(km, 1);
    $('drive-next').textContent = t('post.toNext', { post: next.post, m: next.meters });
    drawRoad(km * 1000, 1, 0.25);
  }

  // Плашка про камеру чи переїзд попереду; alert: null, щоб сховати.
  function showAlert(alert) {
    $('drive-alert').hidden = !alert;
    if (!alert) return;
    const { t: kind, v, code, title, name } = alert.object;
    const icon = $('drive-alert-icon');
    // Картинку не перемальовуємо щосекунди.
    const drawn = code ? `${code} ${name}` : kind;
    if (icon.dataset.shown !== drawn) {
      icon.dataset.shown = drawn;
      icon.className = code ? '' : `sign sign-${kind}`;
      if (code) icon.replaceChildren(picture(code, name));
      else icon.innerHTML = KINDS[kind].svg;
    }
    const metres = t('alert.metres', { m: Math.round(alert.metres / 10) * 10 });
    const parts = [code ? [title, name].filter(Boolean).join(' ') : [t(KINDS[kind].name), name].filter(Boolean).join(' '), metres];
    if (v && !code) parts.push(t('alert.limit', { v }));
    $('drive-alert-text').textContent = parts.join(' · ');
  }

  async function warnAhead(input) {
    // Не чекаємо сервер: знаки підхопить наступне місце.
    const asked = session;
    signObjects(input.position).then((list) => asked === session && (signs = list));
    fuelObjects(input.position).then((list) => asked === session && (stations = list));
    const list = warns('cam') || warns('rail') ? await objects() : [];
    if (asked !== session) return;
    // Те саме в OpenStreetMap і від водія оголошуємо один раз.
    const added = signs.filter((s) => s.t === 'sign' || !list.some((o) => o.t === s.t && haversine(o, s) < 100));
    const alert = alerts(input, [...list, ...added, ...stations].filter((o) => warns(category(o))));
    showAlert(alert);
    if (!alert?.fresh) return;
    const { t: kind, v, code, title, name } = alert.object;
    // Подвійна вібрація, щоб відрізнялася від стовпчика.
    navigator.vibrate?.([200, 100, 200]);
    warned = Date.now();
    if (!code) return voice.warn(t(v ? 'voice.camLimit' : KINDS[kind].voice, { v, name: name ?? '' }).trim());
    voice.warn(v ? t('voice.limit', { v }) : t('voice.sign', { sign: [title, name].filter(Boolean).join(' ') }));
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
    approximate(null);
    $('drive-post').setAttribute('hidden', '');
  }

  // Кілометр порахований за згенерованим стовпчиком, а не за позначеним: кажемо про це на екрані.
  function approximate(kind) {
    $('drive-approx').textContent = kind ? t({ generated: 'drive.approxGenerated', guessed: 'drive.approxGuessed' }[kind]) : '';
    $('drive-approx').hidden = !kind;
  }

  // Інші траси в цьому місці: дрібніші кнопки, натиск перемикає на вибрану.
  function showOthers(refs) {
    // Ті самі кнопки не перемальовуємо, щоб вони не зникали з-під пальця.
    if (refs.join() === listed) return;
    listed = refs.join();
    const label = document.createElement('span');
    label.textContent = t('drive.alsoHere');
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

  async function read({ latitude: lat, longitude: lon, accuracy, speed: reported, heading, time }) {
    const position = { lat, lon };
    const now = Date.now();
    speed = Number.isFinite(reported) ? reported : fix ? haversine(fix, position) / Math.max(1, (now - fix.time) / 1000) : 0;
    fix = { ...position, time: now };
    $('drive-speed').textContent = accuracy > WEAK ? '' : kmh(Math.round(speed * 3.6));
    // Перерахунок після вибору траси не робить старе місце свіжим.
    lastCoords = { latitude: lat, longitude: lon, accuracy, speed, heading, time: time ?? now };
    place = { ...position, accuracy, ref: null, km: null, alternative: null, approx: null, time: lastCoords.time };
    // Перше місце годиться для SOS одразу, а далі до кінця розрахунку краще попереднє, з трасою.
    here ??= place;
    const point = { position, accuracy, time: lastCoords.time };
    if (accuracy > WEAK) {
      spot = { ...point, ref: null };
      clear();
      showAlert(null);
      showOthers([]);
      return status(t('drive.weak', { m: Math.round(accuracy) }));
    }
    const refs = await roadsAt(position);
    // Вибір водія діє, доки ця траса поруч.
    if (!refs.includes(chosen)) chosen = null;
    const ref = chosen ?? refs[0];
    showOthers(refs.filter((other) => other !== ref));
    // Не залежить від стовпчиків: попереджаємо й на дорогах без номера.
    await warnAhead({ position, accuracy, speed, heading, refs });
    if (!ref) {
      spot = { ...point, ref: null };
      clear();
      track({ ...position, accuracy, mode: 'drive' });
      return status(t('drive.noRoad'));
    }
    if (!area || area.ref !== ref || area.shared !== sharedCount() || haversine(area.center, position) > 10000) {
      const { ways, posts } = await surroundings(position, ref);
      area = { ref, center: position, graph: buildGraph(ways), posts, shared: sharedCount() };
    }
    place.ref = ref;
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
      return status(t('drive.noPosts'));
    }
    place.km = Math.round(found.km * 10) / 10;
    place.alternative = found.sure ? null : found.alternative;
    place.approx = approxOf(found.post);
    $('drive-road').textContent = ref;
    km(decimal(place.km.toFixed(1)));
    approximate(place.approx);
    status(found.sure || found.alternative === null ? '' : t('drive.direction', { alt: found.alternative.toFixed(1) }));
    showNext(ref, found.km, found.sure);
  }

  function showNext(ref, km, sure) {
    if (last?.ref !== ref) {
      last = { ref, km };
      direction = 0;
      said = null;
      // Непевний кілометр уголос не кажемо: перепитати ні в кого.
      if (sure) voice.say(t('voice.road', { ref: spokenRef(ref), km: Math.floor(km) }));
    } else if (Math.abs(km - last.km) >= 0.03) {
      // Проїхали стовпчик: коротка вібрація, де телефон це вміє, і голос, якщо ввімкнений.
      const post = passedPost(last.km, km);
      if (post !== null && post !== said) {
        if (Date.now() - warned > 2000) navigator.vibrate?.(80);
        if (sure) voice.say(t('voice.km', { km: post }));
        said = post;
      }
      direction = Math.sign(km - last.km);
      last = { ref, km };
    }
    const next = nextPost(km, direction);
    $('drive-next').textContent = direction
      ? t('post.toNext', { post: next.post, m: next.meters })
      : t('drive.between', { low: Math.floor(km), high: Math.floor(km) + 1 });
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
      here = place;
      if (here.accuracy <= WEAK) good = here;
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
    area = last = here = good = fix = demoStart = chosen = lastCoords = spot = null;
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
    session++;
    alerts = createAlerts();
    warned = 0;
    signs = [];
    stations = [];
    adding.close();
    showAlert(null);
    showVoice();
    // Перша фраза з натиску кнопки: інакше iPhone не дасть говорити пізніше.
    voice.say(t('voice.drive'));
    $('drive-exit').focus();
  }

  function demo() {
    open();
    demoStart = undefined; // відлік почнеться з першого кадру
    $('drive-road').textContent = 'М-06';
    $('drive-speed').textContent = t('drive.demo');
    status(t('drive.demoNote'));
    demoTick(performance.now());
  }

  function start() {
    open();
    if (!navigator.geolocation) return status(t('drive.noGeo'));
    status(t('drive.searching'));
    keepAwake();
    document.addEventListener('visibilitychange', onVisible);
    watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        latest = coords;
        process();
      },
      // Без дозволу чекати нема чого, а після інших збоїв браузер шукає місце далі.
      (error) => status(t(error.code === error.PERMISSION_DENIED ? 'drive.noAccess' : 'drive.noSignal')),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 },
    );
    // Старий кілометр не повинен виглядати як теперішній.
    timer = setInterval(() => {
      if (!here || Date.now() - here.time <= 15000) return;
      status(t('drive.stale'));
      showAlert(null);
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
    session++;
    voice.hush();
    adding.close();
    closeMark();
    note('');
    $('drive-view').hidden = true;
  }

  // Місце й напрямок беремо в мить натискання, як і для стовпчика.
  function capture() {
    if (demoStart !== null) return void note(t('drive.demoAdd'));
    if (!spot || Date.now() - spot.time > (speed < 1 ? 30000 : 5000)) return void note(t('drive.noFix'));
    if (spot.accuracy > 50) return void note(t('drive.rough', { m: Math.round(spot.accuracy) }));
    note('');
    return { position: spot.position, course: alerts.course() };
  }
  const adding = initDriveAdd({ capture, note, catalogue: posts.catalogue });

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
    $('drive-mark-save').textContent = t('common.save');
  }

  // Місце беремо в мить натискання, а число людина підтверджує вже спокійно.
  function openMark() {
    if (demoStart !== null) return note(t('drive.demoMark'));
    // На місці телефон може рідко оновлювати координати, а під час руху стара точка вже хибна.
    if (!spot || Date.now() - spot.time > (speed < 1 ? 30000 : 5000)) return note(t('drive.noFix'));
    if (spot.accuracy > 50) return note(t('drive.rough', { m: Math.round(spot.accuracy) }));
    if (!spot.ref) return note(t('drive.markNoRoad'));
    note('');
    marked = { ...spot };
    const { ref, found } = marked;
    const guess = found?.sure ? String(Math.round(found.km)) : '';
    $('drive-mark-title').textContent = t('drive.markTitle', { ref });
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
    if (!(km >= 0 && km <= 2000)) return void ($('drive-mark-doubt').textContent = t('drive.askKm'));
    const { position, accuracy, ref, found } = asked;
    try {
      const checked = await posts.check({ position, ref, km }, asked.confirmed === km);
      if (marked !== asked) return;
      if (checked.doubt) {
        asked.confirmed = km;
        $('drive-mark-save').textContent = t('common.saveAnyway');
        return void ($('drive-mark-doubt').textContent = checked.doubt);
      }
      const shown = found && { ref, km: found.km, sure: found.sure, alternative: found.alternative ?? null };
      posts.keep({ ref, km, position: checked.spot, share: $('drive-share').checked, extra: { accuracy: Math.round(accuracy), gps: [position.lat, position.lon], shown } });
      area = null; // новий стовпчик одразу уточнює кілометр
      closeMark();
      note(t('common.saved', { ref, km }));
    } catch {
      $('drive-mark-doubt').textContent = t('drive.saveFailed');
    }
  }

  function showVoice() {
    $('drive-voice').hidden = !voice.supported;
    $('drive-voice').setAttribute('aria-pressed', String(voice.on));
    $('drive-voice').textContent = t(voice.on ? 'drive.voiceOn' : 'drive.voiceOff');
  }

  button.addEventListener('click', start);
  $('drive-voice').addEventListener('click', () => {
    voice.toggle();
    showVoice();
    voice.say(t('voice.on'));
    if (voice.on && voice.missing()) status(t('drive.noVoice'));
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
    $('sos-text').textContent = demoStart !== null ? t('sos.demo') : sosText(here, good);
    $('sos-share').textContent = t(navigator.share ? 'sos.send' : 'sos.copy');
    // У демонстрації нікуди не дзвонимо й нічого не надсилаємо.
    $('sos-call').hidden = $('sos-share').hidden = demoStart !== null;
    $('sos-card').hidden = false;
  });
  $('sos-close').addEventListener('click', () => ($('sos-card').hidden = true));
  $('sos-share').addEventListener('click', async () => {
    const text = $('sos-text').textContent;
    if (navigator.share) return void (await navigator.share({ text }).catch(() => {}));
    await navigator.clipboard.writeText(text).then(
      () => ($('sos-share').textContent = t('common.copied')),
      () => {},
    );
  });

  return { demo };
}
