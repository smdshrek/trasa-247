// Запис стовпчика: в дорозі (місце фіксується в мить натискання) або дотиком по карті.
import { verdict } from './field.js';
import { typedRef } from './data.js';
import { track } from './visit.js';
import { estimate, checkPost, doubtText } from './estimate.js';
import { attachPicker } from './search.js';
import { preparePhoto } from './photo.js';
import { sharing } from './shared.js';
import { t, tt, put, text } from './i18n.js';

const $ = (id) => document.getElementById(id);

// marks: шар позначок відповіді; result, section, saved: відповідь у панелі, стовпчики траси
// й записані стовпчики; whereAmI відповідає на дотик по карті, коли нічого не позначаємо.
export function initMark({ map, marks, setSheet, result, section, saved, whereAmI }) {
  const { show, pin, addDetails } = result;
  let pending = null;
  let markId = 0;
  let marking = false;

  // Кнопка знову просто «Зберегти»: попередження про число більше не стосується того, що введено.
  function resetSave() {
    if (pending) delete pending.confirmed;
    put($('mark-save'), 'common.save');
  }
  $('mark-km').addEventListener('input', resetSave);
  $('mark-road').addEventListener('input', resetSave);

  // «−1» і «+1»: підказка часто хибить на один стовпчик, а набирати число на зупинці незручно.
  function step(by) {
    const value = parseFloat($('mark-km').value.replace(',', '.'));
    if (!Number.isFinite(value)) return $('mark-km').focus();
    $('mark-km').value = String(Math.max(0, Math.round(value) + by));
    resetSave();
  }
  $('mark-less').addEventListener('click', () => step(-1));
  $('mark-more').addEventListener('click', () => step(1));

  // Фото до стовпчика: лише для спільної бази й лише якщо людина сама його вибрала.
  // Тримаємо вже перекодоване (JPEG без EXIF), тож мініатюра показує саме те, що піде на сервер.
  let photo = null;
  let photoId = 0;
  let preparing = false;
  function setPhoto(url, note = 'mark.photoHint') {
    photoId++;
    photo = url;
    preparing = false;
    $('mark-photo-thumb').hidden = !url;
    if (url) $('mark-photo-thumb').src = url;
    else $('mark-photo-thumb').removeAttribute('src');
    $('mark-photo-remove').hidden = !url;
    $('mark-photo-add').hidden = !!url;
    $('mark-photo-add').disabled = false;
    put($('mark-photo-note'), note);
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
    setPhoto(null, 'mark.preparing');
    preparing = true;
    const id = photoId;
    $('mark-photo-add').disabled = true;
    const url = await preparePhoto(file).catch(() => null);
    if (id !== photoId) return;
    if (url) setPhoto(url, 'mark.photoAdded');
    else setPhoto(null, 'mark.photoBad');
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
      pin(position, t('mark.newPost'), true);
      // У режимі карти номер траси лишається з попереднього разу, якщо тут його не видно.
      $('mark-road').value = ref ?? (extra.via === 'map' ? $('mark-road').value : '');
      // Упевнений розрахунок підставляємо одразу: лишається звірити зі стовпчиком і зберегти.
      const guess = found?.sure ? String(Math.round(found.km)) : '';
      $('mark-km').value = guess;
      $('mark-guess').hidden = !guess;
      $('mark').hidden = false;
      renderPhotoRow();
      setSheet('mid');
      show(title, details);
      // Клавіатуру відкриваємо лише коли числа немає.
      if (guess) $('mark-save').focus();
      else $('mark-km').focus();
    } catch (error) {
      show(tt('common.failed'), error.message);
    }
  }

  map.on('click', ({ latlng }) => {
    const position = { lat: latlng.lat, lon: latlng.lng };
    if (!marking) return whereAmI(position);
    // Здалеку пальцем у дорогу не влучити, тому спершу наближаємо.
    if (map.getZoom() < 13) {
      map.setView(latlng, 14);
      return show(tt('mark.zoomed'), tt('mark.tapExactly'));
    }
    closeMark();
    openMark(position, { via: 'map' }, tt('mark.whatNumber'));
  });

  $('at-post').addEventListener('click', () => {
    if (!navigator.geolocation) return show(tt('common.noGeo'), tt('mark.noGeo'));
    setMarking(false);
    const id = markId;
    show(tt('common.finding'), tt('mark.stand'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (id !== markId) return;
        const accuracy = Math.round(coords.accuracy);
        if (accuracy > 50) {
          return show(tt('mark.gpsRough'), tt('mark.gpsRoughWait', { m: accuracy }));
        }
        const position = { lat: coords.latitude, lon: coords.longitude };
        track({ ...position, accuracy, mode: 'mark' });
        openMark(position, { accuracy, gps: [position.lat, position.lon] }, tt('mark.whatWritten'), tt('mark.placeKept', { m: accuracy }));
      },
      (error) => (error.code === error.PERMISSION_DENIED
        ? show(tt('common.noGeoAccess'), tt('mark.noGeo'))
        : show(tt('common.noFix'), tt('mark.retry'))),
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
    );
  });

  function setMarking(on) {
    closeMark();
    marking = on;
    $('map-mark').setAttribute('aria-pressed', on);
    put($('map-mark').querySelector('span'), on ? 'bar.finish' : 'bar.mark');
    if (on) {
      // Торкатися треба карти, тому звільняємо їй місце.
      document.activeElement?.blur();
      setSheet('peek');
    }
  }

  $('map-mark').addEventListener('click', () => {
    setMarking(!marking);
    if (marking) show(tt('mark.tapWhere'), tt('mark.tapTwo'));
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
    if (preparing) return show(tt('mark.wait'), tt('mark.photoNotReady'));
    const { position, extra } = pending;
    const ref = typedRef($('mark-road').value);
    const km = parseFloat($('mark-km').value.replace(',', '.'));
    if (!ref) return show(tt('common.badRef'), tt('common.refExamples'));
    if (!(km >= 0 && km <= 2000)) return show(tt('mark.askKm'), tt('mark.kmExample'));
    try {
      const asked = pending;
      const typed = `${ref} ${km}`;
      const checked = await checkPost(position, ref, km, { via: extra.via, confirmed: asked.confirmed === typed });
      if (pending !== asked) return;
      if (checked.far) return show(tt('mark.far', { ref }), tt('mark.farHint'));
      if (checked.doubt) {
        pending.confirmed = typed;
        put($('mark-save'), 'common.saveAnyway');
        return show(tt('mark.checkNumber'), () => doubtText(km, checked.doubt));
      }
      const share = $('mark-share').checked;
      // Фото береться лише разом зі згодою ділитися; без неї воно не зберігається й не надсилається.
      const picked = sharing && share ? photo : null;
      closeMark();
      const entry = saved.keepPost({ ref, km, position: checked.spot, extra, share, photo: picked });
      const { ways } = checked;
      marks.clearLayers();
      const filled = ways.length ? await section.showSection(ref) : tt('mark.noGeometry');
      const shown = show(tt('common.saved', { ref, km }), () => `${verdict(entry)} ${text(filled)}`);
      // Доля фото відома лише після відповіді сервера: дописуємо, якщо людина ще дивиться на цей запис.
      if (picked) saved.photoNote(entry.time).then((note) => addDetails(note, shown));
    } catch {
      show(tt('mark.saveFailed'), tt('mark.storage'));
    }
  });

  attachPicker($('mark-road'), $('mark-road-list'), setSheet);
}
