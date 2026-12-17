// Підозра, що число на стовпчику не збігається з місцем: порівнюємо зі схваленими сусідами тієї самої траси.
// Дорога не коротша за пряму лінію і не нескінченно звивиста, тож різниця кілометрів
// мусить лежати між цими двома межами. Геометрії доріг тут немає, тому межі широкі:
// краще не помітити дрібницю, ніж засипати адміна хибними тривогами.

const NEAR = 3; // з якою кількістю найближчих сусідів порівнювати
const REACH = 60000; // далі за цю відстань по прямій сусідів не беремо, м
const SHORT = 0.85; // кілометрів по дорозі менше, ніж 85% прямої лінії, не буває
const SHORT_SLACK = 400; // м, похибка координат і стовпчика
const WINDING = 2; // дорога вдвічі довша за пряму лінію — вже дуже звивиста
const WINDING_SLACK = 1000; // м

function meters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// Чи вкладається різниця кілометрів у те, що можливо для такої прямої відстані.
function fits(straight, kmGap) {
  const road = kmGap * 1000;
  return road >= straight * SHORT - SHORT_SLACK && road <= straight * WINDING + WINDING_SLACK;
}

// post: { km, lat, lon }; approved: схвалені стовпчики тієї самої траси.
// Повертає null, якщо все сходиться або порівнювати нема з чим, інакше
// { km, away, expected? }: суперечний сусід (його число й відстань по прямій, м)
// та, якщо вдалося, яке число очікується в цьому місці.
export function doubt(post, approved) {
  const around = approved
    .filter((other) => other.km !== post.km)
    .map((other) => ({ other, away: meters(post, other) }))
    .filter((entry) => entry.away <= REACH)
    .sort((a, b) => a.away - b.away)
    .slice(0, NEAR);
  const bad = around.find(({ other, away }) => !fits(away, Math.abs(other.km - post.km)));
  if (!bad) return null;
  const result = { km: bad.other.km, away: Math.round(bad.away) };
  const expected = expectedKm(post, around);
  if (expected !== null) result.expected = expected;
  return result;
}

// Місце між двома сусідами з різними числами: число розподіляється пропорційно відстані до них.
function expectedKm(post, around) {
  for (let i = 0; i < around.length; i++) {
    for (let j = i + 1; j < around.length; j++) {
      const [a, b] = [around[i], around[j]];
      if (a.other.km === b.other.km) continue;
      const span = meters(a.other, b.other);
      // Точка лежить між ними, якщо відстані до них складаються в відстань між ними.
      if (Math.abs(a.away + b.away - span) > span * 0.15 + 300) continue;
      const share = a.away / (a.away + b.away);
      return Math.round((a.other.km + (b.other.km - a.other.km) * share) * 10) / 10;
    }
  }
  return null;
}
