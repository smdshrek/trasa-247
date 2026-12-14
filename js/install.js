// Кнопка «Встановити на телефон» у меню «Ще».
// Android і комп'ютерний Chrome чи Edge мають власне вікно встановлення; на iPhone його немає,
// тому там показуємо, що натиснути в самому браузері.

export function isApple({ userAgent = '', platform = '', maxTouchPoints = 0 }) {
  // iPad називає себе комп'ютером, видає його лише сенсорний екран.
  return /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
}

// Що показати: 'none' (вже встановлено або браузер не вміє), 'prompt' чи 'steps'.
export function installWay({ installed, prompt, apple }) {
  if (installed) return 'none';
  if (prompt) return 'prompt';
  return apple ? 'steps' : 'none';
}

export function initInstall(button, steps, hasSaved) {
  let prompt = null;
  const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const way = () => installWay({ installed: installed(), prompt, apple: isApple(navigator) });
  const show = () => {
    button.hidden = way() === 'none';
    if (button.hidden) steps.hidden = true;
  };

  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // вікно відкриємо самі, з кнопки
    prompt = event;
    show();
  });
  addEventListener('appinstalled', () => {
    prompt = null;
    show();
  });

  button.addEventListener('click', async () => {
    if (way() === 'prompt') {
      const asked = prompt;
      prompt = null; // браузер дозволяє показати вікно лише раз
      await asked.prompt().catch(() => {});
      return show();
    }
    // Застосунок на iPhone має окреме сховище, тому попереджаємо про записане в Safari.
    steps.querySelector('[data-saved]').hidden = !hasSaved();
    steps.hidden = !steps.hidden;
  });
  show();
}
