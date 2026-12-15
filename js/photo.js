// Фото стовпчика перед надсиланням у спільну базу. Перекодування через канву обов'язкове:
// воно відкидає EXIF разом із GPS, моделлю телефона й часом, а сервер метаданих не чистить.
// Чиста логіка (розміри, ступені якості, розбір відповіді) не торкається сторінки, тож її видно в тестах.

export const MAX_SIDE = 1280;
// Сервер приймає до 400 КБ; запас лишаємо на повільний зв'язок у дорозі.
export const TARGET_BYTES = 300 * 1024;
// Спершу поступаємося якістю, потім розміром: напис на стовпчику має лишатися читабельним.
export const STEPS = [
  [1280, 0.8], [1280, 0.7], [1280, 0.6],
  [1024, 0.6], [1024, 0.5], [800, 0.5], [640, 0.5], [480, 0.4],
];

// Розмір, у який уписується зображення: довша сторона не більша за max, менше не збільшуємо.
export function fitSize(width, height, max = MAX_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// Скільки байтів дасть base64 із data:-адреси після декодування.
export function dataUrlBytes(url) {
  const data = url.slice(url.indexOf(',') + 1);
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length * 3) / 4 - padding;
}

// encode(side, quality) повертає data:-адресу JPEG або null. Беремо перший ступінь, що вліз.
// Якщо кодувати не вдалося зовсім (null), далі пробувати марно.
export async function shrink(encode, steps = STEPS, limit = TARGET_BYTES) {
  for (const [max, quality] of steps) {
    const url = await encode(max, quality);
    if (!url) return null;
    if (dataUrlBytes(url) <= limit) return url;
  }
  return null;
}

// Що сталося з фото за відповіддю сервера на стовпчик із фото.
// saved: чекає перевірки; limit: на сьогодні фото досить; known: такий стовпчик уже є;
// off: сервер фото не приймає (або старий сервер, що поле не знає).
export function photoFate(data) {
  return ['saved', 'limit', 'known', 'off'].includes(data?.photo) ? data.photo : 'off';
}

// Пояснення для людини. bad: сервер фото не прийняв, стовпчик пішов без нього;
// lost: фото не дочекалося відправки (закрили застосунок, а відкласти його не вдалося).
export const PHOTO_NOTES = {
  saved: 'Фото надіслано разом зі стовпчиком, його побачать після перевірки.',
  limit: 'Фото не додалося: на сьогодні фото досить. Стовпчик надіслано без нього.',
  known: 'Такий стовпчик уже є в спільній базі, тож фото не знадобилося.',
  off: 'Фото не додалося: сервер зараз фото не приймає. Стовпчик надіслано без нього.',
  bad: 'Фото не підійшло серверу, тому стовпчик надіслано без нього.',
  lost: 'Фото не дочекалося відправки, стовпчик надіслано без нього.',
  dropped: 'Спільна база не прийняла стовпчик, тож фото теж не надіслано.',
};

// Відкриває вибраний файл з урахуванням повороту з EXIF (телефон часто пише кадр боком).
async function decode(file) {
  if (globalThis.createImageBitmap) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Деякі браузери не знають цього параметра: нижче звичайне <img>, воно теж повертає кадр.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Готує фото до надсилання: JPEG без метаданих, не більше TARGET_BYTES. null, якщо не вийшло.
export async function preparePhoto(file) {
  const image = await decode(file);
  const width = image.width || image.naturalWidth;
  const height = image.height || image.naturalHeight;
  if (!width || !height) return null;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  try {
    return await shrink((max, quality) => {
      const size = fitSize(width, height, max);
      canvas.width = size.width;
      canvas.height = size.height;
      // Прозорі місця (PNG) у JPEG стали б чорними.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(image, 0, 0, size.width, size.height);
      const url = canvas.toDataURL('image/jpeg', quality);
      // Браузер без кодувальника JPEG мовчки віддає PNG: такого сервер не прийме.
      return url.startsWith('data:image/jpeg') ? url : null;
    });
  } finally {
    image.close?.();
    canvas.width = canvas.height = 0;
  }
}
