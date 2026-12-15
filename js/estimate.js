// Обчислення без сторінки: траса й кілометр у точці, згенеровані стовпчики
// і перевірка числа, яке людина ввела зі стовпчика.
import { buildGraph, locateWith, fillSection, haversine, closestOnRoad, checkKm } from './geo.js';
import { loadNear, config } from './shared.js';
import { roadAt, roadAround, surroundings, postsOnRoad } from './data.js';

// Дорога між двома стовпчиками траси та ще around метрів довкола.
export const roadGraph = (ref) => async (low, high, around = 0) => {
  const middle = { lat: (low.lat + high.lat) / 2, lon: (low.lon + high.lon) / 2 };
  return buildGraph(await roadAround(middle, ref, Math.round(haversine(low, high) / 2 + around + 5000)));
};

// Траса поруч і кілометр на ній, наскільки це можна визначити.
export async function estimate(position) {
  const ref = await roadAt(position);
  if (!ref) return { ref: null, found: null };
  await loadNear(position, ref);
  const { ways, posts } = await surroundings(position, ref);
  const graph = buildGraph(ways);
  const found = locateWith(graph, position, posts);
  if (found?.sure) return { ref, found };
  return { ref, found: locateWith(graph, position, posts, await generatedPosts(ref)) };
}

// Згенеровані стовпчики всієї траси, якщо власник їх не вимкнув.
export async function generatedPosts(ref) {
  const known = await postsOnRoad(ref);
  if (!config().generated || known.length < 2) return [];
  const { posts } = await fillSection(known, roadGraph(ref));
  return posts.map((p) => ({ ...p, ref, calculated: true }));
}

export function doubtText(km, { expected, post, meters }) {
  const about = expected.length
    ? `За сусідніми стовпчиками тут приблизно ${expected.join(' або ')} км, а ви ввели ${km}.`
    : `Число ${km} не сходиться із сусіднім стовпчиком.`;
  const source = post.own ? 'ваш запис' : post.shared ? 'зі спільної бази' : 'з карти';
  const distance = meters < 950 ? `${Math.max(1, Math.round(meters / 100)) * 100} м` : `${(meters / 1000).toFixed(1)} км`;
  const own = post.own ? ' Якщо помиляється той запис, видаліть його в «Мої стовпчики».' : '';
  return `${about} Стовпчик ${post.km} км (${source}) стоїть за ${distance} по дорозі.${own} Якщо на стовпчику справді ${km}, натисніть «Все одно зберегти».`;
}

// Ставить стовпчик на саму дорогу (щоб неточність не заважала обчисленням)
// і перевіряє число за сусідніми: помилка зсуне всі згенеровані стовпчики.
export async function checkPost(position, ref, km, { via, confirmed } = {}) {
  const ways = await roadAround(position, ref, 1000);
  const spot = closestOnRoad(ways, position);
  if (via === 'map' && ways.length && !spot) return { far: true };
  let doubt = null;
  if (ways.length && !confirmed) {
    await loadNear(position, ref);
    const around = await surroundings(position, ref);
    doubt = checkKm(buildGraph(around.ways), spot ?? position, km, around.posts);
  }
  return { ways, spot: spot ?? position, doubt };
}
