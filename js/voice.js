// Голосові підказки в режимі водіння (Web Speech API). Вимкнені, доки водій не ввімкне.
const KEY = 'trasa247:voice';

// «М-06» синтезатор читає як «мінус нуль шість», тому без дефісів і нулів: «М 6».
export const spokenRef = (ref) => ref.split('-').map((part) => part.replace(/^0+(?=\d)/, '')).join(' ');

// Стовпчик, який щойно проїхали, або null, якщо між двома місцями жодного не було.
export function passedPost(from, to) {
  if (Math.floor(from) === Math.floor(to)) return null;
  return to > from ? Math.floor(to) : Math.floor(to) + 1;
}

export function createVoice(synth = globalThis.speechSynthesis, storage = globalThis.localStorage) {
  const supported = !!synth && !!globalThis.SpeechSynthesisUtterance;
  let on = supported && storage?.getItem(KEY) === '1';
  const ukrainian = () => synth.getVoices().find((voice) => /^uk/i.test(voice.lang));
  return {
    supported,
    get on() {
      return on;
    },
    toggle() {
      on = supported && !on;
      storage?.setItem(KEY, on ? '1' : '0');
      if (!on) synth?.cancel();
      return on;
    },
    // Список голосів телефон віддає не одразу, тому порожній ще нічого не означає.
    missing: () => supported && synth.getVoices().length > 0 && !ukrainian(),
    say(text) {
      if (!on) return;
      const speech = new SpeechSynthesisUtterance(text);
      speech.lang = 'uk-UA';
      const voice = ukrainian();
      if (voice) speech.voice = voice;
      // Застарілу підказку не дочитуємо: за кермом потрібна свіжа.
      synth.cancel();
      synth.speak(speech);
    },
    hush() {
      synth?.cancel();
    },
  };
}
