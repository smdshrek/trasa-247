// «Мої стовпчики»: записані на цьому пристрої, їхнє надсилання в спільну базу й вивантаження.
import { readSaved, addSaved, updateSaved, removeSaved, verdict, exportText } from './field.js';
import { sharing, sendPost, sendFailure } from './shared.js';
import { PHOTO_NOTES } from './photo.js';
import { t, tt, onLangChange } from './i18n.js';
import { keepPhoto, readPhoto, dropPhoto, keepOnly } from './photo-store.js';

const $ = (id) => document.getElementById(id);

const sharedState = ({ share, sent, photo }) => {
  if (!sharing || !share) return '';
  if (sent === 'sent') return ` ${t('mine.sent')}${photo && PHOTO_NOTES[photo] ? ` ${PHOTO_NOTES[photo]}` : ''}`;
  if (sent === 'refused') return ` ${t('mine.refused')}`;
  const waiting = photo === 'waiting' ? 'mine.waitingPhoto' : 'mine.waiting';
  return ` ${sendFailure() ? t(`${waiting}Why`, { why: sendFailure() }) : t(waiting)}`;
};

// Записи, фото яких ще чекає відправки (поле photo: 'waiting').
const waitingPhotos = () => readSaved().filter((p) => p.photo === 'waiting');

// section: стовпчики траси на карті, щоб перемалювати їх після видалення запису.
export function initSaved(section) {
  // Фото, вибрані за цей запуск: так вони надсилаються, навіть якщо відкласти їх в IndexedDB не вдалося.
  const fresh = new Map();
  // Фото, які відкласти не вдалося (сховище недоступне чи повне): живуть лише до закриття.
  const unkept = new Set();
  // Хто чекає, чим закінчилося надсилання фото (за часом запису), і самі пояснення (tt з i18n.js).
  const waiters = new Map();
  const notes = new Map();
  const tell = (time, text) => {
    waiters.get(time)?.(text);
    waiters.delete(time);
  };

  // photo: data:-адреса JPEG, лише коли людина ділиться стовпчиком. Без share фото відкидається.
  function keepPost({ ref, km, position, extra, share, photo = null }) {
    const withPhoto = sharing && share && photo ? { photo: 'waiting' } : {};
    // Без поля share лишаються позначки, про які ще не питали.
    const entry = { time: new Date().toISOString(), ref, km, ...position, ...extra, ...(sharing ? { share } : {}), ...withPhoto };
    const before = waitingPhotos().map((p) => p.time);
    addSaved(entry);
    // Повторний запис того самого стовпчика замінює попередній: його фото вже не потрібне.
    const left = new Set(readSaved().map((p) => p.time));
    for (const time of before) if (!left.has(time)) dropPhoto(time);
    if (withPhoto.photo) {
      fresh.set(entry.time, photo);
      // Обіцянку заводимо одразу: відповідь сервера може прийти раніше, ніж про неї спитають.
      notes.set(entry.time, new Promise((done) => waiters.set(entry.time, done)));
      keepPhoto(entry.time, photo).then((kept) => {
        if (!kept) unkept.add(entry.time);
        sendWaiting();
      });
    } else if (entry.share) sendWaiting();
    navigator.vibrate?.(60);
    renderSaved();
    return entry;
  }

  // Обіцянка пояснення про фото цього запису: що з ним сталося після першої спроби надіслати.
  const photoNote = (time) => notes.get(time) ?? Promise.resolve('');

  // Надсилає позначки, якими користувач вирішив поділитися. Без зв'язку вони чекають.
  let sendingNow = false;
  let again = false;
  // Відгалуження (М-10-01) старий сервер відхиляв: такі пробуємо ще раз, по разу за запуск.
  const resent = new Set();
  const refusedBranch = (p) => p.sent === 'refused' && /^[МНР]-\d\d-\d\d$/.test(p.ref) && !resent.has(p.time);
  async function sendWaiting() {
    if (!sharing) return;
    // Новий запис під час надсилання інших не повинен чекати наступного запуску.
    if (sendingNow) return void (again = true);
    sendingNow = true;
    const tried = new Set();
    try {
      do {
        again = false;
        for (;;) {
          const entry = readSaved().find((p) => p.share && (!p.sent || refusedBranch(p)) && !tried.has(p.time));
          if (!entry) break;
          tried.add(entry.time);
          if (entry.sent) resent.add(entry.time);
          const waiting = entry.photo === 'waiting';
          const photo = waiting ? fresh.get(entry.time) ?? (await readPhoto(entry.time)) : null;
          const { outcome, photo: fate } = await sendPost(entry, photo);
          if (outcome === 'later') {
            if (waiting) {
              const offline = photo ? 'mine.offlinePhoto' : 'mine.offline';
              const fragile = unkept.has(entry.time);
              tell(entry.time, () => (fragile ? `${t(offline)} ${t('mine.fragile')}` : t(offline)));
            }
            break;
          }
          const patch = { sent: outcome };
          if (waiting) {
            patch.photo = outcome !== 'sent' ? 'dropped' : photo ? fate : 'lost';
            fresh.delete(entry.time);
            await dropPhoto(entry.time);
            tell(entry.time, tt(`photo.${patch.photo}`));
          }
          updateSaved(entry.time, patch);
        }
      } while (again);
      // Фото записів, яких уже немає, лежали б даремно. Сховище відкриваємо, лише якщо фото взагалі були.
      if (readSaved().some((p) => p.photo)) await keepOnly(new Set(waitingPhotos().map((p) => p.time)));
    } finally {
      sendingNow = false;
    }
    renderSaved();
  }
  addEventListener('online', sendWaiting);
  addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sendWaiting());

  function renderSaved() {
    const list = readSaved();
    $('share-all').hidden = !sharing || !list.some((p) => p.share === undefined);
    $('mine').hidden = !list.length;
    $('mine-count').textContent = list.length;
    $('mine-list').replaceChildren(
      ...list.reverse().map((entry) => {
        const item = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = t('mine.item', { ref: entry.ref, km: entry.km, verdict: verdict(entry), shared: sharedState(entry) });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'outline';
        remove.textContent = t('mine.delete');
        // Перший дотик питає, другий видаляє: щоб не стерти випадково.
        let asked = false;
        remove.addEventListener('click', () => {
          if (!asked) {
            asked = true;
            remove.textContent = t('mine.sure');
            return;
          }
          removeSaved(entry.time);
          if (entry.photo === 'waiting') {
            fresh.delete(entry.time);
            dropPhoto(entry.time);
          }
          renderSaved();
          if (section.current()) section.showSection(section.current().ref);
        });
        item.append(label, remove);
        return item;
      }),
    );
  }

  // Позначене раніше йде в спільну базу лише після окремого натискання.
  $('share-all').addEventListener('click', () => {
    for (const entry of readSaved()) if (entry.share === undefined) updateSaved(entry.time, { share: true });
    renderSaved();
    sendWaiting();
  });

  onLangChange(renderSaved);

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

  return { keepPost, sendWaiting, renderSaved, photoNote };
}
