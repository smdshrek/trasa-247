// Ярлики з іконки застосунку (shortcuts у manifest.webmanifest) відкривають ./?go=…
// Дія виконується так, ніби людина натиснула відповідну кнопку.
const BUTTONS = { locate: 'locate', drive: 'drive', post: 'at-post', gaps: 'gaps-open' };

// Кнопка для параметра go і адреса без нього. Невідоме значення ігнорується, але теж прибирається.
export function readShortcut(href) {
  const url = new URL(href);
  if (!url.searchParams.has('go')) return { button: null, clean: null };
  const go = url.searchParams.get('go');
  url.searchParams.delete('go');
  return { button: Object.hasOwn(BUTTONS, go) ? BUTTONS[go] : null, clean: url.pathname + url.search + url.hash };
}

// Параметр прибираємо одразу: інакше він лишився б у посиланнях і спрацьовував би після оновлення.
// Геолокація без жесту людини в деяких браузерах не спрацює; тоді кнопка сама покаже,
// що доступу немає, а застосунок просто відкриється.
export function runShortcut() {
  const { button, clean } = readShortcut(location.href);
  if (clean === null) return;
  history.replaceState(history.state, '', clean);
  if (button) document.getElementById(button)?.click();
}
