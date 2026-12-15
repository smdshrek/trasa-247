// Фото стовпчиків, що чекають на надсилання. У localStorage їм не місце (квота близько 5 МБ
// на все), тому вони лежать в IndexedDB за часом запису й зникають після відправки чи видалення.
// Будь-яка невдача сховища не ламає запис: стовпчик тоді надішлеться без фото.

const NAME = 'trasa247-photos';
const STORE = 'photos';
// П'ять фото по 300 КБ: небагато для телефона, а більше поспіль без зв'язку рідко знімають.
export const MAX_WAITING = 5;

let opened = null;
function open() {
  opened ??= new Promise((done, fail) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error);
  }).catch((error) => {
    opened = null;
    throw error;
  });
  return opened;
}

async function run(mode, work) {
  const db = await open();
  return new Promise((done, fail) => {
    const transaction = db.transaction(STORE, mode);
    const request = work(transaction.objectStore(STORE));
    transaction.oncomplete = () => done(request?.result);
    transaction.onerror = transaction.onabort = () => fail(transaction.error);
  });
}

// true, якщо фото відкладено. false: сховище недоступне або вже повне.
export async function keepPhoto(time, photo) {
  try {
    const count = await run('readonly', (store) => store.count());
    if (count >= MAX_WAITING) return false;
    await run('readwrite', (store) => store.put(photo, time));
    return true;
  } catch {
    return false;
  }
}

export async function readPhoto(time) {
  try {
    return (await run('readonly', (store) => store.get(time))) ?? null;
  } catch {
    return null;
  }
}

export async function dropPhoto(time) {
  try {
    await run('readwrite', (store) => store.delete(time));
  } catch {
    // Нема сховища, то й нема чого видаляти.
  }
}

// Прибирає фото записів, яких уже немає (видалені, замінені повторним записом).
export async function keepOnly(times) {
  try {
    const keys = await run('readonly', (store) => store.getAllKeys());
    const extra = keys.filter((key) => !times.has(key));
    if (extra.length) await run('readwrite', (store) => extra.forEach((key) => store.delete(key)));
  } catch {
    // Наступна спроба буде за наступного надсилання.
  }
}
