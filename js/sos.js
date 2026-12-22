// Текст для 112 і рятувальників з режиму водіння. Без DOM.
// Сумнів у кілометрі мусить бути в самому тексті: той, хто його прочитає, застережень на екрані не бачить.
import { mapUrl } from './data.js';
import { t, rescueRef } from './i18n.js';

// Точнішим за це місцем ще шукаємо дорогу; грубіше лише приблизно каже, де людина.
export const WEAK = 100; // м
const OLD = 60000; // мс: старіше місце підписуємо часом
const USEFUL = 30 * 60000; // мс: давніше точне місце вже не допоможе

const minutes = (ms) => Math.max(1, Math.round(ms / 60000));

function kmText({ km, alternative, approx }) {
  const both = alternative !== null;
  const value = both ? t('sos.either', { km: km.toFixed(1), alt: alternative.toFixed(1) }) : km.toFixed(1);
  if (approx) return t({ generated: 'sos.kmGenerated', guessed: 'sos.kmGuessed' }[approx], { km: value });
  return t(both ? 'sos.kmEither' : 'sos.km', { km: value });
}

function placeText(place) {
  const at = { lat: place.lat.toFixed(5), lon: place.lon.toFixed(5), url: mapUrl(place) };
  if (!place.ref) return t('sos.place', at);
  const ref = rescueRef(place.ref);
  return place.km === null ? t('sos.road', { ref, ...at }) : t('sos.roadKm', { ref, km: kmText(place), ...at });
}

// here, good: { lat, lon, accuracy, time, ref, km, alternative, approx }.
// here: останнє місце, good: останнє точне, на випадок, коли сигнал щойно ослаб.
export function sosText(here, good, now = Date.now()) {
  if (!here) return t('sos.unknown');
  const parts = [placeText(here)];
  const weak = here.accuracy > WEAK;
  if (weak) parts.push(t('sos.weak', { m: Math.round(here.accuracy) }));
  if (now - here.time > OLD) parts.push(t('sos.old', { min: minutes(now - here.time) }));
  if (weak && good && now - good.time < USEFUL) {
    parts.push(t('sos.lastGood', { min: minutes(now - good.time), place: placeText(good) }));
  }
  return parts.join(' ');
}
