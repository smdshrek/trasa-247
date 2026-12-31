-- Таблиці спільної бази. Виконати один раз у консолі D1.
-- Лише для НОВОЇ бази: наявну оновлюють файлами з migrations/.
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL,
  km REAL NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sender TEXT,
  user_id INTEGER,
  auto INTEGER NOT NULL DEFAULT 0,
  approved_by INTEGER
);
CREATE INDEX IF NOT EXISTS posts_place ON posts (status, lat, lon);
CREATE INDEX IF NOT EXISTS posts_road ON posts (ref, km);
CREATE INDEX IF NOT EXISTS posts_user ON posts (user_id, status);

-- Хто увійшов через Google: лише ідентифікатор і пошта.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'trusted', 'blocked')),
  created TEXT NOT NULL DEFAULT (date('now'))
);
-- Сеанси: зберігається лише відбиток ключа сеансу.
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('app', 'admin')),
  expires INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
-- Відбитки заблокованих, які видалили обліковий запис: щоб не почати з чистого аркуша.
CREATE TABLE IF NOT EXISTS banned (hash TEXT PRIMARY KEY) WITHOUT ROWID;
-- Налаштування власника (зараз: чи показувати згенеровані стовпчики).
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
-- Незавершені входи, живуть кілька хвилин.
CREATE TABLE IF NOT EXISTS logins (
  state TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  nonce TEXT NOT NULL,
  scope TEXT NOT NULL,
  created INTEGER NOT NULL,
  grant_hash TEXT UNIQUE,
  user_id INTEGER
) WITHOUT ROWID;

-- Паролі адмінів (лише сіль і відбиток). Задаються командою на сервері: set-password.sh.
CREATE TABLE IF NOT EXISTS passwords (email TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, iterations INTEGER NOT NULL) WITHOUT ROWID;

-- Скарги «тут помилка»: місце самого стовпчика, не людини. sender не дає повторити ту саму скаргу за день.
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL,
  km REAL NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  sender TEXT NOT NULL,
  created TEXT NOT NULL DEFAULT (date('now')),
  UNIQUE (ref, km, lat, lon, kind, sender)
);

-- Повідомлення розробнику. sender не дає надіслати те саме двічі за день.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  contact TEXT NOT NULL,
  sender TEXT NOT NULL,
  created TEXT NOT NULL DEFAULT (date('now')),
  UNIQUE (text, contact, sender)
);

-- Фото стовпчика як доказ числа: один JPEG на стовпчик, без часу й інших відомостей.
-- Видно всім лише для схваленого; разом із відхиленим стовпчиком видаляється.
CREATE TABLE IF NOT EXISTS photos (post_id INTEGER PRIMARY KEY, data BLOB NOT NULL);

-- Заправки, додані людьми (решта з OpenStreetMap лежить у data/fuel.json). Без часу й адрес.
CREATE TABLE IF NOT EXISTS fuel (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sender TEXT,
  user_id INTEGER
);
CREATE INDEX IF NOT EXISTS fuel_place ON fuel (status, lat, lon);

-- Дорожні знаки, додані людьми. code: номер за ПДР, name: назва населеного пункту. Без часу й адрес.
CREATE TABLE IF NOT EXISTS signs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sender TEXT,
  user_id INTEGER
);
CREATE INDEX IF NOT EXISTS signs_place ON signs (status, lat, lon);
-- Курс руху (градуси), для якого діє знак. Немає рядка: в обидва боки або невідомо.
CREATE TABLE IF NOT EXISTS sign_courses (sign_id INTEGER PRIMARY KEY, course INTEGER NOT NULL);

-- Лічильники запитів за добу (без адрес, лише відбитки).
CREATE TABLE IF NOT EXISTS hits (key TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;

-- Статистика для власника (server/visits.js). Без IP-адрес; місце лише зі згодою людини.
CREATE TABLE IF NOT EXISTS visitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  user_id INTEGER,
  device TEXT NOT NULL,
  browser TEXT NOT NULL,
  country TEXT NOT NULL,
  app INTEGER NOT NULL DEFAULT 0,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visitors_last ON visitors (last);
CREATE INDEX IF NOT EXISTS visitors_user ON visitors (user_id);
CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, visitor_id INTEGER NOT NULL, started INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS visits_visitor ON visits (visitor_id, seen);
CREATE INDEX IF NOT EXISTS visits_seen ON visits (seen);
CREATE TABLE IF NOT EXISTS points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  ref TEXT,
  km REAL,
  accuracy INTEGER,
  mode TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS points_visitor ON points (visitor_id, at);
CREATE INDEX IF NOT EXISTS points_at ON points (at);

-- Помилки скриптів у браузерах (server/errors.js). Однакові зливаються в один рядок із лічильником n.
-- Без IP-адрес і місця; device: система й браузер словами; старші за 30 днів видаляються.
CREATE TABLE IF NOT EXISTS errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fp TEXT NOT NULL UNIQUE,
  message TEXT NOT NULL,
  source TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  stack TEXT NOT NULL,
  kind TEXT NOT NULL,
  build TEXT NOT NULL,
  device TEXT NOT NULL,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL,
  n INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS errors_last ON errors (last);
