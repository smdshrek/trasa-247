// Сторінка власника /admin: огляд, відвідувачі, карта, стовпчики, скарги, повідомлення, користувачі, налаштування.
// Увесь текст із бази виводиться через textContent, а не як HTML.

const STYLE = `
:root { color-scheme: light dark; --green: #0b5d3b; --ink: #17211b; --paper: #fff; --soft: #f1f4f1; --line: #d5dcd6; --muted: #5d6a61; --accent: #0b5d3b; --users: #e0a800; }
@media (prefers-color-scheme: dark) { :root { --ink: #eef2ef; --paper: #151b18; --soft: #202824; --line: #36423b; --muted: #9fb0a5; --accent: #7fd1a8; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; font: 15px/1.45 system-ui, sans-serif; color: var(--ink); background: var(--soft); }
header { display: flex; align-items: center; gap: 12px; padding: 10px 16px; background: var(--green); color: #fff; }
header h1 { margin: 0 auto 0 0; font-size: 1.1rem; }
main { max-width: 1100px; margin: 0 auto; padding: 16px; }
input, button, select { font: inherit; min-height: 40px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); }
button { cursor: pointer; font-weight: 600; }
button.primary { background: var(--green); border-color: var(--green); color: #fff; }
button.danger { color: #c62828; }
input[type=checkbox] { min-height: 0; width: 20px; height: 20px; }
a { color: var(--accent); }
nav { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 8px; }
nav button { flex: none; }
nav button[aria-selected=true] { background: var(--green); border-color: var(--green); color: #fff; }
.badge { margin-left: 6px; padding: 0 7px; border-radius: 999px; background: #c62828; color: #fff; font-size: .8rem; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 12px; }
.card { background: var(--paper); border: 1px solid var(--line); border-radius: 12px; padding: 14px; margin: 0 0 12px; }
.card h2 { margin: 0 0 10px; font-size: 1rem; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: 0 0 12px; }
.tiles .card { margin: 0; }
.tiles strong { display: block; font-size: 2rem; line-height: 1.1; }
.muted, small { color: var(--muted); }
.columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.chart { display: flex; align-items: flex-end; gap: 3px; height: 140px; }
.chart div { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; }
.chart i { display: block; background: var(--accent); }
.chart i.users { background: var(--users); border-radius: 3px 3px 0 0; }
.axis { display: flex; justify-content: space-between; font-size: .8rem; color: var(--muted); }
ul.list { list-style: none; margin: 0; padding: 0; }
ul.list li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
ul.list li:last-child { border: 0; }
.message { white-space: pre-wrap; }
.grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: .8rem; color: var(--muted); font-weight: 600; }
tbody tr[data-id] { cursor: pointer; }
tbody tr[data-id]:hover { background: var(--soft); }
.map { height: 60vh; min-height: 320px; border-radius: 12px; border: 1px solid var(--line); background: var(--soft); }
#detail-map { height: 40vh; margin-bottom: 12px; }
dialog { width: min(100% - 24px, 760px); max-height: 90vh; border: 1px solid var(--line); border-radius: 14px; background: var(--paper); color: var(--ink); padding: 16px; }
dialog::backdrop { background: rgba(0, 0, 0, .5); }
#signin { max-width: 360px; margin: 24px auto; }
#signin form { display: grid; gap: 8px; }
#status { min-height: 1.45em; margin: 0 0 8px; }
ul.list li.doubt { background: rgba(217, 144, 0, 0.16); border-left: 4px solid #e0a020; padding-left: 8px; }
button.shot { min-height: 0; padding: 0; border: 0; background: none; line-height: 0; }
.shot img { width: 96px; height: 72px; object-fit: cover; border-radius: 6px; background: var(--line); cursor: zoom-in; }
.shot.big { flex-basis: 100%; }
.shot.big img { width: 100%; height: auto; max-height: 80vh; object-fit: contain; cursor: zoom-out; }
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
const SESSION = 'trasa247:admin-session';
const VERIFIER = 'trasa247:admin-verifier';
let key = '';
const say = (text) => { $('status').textContent = text; };
async function call(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + key },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  // Сеанс уже не діє: прибираємо його й показуємо форму входу.
  if (response.status === 401) {
    localStorage.removeItem(SESSION);
    $('signin').hidden = false;
    $('tools').hidden = true;
    $('signout').hidden = true;
    $('detail').close();
  }
  if (!response.ok) throw new Error(data.error);
  return data;
}
const post = async (path, body) => {
  const response = await fetch(path, { method: 'POST', body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
};
const guard = (work) => async (event) => {
  event?.preventDefault();
  try { await work(event); } catch (error) { say(error.message); }
};

// Створює елемент; рядки серед дітей стають звичайним текстом.
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== ''));
  return node;
}
function button(label, work, className) {
  const node = el('button', { type: 'button', className: className || '' }, label);
  node.addEventListener('click', guard(work));
  return node;
}
const link = (point) => el('a', {
  href: 'https://www.openstreetmap.org/?mlat=' + point.lat + '&mlon=' + point.lon + '#map=16/' + point.lat + '/' + point.lon,
  target: '_blank', rel: 'noreferrer',
}, point.lat.toFixed(5) + ', ' + point.lon.toFixed(5));
const when = (at) => new Date(at * 1000).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const countries = new Intl.DisplayNames(['uk'], { type: 'region' });
const country = (code) => (code ? countries.of(code) : 'невідомо');
const road = (point) => (point.ref ? point.ref + (point.km === null ? '' : ', ' + point.km.toFixed(1) + ' км') : 'поза відомою трасою');
const who = (visitor) => visitor.email || 'Гість №' + visitor.id;
const MODES = { drive: 'водіння', locate: 'де я', mark: 'біля стовпчика' };

// Карта з'являється, лише якщо бібліотека завантажилася з сайту застосунку.
function makeMap(id) {
  if (!window.L) return null;
  const map = L.map(id).setView([49, 31.4], 5);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin',
    attribution: '&copy; OpenStreetMap',
  }).addTo(map);
  return { map, layer: L.layerGroup().addTo(map) };
}
function dot(target, point, color, text, open) {
  const marker = L.circleMarker([point.lat, point.lon], { radius: 7, color, fillOpacity: .7 }).addTo(target.layer);
  const content = el('div', {}, text);
  if (open) content.append(el('br'), button('Історія', open));
  marker.bindPopup(content);
}
function fit(target, points) {
  target.map.invalidateSize();
  if (points.length) target.map.fitBounds(points.map((p) => [p.lat, p.lon]), { padding: [30, 30], maxZoom: 13 });
}

// Огляд
async function showStats() {
  const data = await call('/admin/stats');
  badges(data.counts);
  const tile = (title, period) => el('div', { className: 'card' },
    el('span', { className: 'muted' }, title),
    el('strong', {}, String(period.visitors)),
    el('small', {}, 'гостей ' + period.guests + ', з акаунтом ' + period.users + ', візитів ' + period.visits));
  $('tiles').replaceChildren(tile('Відвідувачів сьогодні', data.today), tile('За 7 днів', data.week), tile('За 30 днів', data.month),
    el('div', { className: 'card' },
      el('span', { className: 'muted' }, 'Стовпчиків у базі'),
      el('strong', {}, String(data.counts.approved)),
      el('small', {}, 'чекає ' + data.counts.pending + ', скарг ' + data.counts.reports + ', акаунтів ' + data.counts.users)));
  const most = Math.max(1, ...data.days.map((day) => day.users + day.guests));
  $('chart').replaceChildren(...data.days.map((day) => {
    const bar = (value, name) => {
      const part = el('i', { className: name });
      part.style.height = (value / most * 100) + '%';
      return part;
    };
    return el('div', { title: day.day + ': гостей ' + day.guests + ', з акаунтом ' + day.users }, bar(day.users, 'users'), bar(day.guests, ''));
  }));
  $('first-day').textContent = data.days[0].day;
  $('last-day').textContent = data.days[data.days.length - 1].day;
  const rows = (list, label, value) => {
    const items = list.slice(0, 10).map((row) => el('li', {}, el('span', { className: 'grow' }, label(row)), el('strong', {}, value(row))));
    return items.length ? items : [el('li', { className: 'muted' }, 'Поки порожньо')];
  };
  $('roads').replaceChildren(...rows(data.roads, (row) => row.ref, (row) => String(row.visitors)));
  $('devices').replaceChildren(...rows(data.devices, (row) => row.name, (row) => String(row.n)));
  $('countries').replaceChildren(...rows(data.countries, (row) => country(row.name), (row) => String(row.n)));
  say('');
}
function badges(counts) {
  for (const [id, n] of [['pending-badge', counts.pending], ['reports-badge', counts.reports], ['messages-badge', counts.feedback], ['errors-badge', counts.errors], ['fuel-badge', counts.fuel], ['signs-badge', counts.signs]]) {
    $(id).textContent = n;
    $(id).hidden = !n;
  }
}

// Відвідувачі та карта
let visitors = [];
function filtered() {
  const kind = $('kind').value;
  const search = $('search').value.trim().toLowerCase();
  return visitors.filter((v) => (kind === 'all' || (kind === 'users' && v.email) || (kind === 'guests' && !v.email) || (kind === 'located' && v.points))
    && (!search || (who(v) + ' ' + v.device + ' ' + v.browser + ' ' + country(v.country) + ' ' + (v.ref || '')).toLowerCase().includes(search)));
}
function renderVisitors() {
  const list = filtered();
  $('visitors-count').textContent = 'Показано: ' + list.length + (visitors.length === 500 ? ' (останні 500)' : '');
  $('rows').replaceChildren(...list.map((visitor) => {
    const place = visitor.points
      ? el('td', {}, road(visitor), el('br'), link(visitor), el('br'), el('small', {}, when(visitor.at)))
      : el('td', { className: 'muted' }, visitor.consent ? 'ще не визначав' : 'не ділиться');
    const row = el('tr', {},
      el('td', {}, el('button', { type: 'button' }, who(visitor))),
      el('td', {}, when(visitor.last), el('br'), el('small', {}, 'вперше ' + when(visitor.first))),
      el('td', {}, String(visitor.visits)),
      el('td', {}, visitor.device + ', ' + visitor.browser, el('br'), el('small', {}, country(visitor.country) + (visitor.app ? ', встановлений застосунок' : ''))),
      place);
    row.dataset.id = visitor.id;
    row.addEventListener('click', (event) => {
      if (!event.target.closest('a')) guard(() => openVisitor(visitor))();
    });
    return row;
  }));
}
async function loadVisitors() {
  visitors = (await call('/admin/visitors')).visitors;
}
async function showVisitors() {
  await loadVisitors();
  renderVisitors();
  say('');
}
let worldMap = null;
async function showMap() {
  await loadVisitors();
  const days = Number($('map-days').value);
  const since = Date.now() / 1000 - days * 86400;
  const list = visitors.filter((v) => v.points && v.at >= since);
  $('map-count').textContent = 'Відвідувачів на карті: ' + list.length;
  worldMap = worldMap || makeMap('world');
  if (!worldMap) return say('Карта не завантажилася. Координати є у списку відвідувачів.');
  worldMap.layer.clearLayers();
  for (const visitor of list) {
    dot(worldMap, visitor, visitor.email ? '#e0a800' : '#0b5d3b', who(visitor) + ': ' + road(visitor) + ', ' + when(visitor.at), () => openVisitor(visitor));
  }
  fit(worldMap, list);
  say('');
}
let trackMap = null;
let opened = null;
async function openVisitor(visitor) {
  const data = await call('/admin/visitor?id=' + visitor.id);
  opened = visitor;
  $('detail-title').textContent = who(visitor);
  $('detail-about').textContent = visitor.device + ', ' + visitor.browser + ', ' + country(visitor.country);
  $('detail-points').replaceChildren(...(data.points.length ? data.points.map((point) => el('li', {},
    el('span', {}, when(point.at)),
    el('span', { className: 'grow' }, road(point) + ' (' + MODES[point.mode] + (point.accuracy === null ? '' : ', ±' + point.accuracy + ' м') + ')'),
    link(point))) : [el('li', { className: 'muted' }, 'Місць немає.')]));
  $('detail-visits').replaceChildren(...data.visits.map((visit) => {
    const minutes = Math.round((visit.seen - visit.started) / 60);
    return el('li', {}, el('span', { className: 'grow' }, when(visit.started)), el('small', {}, minutes ? minutes + ' хв' : 'менше хвилини'));
  }));
  $('delete-visitor').textContent = 'Видалити ці дані';
  if (!$('detail').open) $('detail').showModal();
  trackMap = trackMap || makeMap('detail-map');
  $('detail-map').hidden = !trackMap || !data.points.length;
  if (!trackMap || !data.points.length) return;
  trackMap.layer.clearLayers();
  L.polyline(data.points.map((p) => [p.lat, p.lon]), { color: '#1565c0', weight: 2, opacity: .6 }).addTo(trackMap.layer);
  data.points.forEach((point, i) => dot(trackMap, point, i ? '#1565c0' : '#c62828', when(point.at) + ': ' + road(point)));
  fit(trackMap, data.points);
}

// Стовпчики
const STATUSES = { normal: 'звичайний', trusted: 'довірений', blocked: 'заблокований' };
const KINDS = { missing: 'стовпчика немає', number: 'на стовпчику інше число', place: 'стоїть в іншому місці' };
const SOURCES = { osm: 'з OpenStreetMap', shared: 'від користувачів', generated: 'згенерований', computed: 'обчислене місце' };
let reload = () => {};
// Фото стовпчика вантажиться, лише коли видно рядок: у черзі їх буває сотні.
async function loadPhoto(img) {
  try {
    const response = await fetch('/admin/photo?id=' + img.dataset.id, { headers: { authorization: 'Bearer ' + key } });
    if (!response.ok) throw new Error(response.status);
    img.onload = () => URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(await response.blob());
  } catch {
    img.alt = 'Фото не завантажилося';
  }
}
const photos = 'IntersectionObserver' in window ? new IntersectionObserver((seen) => {
  for (const entry of seen) {
    if (!entry.isIntersecting) continue;
    photos.unobserve(entry.target);
    loadPhoto(entry.target);
  }
}, { rootMargin: '300px' }) : null;
function shot(entry) {
  const img = el('img', { alt: 'Фото стовпчика ' + entry.ref + ', ' + entry.km + ' км' });
  img.dataset.id = entry.id;
  const node = el('button', { type: 'button', className: 'shot', title: 'Збільшити чи зменшити фото' }, img);
  node.addEventListener('click', () => node.classList.toggle('big'));
  if (photos) photos.observe(img);
  else loadPhoto(img);
  return node;
}
function renderPosts(posts) {
  photos?.disconnect();
  $('posts').replaceChildren(...(posts.length ? posts.map((entry) => {
    const box = el('input', { type: 'checkbox', value: entry.id });
    box.dataset.sender = entry.sender || '';
    let text = entry.ref + ', ' + entry.km + ' км';
    if (entry.email) text += ', ' + entry.email + (entry.rejected ? ' (відхилено раніше: ' + entry.rejected + ')' : '');
    if (entry.approver && entry.approver !== entry.email) text += ', підтвердив ' + entry.approver;
    if (entry.twin !== undefined) text += ' (увага: такий кілометр уже є за ' + entry.twin + ' м)';
    if (entry.doubt) text += ' ⚠ можливо невірне число: не сходиться зі стовпчиком ' + entry.doubt.km + ' км за ' + entry.doubt.away + ' м' + (entry.doubt.expected !== undefined ? ', тут очікується близько ' + entry.doubt.expected : '') + ' — потрібна перевірка';
    if (!entry.photo && reload === showQueue) text += ', без фото';
    const item = el('li', entry.doubt ? { className: 'doubt' } : {}, box, entry.photo ? shot(entry) : null, el('span', { className: 'grow' }, text), link(entry));
    // Позначає все від того самого відправника за той день.
    if (entry.sender) item.append(button('від ' + entry.sender, () => {
      for (const other of $('posts').querySelectorAll('input')) if (other.dataset.sender === entry.sender) other.checked = true;
    }));
    return item;
  }) : [el('li', { className: 'muted' }, 'Тут порожньо.')]));
}
async function showQueue() {
  const { posts } = await call('/admin/pending');
  reload = showQueue;
  renderPosts(posts);
  say(posts.length ? 'Чекають перевірки: ' + posts.length : 'Черга порожня.');
}
async function showAuto() {
  const { posts } = await call('/admin/auto');
  reload = showAuto;
  renderPosts(posts);
  say('Останні схвалені без вас: ' + posts.length);
}
async function showRoad() {
  const { posts } = await call('/admin/approved?ref=' + encodeURIComponent($('road').value.trim()));
  reload = showRoad;
  renderPosts(posts);
  say('Схвалених на цій трасі: ' + posts.length);
}
const act = (path) => guard(async () => {
  const ids = [...$('posts').querySelectorAll('input:checked')].map((box) => Number(box.value));
  await call(path, { ids });
  await reload();
  badges((await call('/admin/stats')).counts);
});

async function showReports() {
  const { reports } = await call('/admin/reports');
  say(reports.length ? 'Скарги: ' + reports.length : 'Скарг немає.');
  const close = (report, remove) => async () => {
    await call('/admin/report', { id: report.id, remove });
    await showReports();
    badges((await call('/admin/stats')).counts);
  };
  $('report-list').replaceChildren(...reports.map((report) => el('li', {},
    el('span', { className: 'grow' }, report.ref + ', ' + report.km + ' км (' + SOURCES[report.source] + '): ' + KINDS[report.kind] + (report.n > 1 ? ', скарг: ' + report.n : '')),
    link(report),
    report.postId ? button('Прибрати стовпчик', close(report, true), 'danger') : null,
    button('Закрити скаргу', close(report, false)))));
}

async function showMessages() {
  const { messages } = await call('/admin/feedback');
  say(messages.length ? 'Повідомлення: ' + messages.length : 'Повідомлень немає.');
  $('message-list').replaceChildren(...messages.map((message) => el('li', {},
    // У шаблонному рядку сторінки зворотна риска подвоєна, щоб у скрипті лишився перенос.
    el('span', { className: 'grow message' }, message.created + (message.contact ? ', відповісти: ' + message.contact : '') + '\\n' + message.text),
    button('Видалити', async () => {
      if (!confirm('Видалити це повідомлення?')) return;
      await call('/admin/feedback/delete', { id: message.id });
      await showMessages();
      badges((await call('/admin/stats')).counts);
    }, 'danger'))));
}

async function showErrors() {
  const { errors } = await call('/admin/errors');
  say(errors.length ? 'Різних помилок: ' + errors.length : 'Помилок немає.');
  $('error-list').replaceChildren(...errors.map((item) => el('li', {},
    // У шаблонному рядку сторінки зворотна риска подвоєна, щоб у скрипті лишився перенос.
    el('span', { className: 'grow message' },
      item.message + '\\n' + (item.source || 'скрипт') + (item.line ? ':' + item.line : '') + ' · ' + item.device + (item.build ? ' · ' + item.build.slice(-6) : '') +
      '\\nразів: ' + item.n + ', востаннє ' + when(item.last) + (item.n > 1 ? ', вперше ' + when(item.first) : '') + (item.stack ? '\\n' + item.stack : '')),
    button('Видалити', async () => {
      await call('/admin/error/delete', { id: item.id });
      await showErrors();
      badges((await call('/admin/stats')).counts);
    }, 'danger'))));
}

async function showUsers() {
  const { users } = await call('/admin/users');
  say(users.length ? 'Користувачів: ' + users.length : 'Ще ніхто не входив.');
  $('user-list').replaceChildren(...users.map((user) => {
    const select = el('select', {});
    for (const [value, label] of Object.entries(STATUSES)) select.add(new Option(label, value, false, value === user.status));
    select.addEventListener('change', guard(async () => {
      await call('/admin/user', { id: user.id, status: select.value });
      say(user.email + ': ' + STATUSES[select.value]);
    }));
    return el('li', {}, el('span', { className: 'grow' }, user.email + ': схвалено ' + user.approved + ', відхилено ' + user.rejected + ', чекає ' + user.pending), select);
  }));
}

// Заправки від людей; з OpenStreetMap тут їх немає.
let fuelStatus = 'pending';
async function showFuel() {
  const { stations } = await call('/admin/fuel?status=' + fuelStatus);
  say(stations.length ? (fuelStatus === 'pending' ? 'Чекають перевірки: ' : 'Схвалених: ') + stations.length : 'Тут порожньо.');
  const move = (station, path) => async () => {
    await call(path, { ids: [station.id] });
    await showFuel();
    badges((await call('/admin/stats')).counts);
  };
  $('fuel-list').replaceChildren(...stations.map((station) => el('li', {},
    el('span', { className: 'grow' }, (station.name || 'Без назви') + (station.email ? ', ' + station.email : '')),
    link(station),
    fuelStatus === 'pending' ? button('Схвалити', move(station, '/admin/fuel/approve'), 'primary') : null,
    button(fuelStatus === 'pending' ? 'Відхилити' : 'Прибрати', move(station, '/admin/fuel/delete'), 'danger'))));
}

// Дорожні знаки від людей: картинка відкривається на сайті за номером.
let signStatus = 'pending';
async function showSigns() {
  const { signs } = await call('/admin/signs?status=' + signStatus);
  say(signs.length ? (signStatus === 'pending' ? 'Чекають перевірки: ' : 'Схвалених: ') + signs.length : 'Тут порожньо.');
  const move = (sign, path) => async () => {
    await call(path, { ids: [sign.id] });
    await showSigns();
    badges((await call('/admin/stats')).counts);
  };
  $('signs-list').replaceChildren(...signs.map((sign) => el('li', {},
    el('span', { className: 'grow' }, 'Знак ' + sign.code + (sign.name ? ' «' + sign.name + '»' : '') + (sign.course === null ? ', обидва напрямки' : ', напрямок: ' + ['північ', 'пн-схід', 'схід', 'пд-схід', 'південь', 'пд-захід', 'захід', 'пн-захід'][Math.round(sign.course / 45) % 8]) + (sign.email ? ', ' + sign.email : '')),
    el('a', { href: 'https://trasa247.online/signs/' + sign.code + '.svg', target: '_blank', rel: 'noopener noreferrer' }, 'картинка'),
    link(sign),
    signStatus === 'pending' ? button('Схвалити', move(sign, '/admin/signs/approve'), 'primary') : null,
    button(signStatus === 'pending' ? 'Відхилити' : 'Прибрати', move(sign, '/admin/signs/delete'), 'danger'))));
}

async function showSettings() {
  $('generated').checked = (await call('/admin/settings')).generated;
  say('');
}

const TABS = { overview: showStats, visitors: showVisitors, map: showMap, posts: showQueue, fuel: showFuel, signs: showSigns, reports: showReports, messages: showMessages, errors: showErrors, users: showUsers, settings: showSettings };
let current = 'overview';
async function show(tab) {
  current = tab;
  for (const name of Object.keys(TABS)) {
    $('tab-' + name).hidden = name !== tab;
    $('go-' + name).setAttribute('aria-selected', String(name === tab));
  }
  say('Завантажуємо…');
  await TABS[tab]();
}
async function enter() {
  try {
    badges((await call('/admin/stats')).counts);
  } catch (error) {
    // Зламана статистика не має заважати перевіряти стовпчики; прострочений вхід показує форму.
    if (!localStorage.getItem(SESSION)) throw error;
  }
  $('signin').hidden = true;
  $('tools').hidden = false;
  $('signout').hidden = false;
  await show(current);
}

for (const name of Object.keys(TABS)) $('go-' + name).addEventListener('click', guard(() => show(name)));
$('refresh').addEventListener('click', guard(() => show(current)));
$('kind').addEventListener('change', renderVisitors);
$('search').addEventListener('input', renderVisitors);
$('map-days').addEventListener('change', guard(showMap));
$('close-detail').addEventListener('click', () => $('detail').close());
// Перший дотик питає, другий видаляє.
$('delete-visitor').addEventListener('click', guard(async () => {
  if ($('delete-visitor').textContent !== 'Точно видалити?') {
    $('delete-visitor').textContent = 'Точно видалити?';
    return;
  }
  await call('/admin/visitor/delete', { id: opened.id });
  $('detail').close();
  await show(current);
}));
$('find').addEventListener('submit', guard(showRoad));
$('queue').addEventListener('click', guard(showQueue));
for (const status of ['pending', 'approved']) $('signs-' + status).addEventListener('click', guard(() => { signStatus = status; return showSigns(); }));
for (const status of ['pending', 'approved']) $('fuel-' + status).addEventListener('click', guard(() => { fuelStatus = status; return showFuel(); }));
$('auto').addEventListener('click', guard(showAuto));
$('all').addEventListener('click', () => { for (const box of $('posts').querySelectorAll('input')) box.checked = true; });
$('approve').addEventListener('click', act('/admin/approve'));
$('remove').addEventListener('click', act('/admin/delete'));
$('generated').addEventListener('change', guard(async () => {
  const { generated } = await call('/admin/settings', { generated: $('generated').checked });
  say(generated ? 'Згенеровані стовпчики показуються.' : 'Згенеровані стовпчики сховані.');
}));
$('export').addEventListener('click', guard(async () => {
  const data = await call('/admin/export');
  const file = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })), download: 'trasa247-baza.json' });
  file.click();
}));

$('login').addEventListener('submit', guard(async () => {
  say('Перевіряємо…');
  const { token } = await post('/auth/password', { email: $('email').value, password: $('password').value });
  $('password').value = '';
  localStorage.setItem(SESSION, token);
  key = token;
  await enter();
}));
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
$('google')?.addEventListener('click', guard(async () => {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  localStorage.setItem(VERIFIER, verifier);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.assign('/auth/start?to=admin&c=' + challenge);
}));
$('signout').addEventListener('click', guard(async () => {
  await post('/auth/logout', { token: key });
  localStorage.removeItem(SESSION);
  location.reload();
}));
const REASONS = { 'not-owner': 'Це не обліковий запис адміна.', cancelled: 'Вхід скасовано.', google: 'Google не підтвердив вхід, спробуйте ще раз.', busy: 'Забагато нових користувачів, спробуйте завтра.' };
async function start() {
  const back = new URLSearchParams(location.hash.slice(1));
  // Одноразовий дозвіл прибираємо з адреси відразу.
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (back.get('signin-error')) say(REASONS[back.get('signin-error')] ?? 'Вхід не вдався.');
  if (back.get('signin')) {
    const { token } = await post('/auth/redeem', { grant: back.get('signin'), verifier: localStorage.getItem(VERIFIER) ?? '' });
    localStorage.removeItem(VERIFIER);
    localStorage.setItem(SESSION, token);
  }
  // Ключ, збережений попередньою сторінкою, більше не потрібен.
  localStorage.removeItem('trasa247:admin-key');
  key = localStorage.getItem(SESSION) ?? '';
  if (key) await enter();
}
start().catch((error) => say(error.message));
`;

const TAB_NAMES = [['overview', 'Огляд'], ['visitors', 'Відвідувачі'], ['map', 'Карта'], ['posts', 'Стовпчики'], ['fuel', 'Заправки'], ['signs', 'Знаки'], ['reports', 'Скарги'], ['messages', 'Повідомлення'], ['errors', 'Помилки'], ['users', 'Користувачі'], ['settings', 'Налаштування']];

const body = (google) => `
<header><h1>Траса 24/7: адмін</h1><button id="signout" type="button" hidden>Вийти</button></header>
<main>
<p id="status" role="status"></p>
<div id="signin" class="card">
  <form id="login"><input id="email" type="email" autocomplete="username" placeholder="Пошта" required><input id="password" type="password" autocomplete="current-password" placeholder="Пароль" required><button class="primary">Увійти</button></form>
  ${google ? '<p><button id="google" type="button">Увійти через Google</button></p>' : ''}
</div>
<div id="tools" hidden>
  <nav>${TAB_NAMES.map(([id, name]) => `<button id="go-${id}" type="button">${name}${id === 'fuel' ? '<span id="fuel-badge" class="badge" hidden></span>' : ''}${id === 'signs' ? '<span id="signs-badge" class="badge" hidden></span>' : ''}${id === 'posts' ? '<span id="pending-badge" class="badge" hidden></span>' : ''}${id === 'reports' ? '<span id="reports-badge" class="badge" hidden></span>' : ''}${id === 'messages' ? '<span id="messages-badge" class="badge" hidden></span>' : ''}${id === 'errors' ? '<span id="errors-badge" class="badge" hidden></span>' : ''}</button>`).join('')}<button id="refresh" type="button" title="Оновити" aria-label="Оновити">↻</button></nav>

  <section id="tab-overview">
    <div id="tiles" class="tiles"></div>
    <div class="card"><h2>Відвідувачі за 30 днів <small>(жовтим з акаунтом)</small></h2><div id="chart" class="chart"></div><div class="axis"><span id="first-day"></span><span id="last-day"></span></div></div>
    <div class="columns">
      <div class="card"><h2>Траси <small>(відвідувачів)</small></h2><ul id="roads" class="list"></ul></div>
      <div class="card"><h2>Пристрої</h2><ul id="devices" class="list"></ul></div>
      <div class="card"><h2>Країни</h2><ul id="countries" class="list"></ul></div>
    </div>
    <p class="muted">Гість, який не ділиться місцем, щодня рахується як новий. Дані зберігаються 90 днів.</p>
  </section>

  <section id="tab-visitors" hidden>
    <div class="row">
      <select id="kind" aria-label="Кого показати"><option value="all">Усі</option><option value="users">З акаунтом</option><option value="guests">Гості</option><option value="located">З місцем</option></select>
      <input id="search" type="search" placeholder="Пошта, пристрій, країна, траса" class="grow">
      <span id="visitors-count" class="muted"></span>
    </div>
    <div class="card scroll"><table><thead><tr><th>Хто</th><th>Був востаннє</th><th>Візитів</th><th>Пристрій</th><th>Останнє місце</th></tr></thead><tbody id="rows"></tbody></table></div>
  </section>

  <section id="tab-map" hidden>
    <div class="row">
      <select id="map-days" aria-label="За який час"><option value="1">За добу</option><option value="7">За 7 днів</option><option value="30">За 30 днів</option><option value="90">За 90 днів</option></select>
      <span id="map-count" class="muted"></span>
    </div>
    <div id="world" class="map"></div>
    <p class="muted">Останнє відоме місце кожного, хто дозволив ним ділитися. Жовті з акаунтом, зелені гості.</p>
  </section>

  <section id="tab-posts" hidden>
    <form id="find" class="row"><input id="road" placeholder="Траса, напр. М-06" autocomplete="off"><button>Показати схвалені</button><button id="queue" type="button">Черга</button><button id="auto" type="button">Схвалені самі</button></form>
    <div class="row"><button id="all" type="button">Вибрати всі</button><button id="approve" type="button" class="primary">Схвалити вибрані</button><button id="remove" type="button" class="danger">Відхилити вибрані</button></div>
    <div class="card"><ul id="posts" class="list"></ul></div>
  </section>

  <section id="tab-fuel" hidden>
    <div class="row"><button id="fuel-pending" type="button">Черга</button><button id="fuel-approved" type="button">Схвалені</button></div>
    <div class="card"><ul id="fuel-list" class="list"></ul></div>
  </section>

  <section id="tab-signs" hidden>
    <div class="row"><button id="signs-pending" type="button">Черга</button><button id="signs-approved" type="button">Схвалені</button></div>
    <div class="card"><ul id="signs-list" class="list"></ul></div>
  </section>

  <section id="tab-reports" hidden><div class="card"><ul id="report-list" class="list"></ul></div></section>
  <section id="tab-messages" hidden><div class="card"><ul id="message-list" class="list"></ul></div></section>
  <section id="tab-errors" hidden><div class="card"><ul id="error-list" class="list"></ul></div></section>
  <section id="tab-users" hidden><div class="card"><ul id="user-list" class="list"></ul></div></section>

  <section id="tab-settings" hidden>
    <div class="card"><label class="row"><input id="generated" type="checkbox"> Показувати всім згенеровані стовпчики</label><button id="export" type="button">Завантажити копію бази стовпчиків</button></div>
  </section>
</div>
</main>
<dialog id="detail" aria-labelledby="detail-title">
  <div class="row"><h2 id="detail-title" class="grow"></h2><button id="close-detail" type="button">Закрити</button></div>
  <p id="detail-about" class="muted"></p>
  <div id="detail-map" class="map" hidden></div>
  <h2>Де був</h2><ul id="detail-points" class="list"></ul>
  <h2>Візити</h2><ul id="detail-visits" class="list"></ul>
  <p><button id="delete-visitor" type="button" class="danger">Видалити ці дані</button></p>
</dialog>`;

// appUrl: звідси беруться файли карти (vendor/leaflet). Без нього сторінка працює без карт.
export function adminPage({ google, appUrl }) {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  let site = '';
  try {
    site = appUrl ? new URL(appUrl).origin : '';
  } catch {
    // Зіпсована адреса не має ламати вхід.
  }
  const assets = site ? new URL('vendor/', appUrl).href : '';
  const page = `<!doctype html>
<html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Траса 24/7: адмін</title>
${assets ? `<link rel="stylesheet" href="${assets}leaflet.css">` : ''}
<style>${STYLE}</style>
${body(google)}
${assets ? `<script nonce="${nonce}" src="${assets}leaflet.js"></script>` : ''}
<script nonce="${nonce}">${SCRIPT}</script>
</html>`;
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' ${site}; img-src data: ${site} https://tile.openstreetmap.org blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}
