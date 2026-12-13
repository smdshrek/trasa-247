-- Вхід через Google. Виконати в консолі D1 один раз, ДО оновлення коду сервера.
-- Повторний запуск ALTER скаже «duplicate column»: це означає, що вже зроблено.
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'trusted', 'blocked')), created TEXT NOT NULL DEFAULT (date('now')));
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('app', 'admin')), expires INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS logins (state TEXT PRIMARY KEY, challenge TEXT NOT NULL, nonce TEXT NOT NULL, scope TEXT NOT NULL, created INTEGER NOT NULL, grant_hash TEXT UNIQUE, user_id INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS banned (hash TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
ALTER TABLE posts ADD COLUMN user_id INTEGER;
ALTER TABLE posts ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN approved_by INTEGER;
CREATE INDEX IF NOT EXISTS posts_user ON posts (user_id, status);
