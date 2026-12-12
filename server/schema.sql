-- Таблиці спільної бази. Виконати один раз у консолі D1.
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL,
  km REAL NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sender TEXT
);
CREATE INDEX IF NOT EXISTS posts_place ON posts (status, lat, lon);
CREATE INDEX IF NOT EXISTS posts_road ON posts (ref, km);

-- Лічильники запитів за добу (без адрес, лише відбитки).
CREATE TABLE IF NOT EXISTS hits (key TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;
