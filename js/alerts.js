// Чи попереджати водія про камеру або переїзд попереду. Без DOM і мережі.
import { haversine } from './geo.js';

const MIN_SPEED = 15 / 3.6; // м/с: пішки й у заторі напрямок ненадійний
const MAX_ACCURACY = 50; // м
const AHEAD = 30; // ° між курсом і напрямком на об'єкт
const SIDE = 120; // м убік від лінії руху
const REARM = 1000; // м: від'їхавши так далеко, про той самий об'єкт можна сказати знову
const STEP = 20; // м переміщення, щоб порахувати курс самим

// Заправка не небезпека: вона поступається камері, переїзду й знаку.
const rank = (o) => (o.t === 'fuel' ? 0 : 1);

// seconds їзди до об'єкта в межах [min, max] метрів; course: на скільки курс авто може відрізнятися.
const RULES = {
  cam: { seconds: 20, min: 300, max: 700, course: 45 },
  // Знаки від водіїв.
  sign: { seconds: 15, min: 150, max: 400, course: 45 },
  // Заправка з будь-якого боку дороги.
  fuel: { seconds: 20, min: 200, max: 500, course: 180 },
  // Дороги перед коліями часто вигинаються.
  rail: { seconds: 15, min: 250, max: 400, course: 75 },
};

const rad = (d) => (d * Math.PI) / 180;
const bearing = (a, b) => (Math.atan2((b.lon - a.lon) * Math.cos(rad(a.lat)), b.lat - a.lat) / rad(1) + 360) % 360;
const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const id = (o) => `${o.t},${o.code ?? ''},${o.lat},${o.lon}`;

export function createAlerts() {
  let course = null; // куди їдемо, градуси
  let anchor = null; // від цього місця рахуємо курс, коли телефон його не дає
  let current = null; // об'єкт, про який зараз попереджаємо
  const told = new Map(); // id → об'єкт, про який уже сказали

  function steer(position, heading, speed) {
    anchor ??= position;
    const moved = haversine(anchor, position) >= STEP;
    if (Number.isFinite(heading) && speed >= 2) course = heading;
    else if (moved) course = bearing(anchor, position);
    if (moved) anchor = position;
  }

  // refs: номери трас у цьому місці. Повертає { object, metres, fresh } або null.
  function check({ position, accuracy, speed, heading, refs = [] }, objects) {
    if (!(accuracy <= MAX_ACCURACY)) return null;
    steer(position, heading, speed);
    for (const [key, object] of told) {
      if (haversine(position, object) > REARM) told.delete(key);
    }
    if (course === null) return null;

    if (current) {
      const metres = haversine(position, current);
      const behind = angle(bearing(position, current), course) > 90;
      if (behind || metres > RULES[current.t].max + 200) current = null;
    }

    let next = null;
    // Кращий за показаний: важливіший, а серед рівних ближчий.
    let best = current ? rank(current) : -1;
    let nearest = current ? haversine(position, current) : Infinity;
    if (speed >= MIN_SPEED) {
      for (const object of objects) {
        const rule = RULES[object.t];
        // Швидкий відсів: 0,02° це понад кілометр.
        if (!rule || Math.abs(object.lat - position.lat) > 0.02 || Math.abs(object.lon - position.lon) > 0.02) continue;
        const metres = haversine(position, object);
        if (rank(object) < best || (rank(object) === best && metres >= nearest) || metres > Math.min(rule.max, Math.max(rule.min, speed * rule.seconds))) continue;
        // b: null, коли напрямок знака невідомий.
        if (told.has(id(object)) || (object.b && !object.b.some((b) => angle(b, course) <= rule.course))) continue;
        const off = angle(bearing(position, object), course);
        if (off > AHEAD || Math.sin(rad(off)) * metres > SIDE) continue;
        // Паралельна дорога з іншим номером.
        if (refs.length && object.r.length && !object.r.some((ref) => refs.includes(ref))) continue;
        next = object;
        best = rank(object);
        nearest = metres;
      }
    }
    if (next) {
      current = next;
      told.set(id(next), next);
    }
    return current && { object: current, metres: haversine(position, current), fresh: current === next };
  }
  // Куди їдемо: для напрямку того, що додають із дороги.
  check.course = () => (course === null ? null : Math.round(course) % 360);
  return check;
}
