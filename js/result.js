// Відповідь у панелі: заголовок і пояснення, великий стовпчик, кнопки «Скопіювати»,
// «Поділитися посиланням» і «Тут помилка», а також позначки відповіді на карті.
import { sharing, sendReport, loadPhoto } from './shared.js';
import { roadCatalog, kmHash, mapUrl } from './data.js';
import { roll } from './ui.js';

const $ = (id) => document.getElementById(id);

// Звідки стовпчик, про який можна поскаржитися. Свої стовпчики людина править сама.
export const sourceOf = (post) => (post.own ? null : post.calculated ? 'generated' : post.shared ? 'shared' : 'osm');

// marks: шар позначок відповіді, його очищає кожен новий запит.
export function initResult({ marks }) {
  let shareText = '';
  let requestId = 0;

  function show(title, details = '', point = null) {
    $('result').hidden = false;
    $('post-card').hidden = true;
    $('sheet-body').scrollTop = 0;
    $('result-title').textContent = title;
    $('result-details').textContent = details;
    $('copy').hidden = !point;
    $('copy').textContent = 'Скопіювати для рятувальників';
    offerReport();
    offerLink();
    if (point) shareText = `${title}. Координати: ${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}. Карта: ${mapUrl(point)}`;
  }

  // «Поділитися посиланням»: відкриває в застосунку той самий кілометр траси.
  let linked = null;

  function offerLink(ref, km) {
    linked = ref ? { ref, km: Math.round(km * 10) / 10, url: new URL(kmHash(ref, km), location.origin + location.pathname).href } : null;
    $('share-km').hidden = !linked;
    $('share-km').textContent = 'Поділитися посиланням';
  }

  $('share-km').addEventListener('click', async () => {
    const { ref, km, url } = linked;
    if (navigator.share) return void (await navigator.share({ text: `Траса ${ref}, ${km} км`, url }).catch(() => {}));
    try {
      await navigator.clipboard.writeText(url);
      $('share-km').textContent = 'Посилання скопійовано';
    } catch {
      $('result-details').textContent = url;
    }
  });

  // «Тут помилка»: про стовпчик, за яким показано відповідь.
  let reportable = null;

  function offerReport(ref, post, source) {
    reportable = sharing && source ? { ref, km: post.km, lat: post.lat, lon: post.lon, source } : null;
    offerPhoto(source === 'shared' ? post.photo : null);
    $('report').hidden = !reportable;
    $('report').disabled = false;
    $('report').textContent = 'Тут помилка';
    $('report-form').hidden = true;
  }

  $('report').addEventListener('click', () => {
    $('report-title').textContent = `Що не так зі стовпчиком ${reportable.ref}, ${reportable.km} км? Надішлемо лише його місце, не ваше.`;
    $('report').hidden = true;
    $('report-form').hidden = false;
  });

  $('report-form').addEventListener('click', async (event) => {
    const kind = event.target.closest('button')?.dataset.kind;
    if (kind === undefined) return;
    const post = reportable;
    $('report-form').hidden = true;
    $('report').hidden = false;
    if (!kind) return;
    $('report').disabled = true;
    $('report').textContent = 'Надсилаю…';
    const result = await sendReport(post, kind);
    // Поки чекали, могли показати вже інший стовпчик.
    if (post !== reportable) return;
    $('report').disabled = result !== 'failed';
    $('report').textContent = {
      sent: 'Дякуємо, перевіримо',
      limit: 'На сьогодні скарг досить',
      failed: 'Не надіслано. Спробувати ще',
    }[result];
  });

  // «Показати фото» стовпчика зі спільної бази. Вантажимо лише за дотиком: це трафік у дорозі
  // й денний ліміт переглядів на сервері.
  let photoId = null;
  let photoUrl = null;

  function offerPhoto(id) {
    photoId = sharing && Number.isSafeInteger(id) && id > 0 ? id : null;
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = null;
    $('photo-show').hidden = !photoId;
    $('photo-show').disabled = false;
    $('photo-show').textContent = 'Показати фото';
    $('photo-note').hidden = true;
    $('photo-view').hidden = true;
    $('photo-view').removeAttribute('src');
  }

  $('photo-show').addEventListener('click', async () => {
    const id = photoId;
    $('photo-show').disabled = true;
    $('photo-show').textContent = 'Завантажую фото…';
    const { blob, problem } = await loadPhoto(id);
    // Поки вантажилося, могли показати вже інший стовпчик.
    if (id !== photoId) return;
    if (problem) {
      $('photo-show').disabled = false;
      $('photo-show').textContent = 'Спробувати ще';
      $('photo-note').textContent = problem;
      $('photo-note').hidden = false;
      return;
    }
    photoUrl = URL.createObjectURL(blob);
    $('photo-view').src = photoUrl;
    $('photo-view').hidden = false;
    $('photo-show').hidden = true;
    $('photo-note').hidden = true;
  });

  // Великий стовпчик над повідомленням: траса, кілометр і скільки до наступного.
  async function showPost(ref, km, note = '') {
    const tenths = Math.round(km * 10);
    const whole = Math.floor(tenths / 10);
    const metres = (tenths % 10) * 100;
    $('post-card').hidden = false;
    $('post-road').textContent = ref;
    roll($('post-km'), String(whole));
    $('post-metres').textContent = metres ? `+ ${metres} м` : 'км';
    $('post-next').textContent = note || (metres ? `До стовпчика ${whole + 1}: ${1000 - metres} м` : '');
    $('post-name').textContent = '';
    const road = (await roadCatalog().catch(() => [])).find((r) => r.ref === ref);
    if ($('post-road').textContent === ref) $('post-name').textContent = road?.name ?? `Траса ${ref}`;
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

  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      $('copy').textContent = 'Скопійовано';
    } catch {
      $('result-details').textContent = shareText;
    }
  });

  return { show, offerLink, offerReport, showPost, pin, run };
}
