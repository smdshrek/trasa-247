// Обчислення без сторінки: траса й кілометр у точці, згенеровані стовпчики
// і перевірка числа, яке людина ввела зі стовпчика.
import { buildGraph, locateWith, fillSection, guessSection, haversine, closestOnRoad, checkKm } from './geo.js';
import { loadNear, config } from './shared.js';
import { roadAt, roadAround, roadLines, roadStart, surroundings, postsOnRoad } from './data.js';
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

// Дорога траси цілком: на неї лягають орієнтовні стовпчики, коли відомих замало.
const wholeRoads = new Map();
const wholeRoad = (ref) => {
  if (!wholeRoads.has(ref)) wholeRoads.set(ref, roadLines(ref).then((lines) => buildGraph(lines)));
  return wholeRoads.get(ref);
};

// Стовпчики всієї траси: пораховані за відомими, а коли відомих менше двох — орієнтовні, від початку
// траси (з одним відомим стовпчиком він задає напрямок і зсув). Орієнтовні мають guessed: true.
export async function fillRoad(ref, known) {
  if (known.length >= 2) return { ...(await fillSection(known, roadGraph(ref))), guessed: false };
  const posts = guessSection(await wholeRoad(ref), await roadStart(ref), known[0] ?? null);
  return { posts, gaps: [], guessed: posts.length > 0 };
}

// Згенеровані стовпчики всієї траси, якщо власник їх не вимкнув.
export async function generatedPosts(ref) {
  if (!config().generated) return [];
  const { posts, guessed } = await fillRoad(ref, await postsOnRoad(ref));
  return posts.map((p) => ({ ...p, ref, calculated: true, ...(guessed && { guessed }) }));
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
