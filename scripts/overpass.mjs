// Запит до Overpass API з повторами: публічний сервер часто переповнений, тому при невдачі
// пробуємо інші дзеркала, а після кола невдач чекаємо довше.
export const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const sleepSeconds = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// Залежності передаються параметрами, щоб тест міг обійтися без мережі й очікування.
export async function overpass(query, { mirrors = MIRRORS, rounds = 4, fetchImpl = fetch, sleep = sleepSeconds, log = console.log } = {}) {
  let lastError;
  for (let round = 0; round < rounds; round++) {
    for (const url of mirrors) {
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'User-Agent': 'generic-data-script/1.0' },
          body: new URLSearchParams({ data: query }),
          // Запит сам має ліміт 180 с на боці сервера; цей ліміт лише не дає зависнути на мертвому з'єднанні.
          signal: AbortSignal.timeout(330_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        if (json.remark) throw new Error(json.remark);
        // Дзеркало без даних про країну відповідає порожнім списком: жоден наш запит такого не чекає.
        if (!json.elements?.length) throw new Error('порожня відповідь');
        return json.elements;
      } catch (error) {
        lastError = new Error(`${new URL(url).host}: ${error.message}`, { cause: error });
        log(`${lastError.message}. Пробую інше дзеркало.`);
        await sleep(5);
      }
    }
    if (round < rounds - 1) {
      const wait = 30 * 2 ** round;
      log(`Усі дзеркала недоступні. Повтор через ${wait} с.`);
      await sleep(wait);
    }
  }
  throw lastError;
}
