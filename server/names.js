// Мова назв: в українській версії українські, в англійській англійські. Дані OpenStreetMap місцями мають
// лише російську назву (name:ru) або не мають англійської. Російських назв не показуємо, а відсутню
// англійську складаємо з української за офіційною транслітерацією (постанова КМУ № 55 від 2010 року).

// Ознаки російської назви, зокрема записаної латинкою («Kievskaya Street»).
const RUSSIAN = /[ыэъё]|(^|\s)(улица|переулок|площадь|шоссе|набережная|проезд)(\s|$)|ск(ая|ое|ого)(\s|$)|sk(aya|oye|ogo)(\s|$)|nnaya(\s|$)|(^|\s)(ulitsa|pereulok)(\s|$)/iu;
export const isRussian = (name) => RUSSIAN.test(name ?? '');

const LETTERS = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia',
};
const AT_START = { є: 'ye', ї: 'yi', й: 'y', ю: 'yu', я: 'ya' };

export function latin(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/(\p{L})['’ʼ`](?=\p{L})/gu, '$1\u0001')
    .replace(/зг/gi, (pair) => (pair[0] === 'З' ? 'Zgh' : 'zgh'))
    .replace(/[а-яіїєґ]/giu, (char, at, all) => {
      const low = char.toLowerCase();
      const start = at === 0 || !/[\p{L}\u0001]/u.test(all[at - 1]);
      const out = (start && AT_START[low]) || (LETTERS[low] ?? char);
      return char === low ? out : out.charAt(0).toUpperCase() + out.slice(1);
    })
    .replaceAll('\u0001', '');
}

// Слово-тип в англійській назві стоїть у кінці: «вулиця Івана Чендея» → «Ivana Chendeia Street».
const TYPES = {
  вулиця: 'Street', 'вул.': 'Street', проспект: 'Avenue', провулок: 'Lane', бульвар: 'Boulevard', площа: 'Square', майдан: 'Square', набережна: 'Embankment',
  шосе: 'Highway', узвіз: 'Descent', алея: 'Alley', проїзд: 'Passage', дорога: 'Road', район: 'District', область: 'Oblast',
};
function english(name) {
  const words = name.split(/\s+/);
  for (const at of [0, words.length - 1]) {
    const type = TYPES[words[at].toLowerCase()];
    if (type && words.length > 1) return `${latin(words.filter((_, index) => index !== at).join(' '))} ${type}`;
  }
  return latin(name);
}

// У даних є й окупаційна назва області; показуємо лише законну.
const CRIMEA = { 'Республіка Крим': 'Автономна Республіка Крим', 'Republic of Crimea': 'Autonomous Republic of Crimea' };

// Назва мовою людини або '', коли відома лише російська.
export function localName(name, lang) {
  const text = typeof name === 'string' ? name.trim() : '';
  if (!text || isRussian(text)) return '';
  if (CRIMEA[text]) return localName(CRIMEA[text], lang);
  return lang === 'en' && /[а-яіїєґ]/iu.test(text) ? english(text) : text;
}

const pick = (names, lang) => names.map((name) => localName(name, lang)).find(Boolean) ?? '';
const ROADS = ['road', 'pedestrian', 'footway', 'path', 'cycleway', 'square'];
const PLACES = ['city', 'town', 'village', 'hamlet', 'municipality', 'suburb', 'county', 'state_district', 'state'];

// Об'єкт Nominatim із назвами мовою людини. foreign: вулиця є, але придатної назви для неї немає.
export function localItem(item, lang) {
  const names = item?.namedetails ?? {};
  const address = { ...item?.address };
  const isRoad = item?.category === 'highway' || item?.type === 'square';
  const known = Object.keys(names).length > 0;
  // Є лише чужі назви (name:ru тощо): Nominatim підставив би першу-ліпшу.
  const nameless = known && !names.name && !names['name:uk'] && !names[`name:${lang}`];
  const own = nameless ? '' : pick(lang === 'en' ? [names['name:en'], item?.name, names['name:uk'], names.name] : [names['name:uk'], item?.name, names.name], lang);
  let foreign = false;
  for (const field of ROADS) {
    if (!address[field]) continue;
    address[field] = isRoad && known ? own : localName(address[field], lang);
    if (!address[field]) foreign = true;
  }
  for (const field of PLACES) if (address[field]) address[field] = localName(address[field], lang);
  if (address.house_number && lang === 'en') address.house_number = latin(address.house_number);
  const named = isRoad || ['place', 'boundary'].includes(item?.category);
  return { item: { ...item, name: named ? own : item?.name, address }, foreign: foreign || (isRoad && !own) };
}

// Те саме для відповіді Photon.
export function localFeature(feature, lang) {
  const p = { ...feature?.properties };
  const named = ['highway', 'place', 'boundary'].includes(p.osm_key);
  const before = [p.street, named || (p.housenumber && !p.street) ? p.name : ''];
  if (p.street) p.street = localName(p.street, lang);
  if (before[1]) p.name = localName(p.name, lang);
  for (const field of ['city', 'town', 'village', 'locality', 'district', 'county', 'state']) if (p[field]) p[field] = localName(p[field], lang);
  if (p.housenumber && lang === 'en') p.housenumber = latin(p.housenumber);
  return { feature: { ...feature, properties: p }, foreign: !!((before[0] && !p.street) || (before[1] && !p.name)) };
}
