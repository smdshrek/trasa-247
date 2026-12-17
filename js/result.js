// Відповідь у панелі: заголовок і пояснення, великий стовпчик, кнопки «Скопіювати»,
// «Поділитися посиланням» і «Тут помилка», а також позначки відповіді на карті.
// Заголовок і пояснення бувають функціями (tt з i18n.js): тоді після зміни мови вони перекладаються.
import { sharing, sendReport, loadPhoto } from './shared.js';
import { roadCatalog, kmHash, mapUrl } from './data.js';
import { roll } from './ui.js';
import { t, tt, text, put, onLangChange, rescueRef, rescueRefs } from './i18n.js';

const $ = (id) => document.getElementById(id);

// Звідки стовпчик, про який можна поскаржитися. Свої стовпчики людина править сама.
export const sourceOf = (post) => (post.own ? null : post.calculated ? 'generated' : post.shared ? 'shared' : 'osm');

// Чи кілометр порахований за згенерованим стовпчиком, а не за позначеним:
// 'generated' (між відомими), 'guessed' (від початку траси, похибка в кілометри) або null.
export const approxOf = (post) => (post?.guessed ? 'guessed' : post?.calculated ? 'generated' : null);

// marks: шар позначок відповіді, його очищає кожен новий запит.
export function initResult({ marks }) {
  let shareText = '';
  let requestId = 0;
  // Що зараз показано: щоб після зміни мови показати те саме іншою мовою.
  let shown = null;
  let shownId = 0;
  // Великий стовпчик над відповіддю: { ref, km, note } або null.
  let post = null;

  function render() {
    const { title, details, point, more } = shown;
    const heading = text(title);
    $('result-title').textContent = heading;
    $('result-details').textContent = [text(details), ...more.map(text)].filter(Boolean).join(' ');
    put($('copy'), 'result.copy');
    if (point) {
      shareText = t('result.rescue', { title: rescueRefs(heading), lat: point.lat.toFixed(5), lon: point.lon.toFixed(5), url: mapUrl(point) });
    }
  }

  // title, details: рядок або tt(…). Повертає номер показу для addDetails.
  function show(title, details = '', point = null) {
    $('result').hidden = false;
    $('post-card').hidden = true;
    post = null;
    $('sheet-body').scrollTop = 0;
    shown = { title, details, point, more: [] };
    render();
    $('copy').hidden = !point;
    offerReport();
    offerLink();
    return ++shownId;
  }

  // Дописати до пояснення, якщо людина ще бачить ту саму відповідь.
  function addDetails(extra, id = shownId) {
    if (!shown || id !== shownId || $('result').hidden) return;
    shown.more.push(extra);
    render();
  }

  // «Поділитися посиланням»: відкриває в застосунку той самий кілометр траси.
  let linked = null;

  function offerLink(ref, km) {
    linked = ref ? { ref, km: Math.round(km * 10) / 10, url: new URL(kmHash(ref, km), location.origin + location.pathname).href } : null;
    $('share-km').hidden = !linked;
    put($('share-km'), 'result.shareLink');
  }

  $('share-km').addEventListener('click', async () => {
    const { ref, km, url } = linked;
    if (navigator.share) return void (await navigator.share({ text: t('common.roadKm', { ref: rescueRef(ref), km }), url }).catch(() => {}));
    try {
      await navigator.clipboard.writeText(url);
      put($('share-km'), 'result.linkCopied');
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
    put($('report'), 'result.report');
    $('report-form').hidden = true;
  }

  $('report').addEventListener('click', () => {
    put($('report-title'), 'result.reportTitle', { ref: reportable.ref, km: reportable.km });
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
    put($('report'), 'common.sending');
    const result = await sendReport(post, kind);
    // Поки чекали, могли показати вже інший стовпчик.
    if (post !== reportable) return;
    $('report').disabled = result !== 'failed';
    put($('report'), { sent: 'result.reportSent', limit: 'result.reportLimit', failed: 'result.reportFailed' }[result]);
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
    put($('photo-show'), 'result.showPhoto');
    $('photo-note').hidden = true;
    $('photo-view').hidden = true;
    $('photo-view').removeAttribute('src');
  }

  $('photo-show').addEventListener('click', async () => {
    const id = photoId;
    $('photo-show').disabled = true;
    put($('photo-show'), 'result.loadingPhoto');
    const { blob, problem } = await loadPhoto(id);
    // Поки вантажилося, могли показати вже інший стовпчик.
    if (id !== photoId) return;
    if (problem) {
      $('photo-show').disabled = false;
      put($('photo-show'), 'common.tryAgain');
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
  // note: рядок або tt(…). approx: 'generated' або 'guessed', коли кілометр не зі стовпчика,
  // позначеного людьми (див. approxOf): тоді під великим стовпчиком стоїть застереження.
  async function showPost(ref, km, note = '', approx = null) {
    post = { ref, km, note, approx };
    $('post-approx').textContent = approx ? t({ generated: 'approx.generated', guessed: 'approx.guessed' }[approx]) : '';
    $('post-approx').hidden = !approx;
    $('post-card').classList.toggle('approx', Boolean(approx));
    const tenths = Math.round(km * 10);
    const whole = Math.floor(tenths / 10);
    const metres = (tenths % 10) * 100;
    $('post-card').hidden = false;
    $('post-road').textContent = ref;
    roll($('post-km'), String(whole));
    $('post-metres').textContent = metres ? t('post.metres', { m: metres }) : t('unit.kmShort');
    $('post-next').textContent = text(note) || (metres ? t('post.toNext', { post: whole + 1, m: 1000 - metres }) : '');
    $('post-name').textContent = '';
    const road = (await roadCatalog().catch(() => [])).find((r) => r.ref === ref);
    if (post?.ref === ref) $('post-name').textContent = road?.name ?? t('common.roadTitle', { ref });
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
      if (id === requestId) show(tt('common.failed'), error.message);
    } finally {
      if (id === requestId) document.body.classList.remove('busy');
    }
  }

  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      put($('copy'), 'common.copied');
    } catch {
      $('result-details').textContent = shareText;
    }
  });

  // Інша мова: те саме, що на екрані, наново. Кнопки з put() перекладаються самі.
  onLangChange(() => {
    if (shown && !$('result').hidden) render();
    if (post && !$('post-card').hidden) showPost(post.ref, post.km, post.note, post.approx);
  });

  return { show, addDetails, offerLink, offerReport, showPost, pin, run };
}
