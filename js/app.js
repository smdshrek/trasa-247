import { buildGraph, locate, pointBetween, haversine, closestOnRoad } from './geo.js';
import { readSaved, addSaved, removeSaved, verdict, exportText } from './field.js';
import { normalizeRef, roadAt, roadAround, surroundings, postsOnRoad, nearestPost } from './data.js';

const $ = (id) => document.getElementById(id);
const map = L.map('map', { zoomControl: false }).setView([49.0, 31.4], 6);
L.control.zoom({ position: 'topright' }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
const marks = L.layerGroup().addTo(map);

let shareText = '';
let requestId = 0;

function show(title, details = '', point = null) {
  $('result').hidden = false;
  $('result-title').textContent = title;
  $('result-details').textContent = details;
  $('copy').hidden = !point;
  $('copy').textContent = 'Скопіювати для рятувальників';
  if (point) shareText = `${title}. Координати: ${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
}

function pin(point, label, main = false) {
  L.circleMarker([point.lat, point.lon], {
    radius: main ? 10 : 6,
    color: main ? '#1b1b1b' : '#555',
    weight: 2,
    fillColor: main ? '#ffcc00' : '#fff',
    fillOpacity: 1,
  })
    .bindTooltip(label)
    .addTo(marks);
}

// Відповідь старого запиту не повинна перекрити новий.
async function run(work) {
  const id = ++requestId;
  marks.clearLayers();
  document.body.classList.add('busy');
  try {
    const apply = await work();
    if (id === requestId) apply();
  } catch (error) {
    if (id === requestId) show('Не вдалося', error.message);
  } finally {
    if (id === requestId) document.body.classList.remove('busy');
  }
}

function whereAmI(position) {
  show('Шукаю трасу…');
  run(async () => {
    const { ref, found } = await estimate(position);
    if (!ref) return offRoad(position, await nearestPost(position));
    return () => {
      map.setView([position.lat, position.lon], 14);
      pin(position, 'Ви тут', true);
      if (!found) {
        show(`Траса ${ref}`, 'У радіусі 30 км немає відомих стовпчиків, тому кілометр невідомий.', position);
        return;
      }
      pin(found.post, `Стовпчик ${found.post.km} км`);
      const distance = (found.meters / 1000).toFixed(1);
      if (found.sure) {
        show(`Траса ${ref}, приблизно ${found.km.toFixed(1)} км`, `Найближчий відомий стовпчик: ${found.post.km} км, за ${distance} км.`, position);
      } else {
        const or = found.alternative === null ? '' : ` або ${found.alternative.toFixed(1)}`;
        show(`Траса ${ref}, ${found.km.toFixed(1)}${or} км`, `Відомий лише стовпчик ${found.post.km} км (за ${distance} км), тому напрямок відліку невідомий.`, position);
      }
    };
  });
}

// Траса поруч і кілометр на ній, наскільки це можна визначити.
async function estimate(position) {
  const ref = await roadAt(position);
  if (!ref) return { ref: null, found: null };
  const { ways, posts } = await surroundings(position, ref);
  return { ref, found: locate(buildGraph(ways), position, posts) };
}

// Поруч немає траси, для якої є дані: називаємо найближчий стовпчик по прямій.
function offRoad(position, post) {
  return () => {
    map.setView([position.lat, position.lon], 14);
    pin(position, 'Ви тут', true);
    const why = 'Поруч (150 м) немає траси, для якої є стовпчики.';
    if (!post) return show('Кілометр невідомий', why, position);
    pin(post, `${post.ref}, ${post.km} км`);
    show(
      `Поруч стовпчик ${post.ref}, ${post.km} км (${(post.meters / 1000).toFixed(1)} км по прямій)`,
      `${why} Стовпчик стоїть на іншій дорозі.`,
      position,
    );
  };
}

function findKm(ref, km) {
  show(`Шукаю ${ref}, ${km} км…`);
  run(async () => {
    const posts = await postsOnRoad(ref);
    if (!posts.length) {
      return () => show(`Траса ${ref}`, 'На цій трасі немає жодного відомого стовпчика.');
    }
    const sorted = [...posts].sort((a, b) => Math.abs(a.km - km) - Math.abs(b.km - km));
    const nearest = sorted[0];
    const done = (point, details) => () => {
      pin(point, `${ref}, ${km} км`, true);
      map.setView([point.lat, point.lon], 14);
      show(`Траса ${ref}, ${km} км`, details, point);
    };
    if (Math.abs(nearest.km - km) < 0.05) return done(nearest, nearest.own ? 'За стовпчиком, який ви записали.' : 'За стовпчиком з OpenStreetMap.');

    const lows = sorted.filter((p) => p.km < km).slice(0, 3);
    const highs = sorted.filter((p) => p.km > km).slice(0, 3);
    const pairs = lows
      .flatMap((low) => highs.map((high) => ({ low, high, straight: haversine(low, high) })))
      .filter(({ low, high, straight }) => high.km - low.km <= 40 && straight <= (high.km - low.km) * 1200 + 500);
    for (const { low, high, straight } of pairs) {
      const middle = { lat: (low.lat + high.lat) / 2, lon: (low.lon + high.lon) / 2 };
      const ways = await roadAround(middle, ref, Math.round(straight / 2 + 5000));
      const point = pointBetween(buildGraph(ways), low, high, km);
      if (point) return done(point, `Приблизно: обчислено між стовпчиками ${low.km} і ${high.km} км.`);
    }
    return () => {
      pin(nearest, `Стовпчик ${nearest.km} км`);
      map.setView([nearest.lat, nearest.lon], 12);
      show(`${ref}, ${km} км: точно визначити не вдалося`, `На карті найближчий відомий стовпчик: ${nearest.km} км.`);
    };
  });
}

$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) return show('Геолокація недоступна', 'Торкніться карти, щоб вказати місце вручну.');
  show('Визначаю ваше місце…');
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => whereAmI({ lat: coords.latitude, lon: coords.longitude }),
    () => show('Немає доступу до геолокації', 'Дозвольте її в браузері або торкніться карти.'),
    { enableHighAccuracy: true, timeout: 30000 },
  );
});

map.on('click', ({ latlng }) => whereAmI({ lat: latlng.lat, lon: latlng.lng }));

$('search').addEventListener('submit', (event) => {
  event.preventDefault();
  const ref = normalizeRef($('road').value);
  const km = parseFloat($('km').value.replace(',', '.'));
  if (!ref) return show('Незрозумілий номер траси', 'Приклади: М-06, Н-11, Т-10-12.');
  if (!(km >= 0)) return show('Вкажіть кілометр', 'Наприклад: 120 або 120,5.');
  findKm(ref, km);
});

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareText);
    $('copy').textContent = 'Скопійовано';
  } catch {
    $('result-details').textContent = shareText;
  }
});

// Запис стовпчика в дорозі. Місце фіксується в мить натискання, поки ви поруч.
let pending = null;
let markId = 0;

function closeMark() {
  markId++;
  pending = null;
  $('mark').hidden = true;
}

$('at-post').addEventListener('click', () => {
  if (!navigator.geolocation) return show('Геолокація недоступна', 'Без неї стовпчик записати не вийде.');
  closeMark();
  const id = markId;
  show('Визначаю ваше місце…', 'Стійте біля стовпчика.');
  navigator.geolocation.getCurrentPosition(
    async ({ coords }) => {
      if (id !== markId) return;
      if (coords.accuracy > 50) {
        return show('Сигнал GPS ще неточний', `Похибка близько ${Math.round(coords.accuracy)} м. Зачекайте й натисніть ще раз.`);
      }
      const position = { lat: coords.latitude, lon: coords.longitude };
      try {
        const { ref, found } = await estimate(position);
        if (id !== markId) return;
        const shown = found && { ref, km: found.km, sure: found.sure, alternative: found.alternative ?? null };
        pending = { position, accuracy: Math.round(coords.accuracy), shown };
        $('mark-road').value = ref ?? '';
        $('mark-km').value = '';
        $('mark').hidden = false;
        show('Що написано на стовпчику?', `Місце запам’ятав, точність GPS ±${pending.accuracy} м.`);
        $('mark-km').focus();
      } catch (error) {
        show('Не вдалося', error.message);
      }
    },
    () => show('Немає доступу до геолокації', 'Без неї стовпчик записати не вийде.'),
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
  );
});

$('mark-cancel').addEventListener('click', () => {
  closeMark();
  $('result').hidden = true;
});

$('mark').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!pending) return;
  const { position, accuracy, shown } = pending;
  const ref = normalizeRef($('mark-road').value);
  const km = parseFloat($('mark-km').value.replace(',', '.'));
  if (!ref) return show('Незрозумілий номер траси', 'Приклади: М-06, Н-11, Т-10-12.');
  if (!(km >= 0 && km <= 2000)) return show('Вкажіть кілометр зі стовпчика', 'Наприклад: 120.');
  closeMark();
  try {
    const ways = await roadAround(position, ref, 1000);
    // Ставимо стовпчик на саму дорогу, щоб похибка GPS не заважала обчисленням.
    const spot = closestOnRoad(ways, position) ?? position;
    const entry = {
      time: new Date().toISOString(),
      ref,
      km,
      lat: spot.lat,
      lon: spot.lon,
      gps: [position.lat, position.lon],
      accuracy,
      shown,
    };
    addSaved(entry);
    renderSaved();
    const note = ways.length ? '' : ' Геометрії цієї траси тут немає, тому обчислення вздовж неї не покращаться.';
    show(`Збережено: ${ref}, ${km} км`, verdict(entry) + note);
  } catch {
    show('Не вдалося зберегти', 'Перевірте, чи браузер дозволяє зберігати дані (не приватний режим).');
  }
});

function renderSaved() {
  const list = readSaved();
  $('mine').hidden = !list.length;
  $('mine-count').textContent = list.length;
  $('mine-list').replaceChildren(
    ...list.reverse().map((entry) => {
      const item = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = `${entry.ref}, ${entry.km} км. ${verdict(entry)}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'outline';
      remove.textContent = 'Видалити';
      // Перший дотик питає, другий видаляє: щоб не стерти випадково.
      remove.addEventListener('click', () => {
        if (remove.textContent === 'Видалити') {
          remove.textContent = 'Точно?';
          return;
        }
        removeSaved(entry.time);
        renderSaved();
      });
      item.append(text, remove);
      return item;
    }),
  );
}

$('export').addEventListener('click', async () => {
  const name = `stovpchyky-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([exportText(readSaved())], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

renderSaved();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
