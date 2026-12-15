// Запис стовпчика: в дорозі (місце фіксується в мить натискання) або дотиком по карті.
import { verdict } from './field.js';
import { normalizeRef } from './data.js';
import { track } from './visit.js';
import { estimate, checkPost, doubtText } from './estimate.js';
import { attachPicker } from './search.js';
import { preparePhoto } from './photo.js';
import { sharing } from './shared.js';

const $ = (id) => document.getElementById(id);

// marks: шар позначок відповіді; result, section, saved: відповідь у панелі, стовпчики траси
// й записані стовпчики; whereAmI відповідає на дотик по карті, коли нічого не позначаємо.
export function initMark({ map, marks, setSheet, result, section, saved, whereAmI }) {
  const { show, pin } = result;
  let pending = null;
  let markId = 0;
  let marking = false;

  // Кнопка знову просто «Зберегти»: попередження про число більше не стосується того, що введено.
  function resetSave() {
    if (pending) delete pending.confirmed;
    $('mark-save').textContent = 'Зберегти';
  }
  $('mark-km').addEventListener('input', resetSave);
  $('mark-road').addEventListener('input', resetSave);

  // Фото до стовпчика: лише для спільної бази й лише якщо людина сама його вибрала.
  // Тримаємо вже перекодоване (JPEG без EXIF), тож мініатюра показує саме те, що піде на сервер.
  let photo = null;
  let photoId = 0;
  let preparing = false;
  const PHOTO_HINT = $('mark-photo-note').textContent;
  function setPhoto(url, note = PHOTO_HINT) {
    photoId++;
    photo = url;
    preparing = false;
    $('mark-photo-thumb').hidden = !url;
    if (url) $('mark-photo-thumb').src = url;
    else $('mark-photo-thumb').removeAttribute('src');
    $('mark-photo-remove').hidden = !url;
    $('mark-photo-add').hidden = !!url;
    $('mark-photo-add').disabled = false;
    $('mark-photo-note').textContent = note;
    $('mark-photo-file').value = '';
  }
  const renderPhotoRow = () => {
    const offered = sharing && $('mark-share').checked;
    $('mark-photo').hidden = !offered;
    // Без галочки фото нікуди не піде, тож і тримати його нема чого.
    if (!offered && photo) setPhoto(null);
  };
  $('mark-share').addEventListener('change', renderPhotoRow);
  $('mark-photo-add').addEventListener('click', () => $('mark-photo-file').click());
  $('mark-photo-remove').addEventListener('click', () => {
    setPhoto(null);
    $('mark-photo-add').focus();
  });
  $('mark-photo-file').addEventListener('change', async () => {
    const file = $('mark-photo-file').files[0];
    if (!file) return;
    setPhoto(null, 'Готую фото…');
    preparing = true;
    const id = photoId;
    $('mark-photo-add').disabled = true;
    const url = await preparePhoto(file).catch(() => null);
    if (id !== photoId) return;
    if (url) setPhoto(url, 'Фото додано. Його побачать після перевірки, без даних про місце й телефон.');
    else setPhoto(null, 'Не вдалося прочитати фото. Спробуйте інше або збережіть без фото.');
  });

  function closeMark() {
    markId++;
    resetSave();
    pending = null;
    setPhoto(null);
    $('mark').hidden = true;
  }

  // Відкриває форму для стовпчика в точці position. extra: звідки взялася точка.
  async function openMark(position, extra, title, details = '') {
    const id = markId;
    try {
      const { ref, found } = await estimate(position);
      if (id !== markId) return;
      const shown = found && { ref, km: found.km, sure: found.sure, alternative: found.alternative ?? null };
      pending = { position, extra: { ...extra, shown } };
      resetSave();
      marks.clearLayers();
      pin(position, 'Новий стовпчик', true);
      // У режимі карти номер траси лишається з попереднього разу, якщо тут його не видно.
      $('mark-road').value = ref ?? (extra.via === 'map' ? $('mark-road').value : '');
      $('mark-km').value = '';
      $('mark').hidden = false;
      renderPhotoRow();
      setSheet('mid');
      show(title, details);
      $('mark-km').focus();
    } catch (error) {
      show('Не вдалося', error.message);
    }
  }

  map.on('click', ({ latlng }) => {
    const position = { lat: latlng.lat, lon: latlng.lng };
    if (!marking) return whereAmI(position);
    // Здалеку пальцем у дорогу не влучити, тому спершу наближаємо.
    if (map.getZoom() < 13) {
      map.setView(latlng, 14);
      return show('Наблизив карту', 'Торкніться точно місця стовпчика.');
    }
    closeMark();
    openMark(position, { via: 'map' }, 'Яке число на цьому стовпчику?');
  });

  $('at-post').addEventListener('click', () => {
    if (!navigator.geolocation) return show('Геолокація недоступна', 'Без неї стовпчик записати не вийде.');
    setMarking(false);
    const id = markId;
    show('Визначаю ваше місце…', 'Стійте біля стовпчика.');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (id !== markId) return;
        const accuracy = Math.round(coords.accuracy);
        if (accuracy > 50) {
          return show('Сигнал GPS ще неточний', `Похибка близько ${accuracy} м. Зачекайте й натисніть ще раз.`);
        }
        const position = { lat: coords.latitude, lon: coords.longitude };
        track({ ...position, accuracy, mode: 'mark' });
        openMark(position, { accuracy, gps: [position.lat, position.lon] }, 'Що написано на стовпчику?', `Місце запам’ятав, точність GPS ±${accuracy} м.`);
      },
      () => show('Немає доступу до геолокації', 'Без неї стовпчик записати не вийде.'),
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
    );
  });

  function setMarking(on) {
    closeMark();
    marking = on;
    $('map-mark').setAttribute('aria-pressed', on);
    $('map-mark').querySelector('span').textContent = on ? 'Завершити' : 'Позначити';
    if (on) {
      // Торкатися треба карти, тому звільняємо їй місце.
      document.activeElement?.blur();
      setSheet('peek');
    }
  }

  $('map-mark').addEventListener('click', () => {
    setMarking(!marking);
    if (marking) show('Торкніться карти там, де стоїть стовпчик', 'Позначте два або більше на одній трасі, і решта розставиться сама.');
    else $('result').hidden = true;
  });

  $('mark-cancel').addEventListener('click', () => {
    closeMark();
    $('result').hidden = true;
  });

  $('mark').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!pending) return;
    // Інакше стовпчик тихо пішов би без фото, яке людина щойно вибрала.
    if (preparing) return show('Зачекайте секунду', 'Фото ще готується.');
    const { position, extra } = pending;
    const ref = normalizeRef($('mark-road').value);
    const km = parseFloat($('mark-km').value.replace(',', '.'));
    if (!ref) return show('Незрозумілий номер траси', 'Приклади: М-06, Н-11, Т-10-12.');
    if (!(km >= 0 && km <= 2000)) return show('Вкажіть кілометр зі стовпчика', 'Наприклад: 120.');
    try {
      const asked = pending;
      const typed = `${ref} ${km}`;
      const checked = await checkPost(position, ref, km, { via: extra.via, confirmed: asked.confirmed === typed });
      if (pending !== asked) return;
      if (checked.far) return show(`Точка далеко від траси ${ref}`, 'Торкніться ближче до дороги або виправте номер.');
      if (checked.doubt) {
        pending.confirmed = typed;
        $('mark-save').textContent = 'Все одно зберегти';
        return show('Перевірте число на стовпчику', doubtText(km, checked.doubt));
      }
      const share = $('mark-share').checked;
      // Фото береться лише разом зі згодою ділитися; без неї воно не зберігається й не надсилається.
      const picked = sharing && share ? photo : null;
      closeMark();
      const entry = saved.keepPost({ ref, km, position: checked.spot, extra, share, photo: picked });
      const { ways } = checked;
      marks.clearLayers();
      const filled = ways.length
        ? await section.showSection(ref)
        : 'Геометрії цієї траси тут немає, тому розставити стовпчики вздовж неї не вийде.';
      const title = `Збережено: ${ref}, ${km} км`;
      show(title, `${verdict(entry)} ${filled}`);
      // Доля фото відома лише після відповіді сервера: дописуємо, якщо людина ще дивиться на цей запис.
      if (picked) {
        saved.photoNote(entry.time).then((note) => {
          if ($('result-title').textContent === title && !$('result').hidden) $('result-details').textContent += ` ${note}`;
        });
      }
    } catch {
      show('Не вдалося зберегти', 'Перевірте, чи браузер дозволяє зберігати дані (не приватний режим).');
    }
  });

  attachPicker($('mark-road'), $('mark-road-list'), setSheet);
}
