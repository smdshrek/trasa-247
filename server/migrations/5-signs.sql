-- Дорожні знаки від користувачів. На власному сервері таблицю створює сам сервер під час запуску (schema.sql),
-- тож цей файл потрібен лише для бази, яку відкривають без нього. Повторний запуск нічого не змінює.
CREATE TABLE IF NOT EXISTS signs (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', sender TEXT, user_id INTEGER);
CREATE INDEX IF NOT EXISTS signs_place ON signs (status, lat, lon);
CREATE TABLE IF NOT EXISTS sign_courses (sign_id INTEGER PRIMARY KEY, course INTEGER NOT NULL);
