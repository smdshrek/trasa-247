-- Фото стовпчиків. На власному сервері таблицю створює сам сервер під час запуску (schema.sql),
-- тож цей файл потрібен лише для бази, яку відкривають без нього. Повторний запуск нічого не змінює.
CREATE TABLE IF NOT EXISTS photos (post_id INTEGER PRIMARY KEY, data BLOB NOT NULL);
