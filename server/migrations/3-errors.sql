-- Помилки скриптів у браузерах. На власному сервері таблицю створює сам сервер під час запуску (schema.sql),
-- тож цей файл потрібен лише для бази, яку відкривають без нього. Повторний запуск нічого не змінює.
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
