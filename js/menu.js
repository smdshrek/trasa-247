// Меню «Ще»: зв'язок із розробником, обліковий запис і згода ділитися місцем.
import { sharing, sendFeedback, config, signedIn, signIn, account, signOut, forgetAccount } from './shared.js';
import { TELEGRAM } from './config.js';
import { visit, trackChoice, chooseTracking } from './visit.js';
import { t, put, onLangChange } from './i18n.js';

const $ = (id) => document.getElementById(id);

// Обліковий запис у меню «Ще». Без налаштованого входу на сервері блок сховано.
// Стан облікового запису: trusted, blocked чи normal (тексти account.* у js/lang).
const STATUSES = ['trusted', 'blocked', 'normal'];

export function initMenu() {
  let forgetAsked = false; // «Видалити обліковий запис» уже питало «Точно?»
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
  onLangChange(() => renderAccount());

  $('contact-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = $('contact-text').value.trim();
    if (!text) {
      put($('contact-status'), 'contact.empty');
      return;
    }
    $('contact-send').disabled = true;
    put($('contact-status'), 'common.sending');
    const result = await sendFeedback(text, $('contact-reply').value.trim());
    $('contact-send').disabled = false;
    // Невдале повідомлення лишається в полі, щоб не набирати вдруге.
    if (result === 'sent') $('contact-text').value = '';
    put($('contact-status'), `contact.${result}`);
  });

  async function renderAccount() {
    const signed = signedIn();
    $('account').hidden = !sharing || !(config().signin || signed);
    $('signin').hidden = signed;
    $('signout').hidden = !signed;
    $('forget').hidden = !signed;
    forgetAsked = false;
    put($('forget'), 'account.forget');
    $('account-text').textContent = t(signed ? 'account.signedIn' : 'account.invite');
    if (!signed || $('account').hidden) return;
    try {
      const me = await account();
      const status = STATUSES.includes(me.status) ? t(`account.${me.status}`) : me.status;
      $('account-text').textContent = t('account.info', { status, approved: me.approved, rejected: me.rejected, pending: me.pending });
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
    if (!forgetAsked) {
      forgetAsked = true;
      put($('forget'), 'account.forgetSure');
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
// Питаємо не одразу при відкритті, а коли людина вперше сама просить визначити місце:
// тоді вона вже бачила, навіщо сайт, і вікно не закриває карту, поки вона ще нічого не зробила.
const ASKS = ['locate', 'drive', 'at-post'];

function initTracking() {
  let asked = false;
  const render = () => {
    $('consent').hidden = !asked || trackChoice() !== null;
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
  for (const id of ASKS) {
    $(id).addEventListener('click', () => {
      asked = true;
      render();
    });
  }
  render();
  visit();
  // Повернення із фону через пів години рахується як новий візит.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) visit();
  });
}
