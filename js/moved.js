// Стара копія на GitHub Pages: сервер бази її вже не приймає, тому кажемо, куди переїхав сайт.
// Переадресації навмисно немає: записані тут стовпчики лишаються в браузері лише на цій адресі.

export const isOldCopy = (hostname) => hostname.endsWith('.github.io');

if (globalThis.location && isOldCopy(location.hostname)) {
  const hasSaved = (() => {
    try {
      return JSON.parse(localStorage.getItem('trasa247:mine') ?? '[]').length > 0;
    } catch {
      return false;
    }
  })();
  document.documentElement.classList.add('old-copy');
  document.getElementById('moved-saved').hidden = !hasSaved;
  document.getElementById('moved').hidden = false;
}
