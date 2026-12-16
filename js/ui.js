// Дрібні частини інтерфейсу: одометр, висувна панель, стрічка траси.
import { t } from './i18n.js';

// Показує число так, щоб цифри прокручувалися, а не стрибали.
export function roll(element, text) {
  while (element.children.length > text.length) element.lastChild.remove();
  while (element.children.length < text.length) element.append(document.createElement('b'));
  [...text].forEach((char, i) => {
    const cell = element.children[i];
    if (/\d/.test(char)) {
      if (cell.className !== 'digit') {
        cell.className = 'digit';
        const strip = document.createElement('span');
        strip.textContent = '0\n1\n2\n3\n4\n5\n6\n7\n8\n9';
        cell.replaceChildren(strip);
      }
      cell.firstChild.style.transform = `translateY(-${char * 10}%)`;
    } else {
      cell.className = 'char';
      cell.textContent = char;
    }
  });
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', text);
}

// Панель на телефоні має три висоти; на широкому екрані вона збоку й висоту не міняє.
export function initSheet(grip, onResize) {
  const sheet = grip.parentElement;
  // Навіть розгорнута панель лишає карті місце, щоб її підписи не налазили на кнопку 112.
  const heights = () => ({ peek: 252, mid: Math.max(252, Math.round(innerHeight * 0.58)), full: innerHeight - 130 });
  let state = 'peek';
  let drag = null;
  const apply = (px) => {
    document.body.style.setProperty('--sheet', `${px}px`);
    // На широкому екрані панель збоку, і карті місця вистачає.
    document.body.classList.toggle('sheet-full', matchMedia('(max-width: 799px)').matches && px > innerHeight - 200);
    onResize();
  };
  // Висота міняється одразу (карта має знати свій розмір), а панель плавно доїжджає.
  const set = (next) => {
    const before = sheet.offsetHeight;
    state = next;
    apply(heights()[next]);
    const delta = sheet.offsetHeight - before;
    if (delta && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      sheet.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });
    }
  };

  grip.addEventListener('pointerdown', (event) => {
    grip.setPointerCapture(event.pointerId);
    drag = { y: event.clientY, start: heights()[state], moved: false, height: heights()[state] };
  });
  grip.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const delta = drag.y - event.clientY;
    drag.moved ||= Math.abs(delta) > 6;
    if (!drag.moved) return;
    const { peek, full } = heights();
    drag.height = Math.min(full, Math.max(peek, drag.start + delta));
    apply(drag.height);
  });
  const release = () => {
    if (!drag) return;
    const { moved, height } = drag;
    drag = null;
    if (!moved) return set(state === 'mid' ? 'full' : state === 'full' ? 'peek' : 'mid');
    const [nearest] = Object.entries(heights()).sort((a, b) => Math.abs(a[1] - height) - Math.abs(b[1] - height))[0];
    set(nearest);
  };
  grip.addEventListener('pointerup', release);
  grip.addEventListener('pointercancel', release);
  // Натискання з клавіатури приходить без вказівника.
  grip.addEventListener('click', (event) => {
    if (!event.detail) set(state === 'mid' ? 'full' : state === 'full' ? 'peek' : 'mid');
  });
  addEventListener('resize', () => set(state));
  set(state);
  return set;
}

const ROW = 44;
const RANK = { guess: -1, calc: 0, known: 1, shared: 2, own: 3 };

// Стрічка траси: стовпчики по порядку. onFocus викликається, коли людина гортає чи торкається.
export function createRibbon({ section, title, count, progress, list }, onFocus) {
  let rows = [];
  let userScrolls = false;
  let current = -1;
  let own = 0;

  // Підписи стрічки: окремо, щоб після зміни мови перекласти їх без перемальовування.
  const label = (ref) => {
    title.textContent = t('ribbon.title', { ref });
    count.textContent = t('ribbon.count', { own, total: rows.length });
  };

  const highlight = (index) => {
    list.children[current]?.firstChild.removeAttribute('aria-current');
    current = index;
    list.children[current]?.firstChild.setAttribute('aria-current', 'true');
  };
  const scrollTo = (index) => {
    userScrolls = false;
    list.scrollTop = index * ROW;
    highlight(index);
  };

  for (const type of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
    list.addEventListener(type, () => (userScrolls = true), { passive: true });
  }
  list.addEventListener('scroll', () => {
    if (!userScrolls) return;
    const index = Math.min(rows.length - 1, Math.max(0, Math.round(list.scrollTop / ROW)));
    if (index === current) return;
    highlight(index);
    onFocus(rows[index]);
  });

  return {
    render(ref, posts) {
      const byKm = new Map();
      for (const post of posts) {
        const kind = post.own ? 'own' : post.shared ? 'shared' : post.calculated ? (post.guessed ? 'guess' : 'calc') : 'known';
        const had = byKm.get(post.km);
        if (!had || RANK[kind] > RANK[had.kind]) byKm.set(post.km, { ...post, kind });
      }
      const sameRoad = section.dataset.ref === ref;
      const at = sameRoad ? rows[current]?.km : null;
      rows = [...byKm.values()].sort((a, b) => a.km - b.km);
      current = -1;
      list.replaceChildren(
        ...rows.map((post, index) => {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          const plate = document.createElement('span');
          plate.className = `plate plate-${post.kind}`;
          plate.textContent = post.km;
          const about = document.createElement('small');
          about.textContent = t(`ribbon.${post.kind}`);
          button.append(plate, about);
          button.addEventListener('click', () => {
            scrollTo(index);
            onFocus(post, true);
          });
          item.append(button);
          // Пунктир там, де між сусідніми рядками пропущені кілометри.
          if (rows[index + 1]?.km - post.km > 1.5) item.className = 'gap';
          return item;
        }),
      );
      own = rows.filter((p) => p.kind === 'own').length;
      section.dataset.ref = ref;
      section.hidden = false;
      label(ref);
      progress.style.width = `${(own / rows.length) * 100}%`;
      if (at !== null && at !== undefined) this.show(at);
      else scrollTo(0);
    },
    show(km) {
      if (!rows.length) return;
      let best = 0;
      rows.forEach((post, i) => {
        if (Math.abs(post.km - km) < Math.abs(rows[best].km - km)) best = i;
      });
      scrollTo(best);
    },
    // «Ви тут» на стрічці: між рядками пропорційно кілометру.
    car(km) {
      list.querySelector('.car')?.remove();
      if (!rows.length || km === null || km < rows[0].km - 1 || km > rows.at(-1).km + 1) return;
      const next = rows.findIndex((p) => p.km > km);
      const low = next === -1 ? rows.length - 1 : Math.max(0, next - 1);
      const span = (rows[low + 1]?.km ?? rows[low].km + 1) - rows[low].km;
      const car = document.createElement('li');
      car.className = 'car';
      car.textContent = t('ribbon.here');
      car.style.top = `${list.firstChild.offsetTop + (low + (km - rows[low].km) / span) * ROW + ROW / 2 - 11}px`;
      list.append(car);
    },
    hide() {
      section.hidden = true;
    },
    relabel() {
      label(section.dataset.ref);
      rows.forEach((post, i) => {
        list.children[i].querySelector('small').textContent = t(`ribbon.${post.kind}`);
      });
      const car = list.querySelector('.car');
      if (car) car.textContent = t('ribbon.here');
    },
  };
}
