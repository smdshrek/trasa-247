// Додавання прямо з режиму водіння: камера, переїзд, заправка чи будь-який знак у тому місці,
// де натиснули. Камера й переїзд зберігаються як знаки водіїв (5.76 і 1.28).
import { sharing, sendSign, sendFuel } from './shared.js';
import { PLACE, suggestPlace } from './signs.js';
import { t } from './i18n.js';

const $ = (id) => document.getElementById(id);

// capture(): { position, course } у мить натискання або null, коли точного місця немає.
// catalogue(onChoose): відкрити каталог знаків.
export function initDriveAdd({ capture, note, catalogue }) {
  let at = null; // місце й напрямок, поки відкрита картка
  let code = null; // вибраний знак населеного пункту, якому ще треба назву

  function close() {
    at = code = null;
    $('drive-add-card').hidden = true;
    if ($('sign-dialog').open) $('sign-dialog').close();
  }

  async function send(kind, request) {
    close();
    note(t('common.sending'));
    const outcome = await request;
    const texts = kind === 'fuel'
      ? { sent: 'fuel.sent', known: 'fuel.known', limit: 'fuel.limit', blocked: 'fuel.blocked', failed: 'fuel.failed' }
      : { sent: 'sign.sent', known: 'sign.known', limit: 'sign.limit', blocked: 'sign.blocked', failed: 'sign.failed' };
    note(t(texts[outcome] ?? texts.failed));
  }

  const sign = (chosen, place, name = '') => send('sign', sendSign(place.position, chosen, name, place.course));

  async function chosen(picked) {
    const place = at;
    if (!place) return;
    if (!PLACE.test(picked)) return void sign(picked, place);
    code = picked;
    $('drive-add-options').hidden = true;
    $('drive-add-name-row').hidden = false;
    $('drive-add-name').value = '';
    const name = await suggestPlace(place.position);
    if (at === place && !$('drive-add-name').value) $('drive-add-name').value = name;
  }

  $('drive-add').hidden = !sharing;
  $('drive-add').addEventListener('click', () => {
    const place = capture();
    if (!place) return;
    close();
    at = place;
    $('drive-add-options').hidden = false;
    $('drive-add-name-row').hidden = true;
    $('drive-mark-card').hidden = $('sos-card').hidden = true;
    $('drive-add-card').hidden = false;
  });
  $('drive-add-cam').addEventListener('click', () => at && sign('5.76', at));
  $('drive-add-rail').addEventListener('click', () => at && sign('1.28', at));
  $('drive-add-fuel').addEventListener('click', () => at && send('fuel', sendFuel(at.position, '')));
  $('drive-add-sign').addEventListener('click', () => catalogue(chosen));
  $('drive-add-card').addEventListener('submit', (event) => {
    event.preventDefault();
    if (at && code) sign(code, at, $('drive-add-name').value.trim());
  });
  $('drive-add-cancel').addEventListener('click', close);
  for (const other of ['drive-mark', 'drive-sos']) $(other).addEventListener('click', close);

  return { close };
}
