// Стовпчики, які користувач записав у дорозі. Зберігаються лише на пристрої.
import { haversine } from './geo.js';
import { t } from './i18n.js';

const KEY = 'trasa247:mine';
const device = () => globalThis.localStorage;

export function readSaved(store = device()) {
  try {
    const list = JSON.parse(store?.getItem(KEY) ?? '[]');
    return list.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.km));
  } catch {
    return [];
  }
}

const write = (list, store) => store.setItem(KEY, JSON.stringify(list));

// Повторний запис того самого стовпчика замінює попередній.
export function addSaved(entry, store = device()) {
  const rest = readSaved(store).filter(
    (p) => !(p.ref === entry.ref && p.km === entry.km && haversine(p, entry) < 200),
  );
  write([...rest, entry], store);
}

export function updateSaved(time, patch, store = device()) {
  write(readSaved(store).map((p) => (p.time === time ? { ...p, ...patch } : p)), store);
}

export function removeSaved(time, store = device()) {
  write(readSaved(store).filter((p) => p.time !== time), store);
}

// Як показ застосунку збігся з числом на стовпчику.
export function verdict({ ref, km, shown, via }) {
  if (via === 'map') return t('verdict.map');
  if (!shown) return t('verdict.none');
  if (shown.ref !== ref) return t('verdict.otherRoad', { ref: shown.ref });
  if (!shown.sure) {
    if (shown.alternative === null) return t('verdict.unsure', { km: shown.km.toFixed(1) });
    return t('verdict.unsureOr', { km: shown.km.toFixed(1), alt: shown.alternative.toFixed(1) });
  }
  return t('verdict.shown', { km: shown.km.toFixed(1), diff: Math.abs(shown.km - km).toFixed(1) });
}

export const exportText = (list) => JSON.stringify({ exported: new Date().toISOString(), posts: list }, null, 1);
