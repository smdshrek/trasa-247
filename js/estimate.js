// Обчислення без сторінки: траса й кілометр у точці, згенеровані стовпчики
// і перевірка числа, яке людина ввела зі стовпчика.
import { buildGraph, locateWith, fillSection, haversine, closestOnRoad, checkKm } from './geo.js';
import { loadNear, config } from './shared.js';
import { roadAt, roadAround, surroundings, postsOnRoad } from './data.js';
import { t, metres, km as kilometres } from './i18n.js';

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
    ? t('doubt.expected', { expected: expected.join(` ${t('common.or')} `), km })
    : t('doubt.mismatch', { km });
  const source = t(post.own ? 'doubt.own' : post.shared ? 'doubt.shared' : 'doubt.map');
  const distance = meters < 950 ? metres(Math.max(1, Math.round(meters / 100)) * 100) : kilometres((meters / 1000).toFixed(1));
  const own = post.own ? ` ${t('doubt.ownWrong')}` : '';
  return `${about} ${t('doubt.post', { km: post.km, source, distance })}${own} ${t('doubt.confirm', { km })}`;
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
