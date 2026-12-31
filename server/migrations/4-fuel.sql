-- Заправки від користувачів. На власному сервері таблицю створює сам сервер під час запуску (schema.sql),
-- тож цей файл потрібен лише для бази, яку відкривають без нього. Повторний запуск нічого не змінює.
CREATE TABLE IF NOT EXISTS fuel (id INTEGER PRIMARY KEY AUTOINCREMENT, lat REAL NOT NULL, lon REAL NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', sender TEXT, user_id INTEGER);
CREATE INDEX IF NOT EXISTS fuel_place ON fuel (status, lat, lon);
