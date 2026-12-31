// Голосові підказки в режимі водіння (Web Speech API). Вимкнені, доки водій не ввімкне.
// Мова голосу та сама, що й мова застосунку.
import { lang, latinRef } from './i18n.js';

const KEY = 'trasa247:voice';
const SPEECH = { uk: 'uk-UA', en: 'en-US' };

// «М-06» синтезатор читає як «мінус нуль шість», тому без дефісів і нулів: «М 6».
// Англійський голос кирилиці не читає, тому йому номер латиницею: «N 18».
export const spokenRef = (ref, language = lang()) =>
  (language === 'uk' ? ref : latinRef(ref)).split('-').map((part) => part.replace(/^0+(?=\d)/, '')).join(' ');

// Стовпчик, який щойно проїхали, або null, якщо між двома місцями жодного не було.
export function passedPost(from, to) {
  if (Math.floor(from) === Math.floor(to)) return null;
  return to > from ? Math.floor(to) : Math.floor(to) + 1;
}

// Голос поточної мови: український — перший знайдений, як і раніше; англійський — спершу
// той, що збігається з мовами пристрою (en-GB, en-AU…), потім американський чи британський.
const tag = (voice) => String(voice.lang).toLowerCase().replace('_', '-');
export function pickVoice(voices, language, preferred = []) {
  const own = voices.filter((voice) => tag(voice).startsWith(language));
  if (language === 'uk') return own[0];
  const wanted = [...preferred.map((l) => l.toLowerCase()), 'en-us', 'en-gb'];
  for (const want of wanted) {
    const voice = own.find((v) => tag(v) === want);
    if (voice) return voice;
  }
  return own[0];
}

export function createVoice(synth = globalThis.speechSynthesis, storage = globalThis.localStorage, language = lang) {
  const supported = !!synth && !!globalThis.SpeechSynthesisUtterance;
  let on = supported && storage?.getItem(KEY) === '1';
  const own = () => pickVoice(synth.getVoices(), language(), globalThis.navigator?.languages ?? []);
  let held = 0; // доки звучить попередження, звичайні фрази пропускаємо
  function speak(text) {
    const speech = new SpeechSynthesisUtterance(text);
    const voice = own();
    speech.lang = language() === 'uk' ? SPEECH.uk : voice?.lang ?? SPEECH.en;
    if (voice) speech.voice = voice;
    // Застарілу підказку не дочитуємо: за кермом потрібна свіжа.
    synth.cancel();
    synth.speak(speech);
    return speech;
  }
  return {
    supported,
    get on() {
      return on;
    },
    toggle() {
      on = supported && !on;
      storage?.setItem(KEY, on ? '1' : '0');
      if (!on) synth?.cancel();
      held = 0;
      return on;
    },
    // Список голосів телефон віддає не одразу, тому порожній ще нічого не означає.
    missing: () => supported && synth.getVoices().length > 0 && !own(),
    say(text) {
      if (on && Date.now() >= held) speak(text);
    },
    // Важливе попередження: його не переб'є «Кілометр 501».
    warn(text) {
      if (!on) return;
      // Межа на випадок, коли браузер не повідомить, що дочитав.
      held = Date.now() + 5000;
      speak(text).onend = () => (held = 0);
    },
    hush() {
      held = 0;
      synth?.cancel();
    },
  };
}
