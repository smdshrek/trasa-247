// Де бракує стовпчиків: які ділянки трас далеко від відомих стовпчиків. Без DOM і мережі.
import { haversine, buildGraph, distancesFrom } from './geo.js';

// Далі за це від найближчого стовпчика своєї траси ділянка вважається прогалиною.
export const FAR = 20000; // м по прямій

const at = (node) => ({ a: node, b: node, t: 0, len: 0 });
const farthest = (graph, node) => [...distancesFrom(graph, [at(node)]).dist].reduce((best, next) => (next[1] > best[1] ? next : best));

// Довжина дороги від краю до краю, км. Сума ліній не годиться: проїзні частини порахувалися б двічі.
export function roadLength(lines) {
  const graph = buildGraph(lines);
  if (!graph.points.size) return 0;
  const [end] = farthest(graph, graph.points.keys().next().value);
  return farthest(graph, end)[1] / 1000;
}

// Найбільша прогалина в числах: { low, high }, де null означає край траси. null, коли всі менші за дві FAR.
function widest(kms, length) {
  const edge = FAR / 1000;
  const spans = kms.slice(1).map((high, i) => ({ low: kms[i], high, size: (high - kms[i]) / 2 }));
  spans.push({ low: null, high: kms[0], size: kms[0] }, { low: kms.at(-1), high: null, size: length - kms.at(-1) });
  // Середина між двома стовпчиками вдвічі ближча до них, ніж край дороги до свого єдиного.
  const best = spans.filter((s) => s.size > edge).sort((a, b) => b.size - a.size)[0];
  return best ? { low: best.low, high: best.high } : null;
}

// Чи лежить лінія в прогалині span. Між двома стовпчиками: не далі від кожного, ніж вони один від одного.
// На краю траси: по той бік крайнього стовпчика, далі від сусіднього, ніж сам крайній.
function within({ low, high }, kms, posts) {
  const at = (km) => posts.find((p) => p.km === km);
  const edge = at(low ?? high);
  const other = at(low === null ? kms[1] : high === null ? kms.at(-2) : high);
  const apart = haversine(edge, other);
  const between = low !== null && high !== null;
  return (line) => {
    const middle = line[line.length >> 1];
    return between ? haversine(middle, edge) <= apart && haversine(middle, other) <= apart : haversine(middle, other) > apart;
  };
}

// Частини дороги: covered поруч зі стовпчиком, far далеко від нього, none на трасі, де відомих менше двох
// (тоді невідомий навіть напрямок відліку, тож прогалина вся траса).
// focus: точки найбільшої прогалини, щоб показати на карті саме її.
// length: довжина траси в км. Повертає { posts, km, span, focus, parts: { covered, far, none } }, km: скільки бракує.
export function roadGaps(lines, posts, length) {
  const kms = [...new Set(posts.map((p) => p.km))].sort((a, b) => a - b);
  if (kms.length < 2) return { posts: kms.length, km: length, span: null, focus: lines.flat(), parts: { covered: [], far: [], none: lines } };
  const parts = { covered: [], far: [], none: [] };
  const meters = { covered: 0, far: 0 };
  for (const line of lines) {
    let kind = null;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const middle = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
      const next = posts.some((p) => haversine(middle, p) <= FAR) ? 'covered' : 'far';
      meters[next] += haversine(a, b);
      if (next === kind) parts[kind].at(-1).push(b);
      else parts[next].push([a, b]);
      kind = next;
    }
  }
  const all = meters.covered + meters.far;
  const span = widest(kms, length);
  const inSpan = span ? parts.far.filter(within(span, kms, posts)) : [];
  const focus = inSpan.length ? [...inSpan.flat(), ...posts.filter((p) => p.km === span.low || p.km === span.high)] : parts.far.flat();
  return { posts: kms.length, km: all ? (length * meters.far) / all : 0, span, focus, parts };
}
