// Запит до Overpass API з повторами: публічний сервер часто переповнений.
export async function overpass(query) {
  for (let wait = 30; ; wait *= 2) {
    try {
      const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'User-Agent': 'generic-data-script/1.0' },
        body: new URLSearchParams({ data: query }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (json.remark) throw new Error(json.remark);
      return json.elements;
    } catch (error) {
      if (wait > 480) throw error;
      console.log(`${error.message}. Повтор через ${wait} с.`);
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
  }
}
