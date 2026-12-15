// Сповіщення адміністраторам у Telegram. Лише власний сервер: worker.js бачить env.notify і більше нічого.
// Сповіщення ніколи не ламає основну роботу: збій лише потрапляє в журнал (без ключа бота).
const API = 'https://api.telegram.org';
const MAX_TEXT = 3500; // у Telegram межа 4096 знаків
const PAUSE = 400; // мс між повідомленнями: Telegram дозволяє близько одного в секунду в один чат
const WINDOW = 60000; // мс
const PER_WINDOW = 15; // більше за хвилину не шлемо, решту підсумовуємо одним рядком

// chats: ідентифікатори чатів адмінів (кожен адмін спершу натискає Start у боті).
// base: адреса сервера, за якою відкривається /admin.
export function makeNotifier({ token, chats, base, send = fetch, now = Date.now, pause = PAUSE }) {
  const ids = (Array.isArray(chats) ? chats : String(chats ?? '').split(','))
    .map((id) => String(id).trim()).filter(Boolean);
  if (!token || !ids.length) return null;

  const quiet = new Map(); // ключ повторюваної події → час, до якого мовчимо
  let queue = Promise.resolve();
  let windowStart = now();
  let sent = 0;
  let dropped = 0;

  const deliver = async (text) => {
    for (const chat of ids) {
      try {
        const response = await send(`${API}/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) console.error('Telegram відмовив:', response.status);
      } catch (error) {
        // error.message може містити адресу з ключем бота, тому пишемо лише вид помилки.
        console.error('Telegram недоступний:', error.name);
      }
    }
    if (pause) await new Promise((done) => setTimeout(done, pause));
  };

  // text: звичайний текст без розмітки; admin: додати посилання на /admin;
  // key і every (мс): однакову подію з таким ключем шлемо не частіше ніж раз на every.
  function notify(text, { admin = false, key, every = 0 } = {}) {
    const at = now();
    if (key && every) {
      if ((quiet.get(key) ?? 0) > at) return;
      quiet.set(key, at + every);
      if (quiet.size > 200) for (const [name, until] of quiet) if (until <= at) quiet.delete(name);
    }
    if (at - windowStart >= WINDOW) {
      windowStart = at;
      sent = 0;
      if (dropped) {
        const missed = dropped;
        dropped = 0;
        queue = queue.then(() => deliver(`⚠️ За хвилину було забагато подій: ще ${missed} не показано. Дивіться /admin.`));
      }
    }
    if (sent >= PER_WINDOW) {
      dropped += 1;
      return;
    }
    sent += 1;
    let message = String(text).slice(0, MAX_TEXT);
    if (admin && base) message += `\n${base}/admin`;
    queue = queue.then(() => deliver(message));
  }
  // Для тестів і завершення роботи: дочекатися, поки все надіслано.
  notify.flush = () => queue;
  return notify;
}
