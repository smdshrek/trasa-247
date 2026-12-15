// «Мої стовпчики»: записані на цьому пристрої, їхнє надсилання в спільну базу й вивантаження.
import { readSaved, addSaved, updateSaved, removeSaved, verdict, exportText } from './field.js';
import { sharing, sendPost, sendFailure } from './shared.js';

const $ = (id) => document.getElementById(id);

const sharedState = ({ share, sent }) => {
  if (!sharing || !share) return '';
  if (sent === 'sent') return ' Надіслано в спільну базу.';
  if (sent === 'refused') return ' Спільна база цей стовпчик не прийняла.';
  return sendFailure() ? ` Чекає на надсилання (${sendFailure()}).` : ' Чекає на надсилання.';
};

// section: стовпчики траси на карті, щоб перемалювати їх після видалення запису.
export function initSaved(section) {
  function keepPost({ ref, km, position, extra, share }) {
    // Без поля share лишаються позначки, про які ще не питали.
    const entry = { time: new Date().toISOString(), ref, km, ...position, ...extra, ...(sharing ? { share } : {}) };
    addSaved(entry);
    if (entry.share) sendWaiting();
    navigator.vibrate?.(60);
    renderSaved();
    return entry;
  }

  // Надсилає позначки, якими користувач вирішив поділитися. Без зв'язку вони чекають.
  let sendingNow = false;
  // Відгалуження (М-10-01) старий сервер відхиляв: такі пробуємо ще раз, по разу за запуск.
  const resent = new Set();
  const refusedBranch = (p) => p.sent === 'refused' && /^[МНР]-\d\d-\d\d$/.test(p.ref) && !resent.has(p.time);
  async function sendWaiting() {
    if (!sharing || sendingNow) return;
    sendingNow = true;
    const tried = new Set();
    try {
      for (;;) {
        const entry = readSaved().find((p) => p.share && (!p.sent || refusedBranch(p)) && !tried.has(p.time));
        if (!entry) break;
        tried.add(entry.time);
        if (entry.sent) resent.add(entry.time);
        const outcome = await sendPost(entry);
        if (outcome === 'later') break;
        updateSaved(entry.time, { sent: outcome });
      }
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
        const text = document.createElement('span');
        text.textContent = `${entry.ref}, ${entry.km} км. ${verdict(entry)}${sharedState(entry)}`;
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
          if (section.current()) section.showSection(section.current().ref);
        });
        item.append(text, remove);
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

  return { keepPost, sendWaiting, renderSaved };
}
