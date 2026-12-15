// Меню «Ще»: зв'язок із розробником, обліковий запис і згода ділитися місцем.
import { sharing, sendFeedback, config, signedIn, signIn, account, signOut, forgetAccount } from './shared.js';
import { TELEGRAM } from './config.js';
import { visit, trackChoice, chooseTracking } from './visit.js';

const $ = (id) => document.getElementById(id);

// Обліковий запис у меню «Ще». Без налаштованого входу на сервері блок сховано.
const STATUSES = { trusted: 'довірений, стовпчики схвалюються самі', blocked: 'надсилання вимкнене', normal: 'стовпчики перевіряє власник' };

export function initMenu() {
  $('more-open').addEventListener('click', () => {
    renderAccount();
    $('more').showModal();
  });
  $('more-close').addEventListener('click', () => $('more').close());
  // Дотик поза меню закриває його.
  $('more').addEventListener('click', (event) => event.target === $('more') && $('more').close());

  // Зв'язок із розробником: форма (коли є сервер) і Telegram (коли вказаний нік).
  $('contact').hidden = !sharing;
  $('telegram').hidden = !TELEGRAM;
  if (TELEGRAM) $('telegram').href = `https://t.me/${TELEGRAM}`;

  $('contact-form').addEventListener('input', () => {
    $('contact-status').textContent = '';
  });

  $('contact-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = $('contact-text').value.trim();
    if (!text) {
      $('contact-status').textContent = 'Напишіть, будь ласка, повідомлення.';
      return;
    }
    $('contact-send').disabled = true;
    $('contact-status').textContent = 'Надсилаю…';
    const result = await sendFeedback(text, $('contact-reply').value.trim());
    $('contact-send').disabled = false;
    // Невдале повідомлення лишається в полі, щоб не набирати вдруге.
    if (result === 'sent') $('contact-text').value = '';
    $('contact-status').textContent = {
      sent: 'Дякуємо, повідомлення надіслано.',
      limit: 'На сьогодні повідомлень досить, спробуйте завтра.',
      failed: 'Не надіслано. Перевірте зв’язок і спробуйте ще раз.',
    }[result];
  });

  async function renderAccount() {
    const signed = signedIn();
    $('account').hidden = !sharing || !(config().signin || signed);
    $('signin').hidden = signed;
    $('signout').hidden = !signed;
    $('forget').hidden = !signed;
    $('forget').textContent = 'Видалити обліковий запис';
    $('account-text').textContent = signed ? 'Ви увійшли.' : 'Увійдіть, щоб ваші стовпчики враховувалися за вами.';
    if (!signed || $('account').hidden) return;
    try {
      const me = await account();
      $('account-text').textContent = `${me.email}: ${STATUSES[me.status]}. Схвалено ${me.approved}, відхилено ${me.rejected}, чекає ${me.pending}.`;
    } catch {
      if (!signedIn()) renderAccount();
    }
  }

  $('signin').addEventListener('click', signIn);
  $('signout').addEventListener('click', async () => {
    await signOut();
    renderAccount();
  });
  // Перший дотик питає, другий видаляє.
  $('forget').addEventListener('click', async () => {
    if ($('forget').textContent !== 'Точно видалити?') {
      $('forget').textContent = 'Точно видалити?';
      return;
    }
    try {
      await forgetAccount();
      // Разом з обліковим записом прибираємо й записане з цього пристрою до входу.
      if (trackChoice() === 'yes') {
        $('track').checked = false;
        await chooseTracking(false);
      }
      renderAccount();
    } catch (error) {
      $('account-text').textContent = error.message;
    }
  });

  return { renderAccount, initTracking };
}

// Згода ділитися місцем із власником: питаємо один раз, змінити можна в меню «Ще».
function initTracking() {
  const render = () => {
    $('consent').hidden = trackChoice() !== null;
    $('track').checked = trackChoice() === 'yes';
    $('track-row').hidden = false;
  };
  const choose = (yes) => {
    chooseTracking(yes);
    render();
  };
  $('consent-yes').addEventListener('click', () => choose(true));
  $('consent-no').addEventListener('click', () => choose(false));
  $('track').addEventListener('change', (event) => choose(event.target.checked));
  render();
  visit();
  // Повернення із фону через пів години рахується як новий візит.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) visit();
  });
}
