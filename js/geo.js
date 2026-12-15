// Чиста геометрія: прив'язка точок до дороги та обчислення кілометра. Без DOM і мережі.

const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
  const s =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// Відстань від точки p до відрізка ab і положення проєкції на ньому (t від 0 до 1).
function project(p, a, b) {
  const kx = Math.cos(rad(p.lat)) * rad(1) * R;
  const ky = rad(1) * R;
  const ax = (a.lon - p.lon) * kx, ay = (a.lat - p.lat) * ky;
  const bx = (b.lon - p.lon) * kx, by = (b.lat - p.lat) * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return { t, dist: Math.hypot(ax + t * dx, ay + t * dy) };
}

// Найменша відстань від точки до ламаної, у метрах.
export function distanceToLine(p, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, project(p, line[i - 1], line[i]).dist);
  return best;
}

// Прибирає точки, що відхиляються від прямої менше ніж на tolerance метрів (Дуглас-Пекер).
// Кінці та точки, для яких keep повертає true, лишаються.
export function simplify(line, tolerance, keep = () => false) {
  const kept = line.map((p, i) => i === 0 || i === line.length - 1 || keep(p));
  const stack = [];
  for (let i = 1, from = 0; i < line.length; i++) {
    if (!kept[i]) continue;
    stack.push([from, i]);
    from = i;
  }
  while (stack.length) {
    const [from, to] = stack.pop();
    let far = 0, at = 0;
    for (let i = from + 1; i < to; i++) {
      const { dist } = project(line[i], line[from], line[to]);
      if (dist > far) [far, at] = [dist, i];
    }
    if (far > tolerance) {
      kept[at] = true;
      stack.push([from, at], [at, to]);
    }
  }
  return line.filter((_, i) => kept[i]);
}

// Найближча до p точка на дорогах у межах radius метрів, або null.
export function closestOnRoad(ways, p, radius = 100) {
  let best = null, closest = radius;
  for (const way of ways) {
    for (let i = 1; i < way.length; i++) {
      const a = way[i - 1], b = way[i];
      const { t, dist } = project(p, a, b);
      if (dist <= closest) {
        closest = dist;
        best = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
      }
    }
  }
  return best;
}

const key = (p) => `${p.lat.toFixed(7)},${p.lon.toFixed(7)}`;

// ways: масив ламаних [{lat, lon}, ...]. Кінці ліній, ближчі за stitch метрів, з'єднуються,
// щоб невеликі розриви (розв'язки, кільця без номера) не рвали дорогу.
// Довші розриви, до bridge метрів, з'єднуються лише там, де інакше дорога розпадається на частини.
export function buildGraph(ways, stitch = 200, bridge = 500) {
  const points = new Map();
  const edges = new Map();
  const segments = [];
  const ends = [];
  const add = (p) => {
    const k = key(p);
    if (!points.has(k)) {
      points.set(k, p);
      edges.set(k, []);
    }
    return k;
  };
  const link = (a, b, len) => {
    edges.get(a).push([b, len]);
    edges.get(b).push([a, len]);
  };
  ways.forEach((way, w) => {
    for (let i = 1; i < way.length; i++) {
      const a = add(way[i - 1]), b = add(way[i]);
      const len = haversine(way[i - 1], way[i]);
      link(a, b, len);
      segments.push({ a, b, len, w });
    }
    if (way.length > 1) ends.push(add(way[0]), add(way[way.length - 1]));
  });
  const breaks = [];
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      if (ends[i] === ends[j]) continue;
      const d = haversine(points.get(ends[i]), points.get(ends[j]));
      if (d <= stitch) link(ends[i], ends[j], d);
      else if (d <= bridge) breaks.push([d, ends[i], ends[j]]);
    }
  }
  if (breaks.length) {
    // Які вузли вже з'єднані між собою (система непересічних множин).
    const parent = new Map();
    const root = (k) => {
      while (parent.has(k)) {
        const up = parent.get(k);
        if (parent.has(up)) parent.set(k, parent.get(up));
        k = up;
      }
      return k;
    };
    const join = (a, b) => {
      const x = root(a), y = root(b);
      if (x === y) return false;
      parent.set(x, y);
      return true;
    };
    for (const [from, list] of edges) for (const [to] of list) join(from, to);
    for (const [d, a, b] of breaks.sort((x, y) => x[0] - y[0])) if (join(a, b)) link(a, b, d);
  }
  return { points, edges, segments };
}

// Найближча проєкція на кожну лінію в межах radius: так знаходяться обидві проїзні частини.
export function snap(graph, p, radius = 60) {
  const best = new Map();
  for (const s of graph.segments) {
    const { t, dist } = project(p, graph.points.get(s.a), graph.points.get(s.b));
    if (dist <= radius && (!best.has(s.w) || dist < best.get(s.w).dist)) {
      best.set(s.w, { ...s, t, dist });
    }
  }
  return [...best.values()];
}

function heapPush(heap, item) {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    if (heap[up][0] <= heap[i][0]) break;
    [heap[up], heap[i]] = [heap[i], heap[up]];
    i = up;
  }
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      let m = i;
      const l = 2 * i + 1, r = l + 1;
      if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
      if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
      if (m === i) break;
      [heap[m], heap[i]] = [heap[i], heap[m]];
      i = m;
    }
  }
  return top;
}

// Відстані вздовж дороги від набору прив'язок.
export function distancesFrom(graph, starts) {
  const dist = new Map();
  const prev = new Map();
  const heap = [];
  const relax = (node, d, from) => {
    if (d < (dist.get(node) ?? Infinity)) {
      dist.set(node, d);
      prev.set(node, from);
      heapPush(heap, [d, node]);
    }
  };
  for (const s of starts) {
    relax(s.a, s.t * s.len, null);
    relax(s.b, (1 - s.t) * s.len, null);
  }
  while (heap.length) {
    const [d, node] = heapPop(heap);
    if (d > dist.get(node)) continue;
    for (const [next, len] of graph.edges.get(node)) relax(next, d + len, node);
  }
  return { dist, prev, starts };
}

// Найкоротша відстань від джерела до будь-якої з прив'язок цілі.
export function reach(from, targets) {
  let best = { meters: Infinity, node: null };
  for (const t of targets) {
    for (const [node, part] of [[t.a, t.t * t.len], [t.b, (1 - t.t) * t.len]]) {
      const meters = (from.dist.get(node) ?? Infinity) + part;
      if (meters < best.meters) best = { meters, node };
    }
    for (const s of from.starts) {
      if (s.a === t.a && s.b === t.b) {
        const meters = Math.abs(s.t - t.t) * t.len;
        if (meters < best.meters) best = { meters, node: null };
      }
    }
  }
  return best;
}

// Чи збігається відстань по дорозі з різницею кілометрів на стовпчиках.
export function consistent(meters, kmDiff) {
  const expected = Math.abs(kmDiff) * 1000;
  return Math.abs(meters - expected) <= 500 + expected * 0.15;
}

function snapPosts(graph, posts) {
  return posts
    .map((post) => ({ post, snaps: snap(graph, post) }))
    .filter((p) => p.snaps.length);
}

// На якому кілометрі точка position. Повертає null, якщо поруч немає дороги чи стовпчиків.
export function locate(graph, position, posts) {
  const here = snap(graph, position, 150);
  if (!here.length) return null;
  const from = distancesFrom(graph, here);
  const near = snapPosts(graph, posts)
    .map((p) => ({ ...p, meters: reach(from, p.snaps).meters }))
    .filter((p) => Number.isFinite(p.meters))
    .sort((a, b) => a.meters - b.meters);
  if (!near.length) return null;

  const first = near[0];
  const fromFirst = distancesFrom(graph, first.snaps);
  const k1 = first.post.km;
  for (const second of near.slice(1)) {
    const between = reach(fromFirst, second.snaps).meters;
    const diff = second.post.km - k1;
    if (!diff || !consistent(between, diff)) continue;
    const towardSecond = second.meters <= between;
    const km = k1 + Math.sign(diff) * (towardSecond ? 1 : -1) * (first.meters / 1000);
    return { km, post: first.post, meters: first.meters, sure: true };
  }
  const d = first.meters / 1000;
  return {
    km: k1 + d,
    alternative: k1 - d >= 0 ? k1 - d : null,
    post: first.post,
    meters: first.meters,
    sure: d < 0.1,
  };
}

// Чи сходиться число на новому стовпчику з відомими поруч. null: сходиться або порівняти нема з чим.
// expected: які кілометри тут пасують (порожньо, якщо сусіди суперечать одне одному),
// post і meters: найближчий стовпчик, з яким число не сходиться.
export function checkKm(graph, position, km, posts, limit = 30000) {
  const here = snap(graph, position, 150);
  if (!here.length) return null;
  const from = distancesFrom(graph, here);
  const near = snapPosts(graph, posts)
    .map((p) => ({ post: p.post, meters: reach(from, p.snaps).meters }))
    .filter((p) => p.meters <= limit)
    .sort((a, b) => a.meters - b.meters)
    .slice(0, 5);
  // Відстань по дорозі має дорівнювати різниці кілометрів. Похибка росте з відстанню.
  const agrees = (n, value) => {
    const diff = Math.abs(value - n.post.km);
    return Math.abs(n.meters / 1000 - diff) <= 0.5 + 0.05 * diff;
  };
  const against = near.filter((n) => !agrees(n, km));
  if (!against.length || against.length < near.length - against.length) return null;

  // Числа, що сходяться з найбільшою кількістю сусідів.
  let expected = [], best = 0;
  for (const value of near.flatMap((n) => [n.post.km - n.meters / 1000, n.post.km + n.meters / 1000])) {
    if (value < 0) continue;
    const score = near.filter((n) => agrees(n, value)).length;
    if (score > best) [expected, best] = [[value], score];
    else if (score === best && expected.every((other) => Math.abs(other - value) > 1)) expected.push(value);
  }
  expected = expected.map(Math.round).sort((a, b) => a - b);
  return { expected: expected.includes(Math.round(km)) ? [] : expected, ...against[0] };
}

// Спершу лише відомі стовпчики. Коли їх поруч замало, щоб знати напрямок відліку, додаємо
// згенеровані: ті самі, що на карті, щоб текст і карта не називали різні кілометри.
export function locateWith(graph, position, known, made = []) {
  const found = locate(graph, position, known);
  if (found?.sure || !made.length) return found;
  const better = locate(graph, position, [...known, ...made]);
  return better && (better.sure || !found) ? better : found;
}

// Наступний стовпчик і скільки до нього. direction: 1 — кілометри ростуть, -1 — спадають.
export function nextPost(km, direction) {
  const post = direction < 0 ? Math.ceil(km) - 1 : Math.floor(km) + 1;
  return { post, meters: Math.round(Math.abs(post - km) * 10) * 100 };
}

// Шлях по дорозі між двома стовпчиками або null, якщо він не відповідає різниці кілометрів.
function pathBetween(graph, low, high) {
  const lowSnaps = snap(graph, low), highSnaps = snap(graph, high);
  if (!lowSnaps.length || !highSnaps.length) return null;
  const from = distancesFrom(graph, lowSnaps);
  const end = reach(from, highSnaps);
  if (!Number.isFinite(end.meters) || !consistent(end.meters, high.km - low.km)) return null;

  const path = [];
  for (let n = end.node; n; n = from.prev.get(n)) path.unshift(graph.points.get(n));
  return [low, ...path, high];
}

// Точка на частці share (від 0 до 1) довжини шляху.
function alongPath(path, share) {
  const total = path.slice(1).reduce((sum, p, i) => sum + haversine(path[i], p), 0);
  let left = total * share;
  for (let i = 1; i < path.length; i++) {
    const len = haversine(path[i - 1], path[i]);
    if (left <= len && len > 0) {
      const f = left / len;
      return {
        lat: path[i - 1].lat + (path[i].lat - path[i - 1].lat) * f,
        lon: path[i - 1].lon + (path[i].lon - path[i - 1].lon) * f,
      };
    }
    left -= len;
  }
  const { lat, lon } = path[path.length - 1];
  return { lat, lon };
}

// Точка на шляху між двома стовпчиками, що відповідає кілометру km.
export function pointBetween(graph, low, high, km) {
  const path = pathBetween(graph, low, high);
  return path && alongPath(path, (km - low.km) / (high.km - low.km));
}

// Шлях по дорозі від стовпчика anchor далі, геть від стовпчика other, не довший за limit метрів.
function pathBeyond(graph, other, anchor, limit) {
  const anchorSnaps = snap(graph, anchor), otherSnaps = snap(graph, other);
  if (!anchorSnaps.length || !otherSnaps.length) return null;
  const from = distancesFrom(graph, anchorSnaps);
  const back = distancesFrom(graph, otherSnaps);
  const base = reach(back, anchorSnaps).meters;
  let far = null, meters = 0;
  for (const [node, d] of from.dist) {
    // Вузол лежить «за» anchor, якщо найкоротша дорога до нього від other веде через anchor.
    if (d > meters && d <= limit && Math.abs(back.dist.get(node) - base - d) < 300) [far, meters] = [node, d];
  }
  if (!far) return null;
  const path = [];
  for (let n = far; n; n = from.prev.get(n)) path.unshift(graph.points.get(n));
  return { path: [anchor, ...path], meters };
}

// Вузол графа, найближчий до точки.
function nearestNode(graph, p) {
  let best = null, meters = Infinity;
  for (const [node, q] of graph.points) {
    const d = haversine(p, q);
    if (d < meters) [best, meters] = [node, d];
  }
  return best;
}

const farthest = (from) => [...from.dist].reduce((best, next) => (next[1] > best[1] ? next : best));
const atNode = (node) => ({ a: node, b: node, t: 0, len: 0 });

// Орієнтовні стовпчики траси, на якій немає двох відомих: кілометри рахуємо вздовж дороги від її початку
// (origin) до дальнього кінця. Один відомий стовпчик (anchor) визначає напрямок і зсув відліку.
// Без жодного відомого це лише здогад: об'їзди міст і відгалуження зсувають числа на кілька кілометрів.
export function guessSection(graph, origin = null, anchor = null) {
  if (!graph.points.size) return [];
  const sweep = (node) => distancesFrom(graph, [atNode(node)]);
  const spot = anchor && snap(graph, anchor, 300)[0];
  const node = spot && (spot.t < 0.5 ? spot.a : spot.b);
  const first = origin ? nearestNode(graph, origin) : farthest(sweep(graph.points.keys().next().value))[0];
  let toEnd = sweep(first);
  // Дорога в даних може бути розірвана: тоді початок береться з тієї частини, де лежить відомий стовпчик.
  if (node && !toEnd.dist.has(node)) {
    toEnd = sweep(farthest(sweep(node))[0]);
  }
  const [end] = farthest(toEnd);
  let from = toEnd, offset = 0;

  if (node) {
    // Початок там, де відстань від нього до стовпчика ближча до його кілометра.
    const back = sweep(end);
    const error = (d) => Math.abs((d.dist.get(node) ?? Infinity) / 1000 - anchor.km);
    if (error(back) < error(toEnd)) from = back;
    offset = anchor.km - from.dist.get(node) / 1000;
  }

  const [last, total] = farthest(from);
  if (!(total > 0)) return [];
  const path = [];
  for (let n = last; n; n = from.prev.get(n)) path.unshift(graph.points.get(n));
  const posts = [];
  for (let km = Math.ceil(offset); (km - offset) * 1000 <= total; km++) {
    if (km < 0 || (anchor && km === anchor.km)) continue;
    posts.push({ ...alongPath(path, ((km - offset) * 1000) / total), km });
  }
  return posts;
}

// Усі цілі кілометри однієї траси: між відомими стовпчиками й далі за крайніми, до limit км.
// graphFor(low, high, around) дає граф дороги між двома стовпчиками та на around метрів довкола.
// gaps: ділянки, де порахувати не вдалося.
export async function fillSection(known, graphFor, maxGap = 100, limit = 100) {
  const same = (a, b) => a.km === b.km && haversine(a, b) < 1000;
  // Записане людиною біля стовпчика важливіше за карту: своє, далі схвалене від користувачів.
  const rank = (p) => (p.own ? 2 : p.shared ? 1 : 0);
  const list = [...known]
    .sort((a, b) => a.km - b.km || rank(b) - rank(a))
    .filter((p, i, all) => !all.slice(0, i).some((q) => same(p, q)));

  const posts = [], gaps = [];
  // Пари сусідніх стовпчиків, які зійшлися з дорогою: лише вони задають напрямок далі.
  const proven = [];
  for (let i = 0; i < list.length - 1; ) {
    const low = list[i];
    let next = 0;
    // Якщо сусідній стовпчик не сходиться з дорогою (помилковий), пробуємо кілька наступних.
    for (let j = i + 1; j < list.length && j <= i + 3 && !next; j++) {
      const high = list[j];
      if (high.km - low.km > maxGap) break;
      if (haversine(low, high) > (high.km - low.km) * 1200 + 500) continue;
      const path = pathBetween(await graphFor(low, high), low, high);
      if (!path) continue;
      for (let km = Math.floor(low.km) + 1; km < high.km; km++) {
        const post = { ...alongPath(path, (km - low.km) / (high.km - low.km)), km };
        if (!list.some((q) => same(q, post))) posts.push(post);
      }
      proven.push([low, high]);
      next = j;
    }
    if (!next && Math.floor(low.km) + 1 < list[i + 1].km) gaps.push([low.km, list[i + 1].km]);
    i = next || i + 1;
  }

  // За крайні стовпчики перевірених ділянок: уперед від останнього й назад від першого.
  const ends = [];
  proven.forEach(([low, high], i) => {
    if (proven[i + 1]?.[0] !== high) ends.push({ other: low, anchor: high, step: 1 });
    if (proven[i - 1]?.[1] !== low) ends.push({ other: high, anchor: low, step: -1 });
  });
  // Той самий кілометр із двох боків: беремо ближчий до свого стовпчика.
  const further = new Map();
  for (const { other, anchor, step } of ends) {
    const found = pathBeyond(await graphFor(anchor, anchor, limit * 1000), other, anchor, limit * 1000);
    if (!found) continue;
    for (let km = step > 0 ? Math.floor(anchor.km) + 1 : Math.ceil(anchor.km) - 1; km >= 0; km += step) {
      const meters = Math.abs(km - anchor.km) * 1000;
      if (meters > found.meters) break;
      if (list.some((q) => q.km === km) || posts.some((q) => q.km === km)) continue;
      if (!further.has(km) || meters < further.get(km).meters) {
        further.set(km, { meters, post: { ...alongPath(found.path, meters / found.meters), km } });
      }
    }
  }
  posts.push(...[...further.values()].map((f) => f.post));
  posts.sort((a, b) => a.km - b.km);
  // Ділянку, яку вдалося заповнити з боків, уже не називаємо порожньою.
  const covered = new Set([...posts, ...list].map((p) => p.km));
  const empty = ([a, b]) => {
    for (let km = Math.floor(a) + 1; km < b; km++) if (!covered.has(km)) return true;
    return false;
  };
  return { posts, gaps: gaps.filter(empty) };
}
