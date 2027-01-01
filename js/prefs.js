// Про що попереджати водія. Зберігаємо вимкнене, тож нові види попереджень одразу ввімкнені.
const KEY = 'trasa247:quiet';
const SIGNS = ['speed', 'danger', 'ban', 'walk', 'town'];

// До окремих налаштувань попередження вимикалися разом зі значками на карті.
const before = () => [['objects', ['cam', 'rail']], ['fuel', ['fuel']], ['signs', SIGNS]]
  .flatMap(([name, kinds]) => (localStorage.getItem(`trasa247:${name}`) === 'off' ? kinds : []));

const quiet = () => localStorage.getItem(KEY)?.split(',') ?? before();

export const warns = (kind) => !quiet().includes(kind);

// Вид попередження для об'єкта з alerts.js.
export function category({ t, code }) {
  if (t !== 'sign') return t;
  if (code.startsWith('3.29-')) return 'speed';
  if (/^[12]\./.test(code)) return 'danger';
  if (code.startsWith('3.')) return 'ban';
  return /^5\.(34|38)/.test(code) ? 'walk' : 'town';
}

export function initWarnings() {
  const boxes = document.querySelectorAll('#warn-list input');
  for (const box of boxes) {
    box.checked = warns(box.value);
    box.addEventListener('change', () => {
      localStorage.setItem(KEY, [...boxes].filter((b) => !b.checked).map((b) => b.value).join(','));
    });
  }
}
