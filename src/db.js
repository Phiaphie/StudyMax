// The database: a single SQLite file that remembers folders, files and settings.
// Uses Node's built-in SQLite, so there is nothing extra to install.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id          TEXT PRIMARY KEY,
  uploader_role_id  TEXT,
  report_channel_id TEXT
);

CREATE TABLE IF NOT EXISTS folders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id   TEXT NOT NULL,
  name       TEXT NOT NULL COLLATE NOCASE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (guild_id, name)
);

CREATE TABLE IF NOT EXISTS upload_sessions (
  token         TEXT PRIMARY KEY,
  guild_id      TEXT NOT NULL,
  channel_id    TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  folder_id     INTEGER,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER,
  pending_key   TEXT,
  pending_name  TEXT,
  pending_type  TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON upload_sessions (user_id, created_at);

CREATE TABLE IF NOT EXISTS files (
  id           TEXT PRIMARY KEY,
  guild_id     TEXT NOT NULL,
  channel_id   TEXT NOT NULL,
  uploader_id  TEXT NOT NULL,
  folder_id    INTEGER,
  name         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  content_type TEXT,
  storage_key  TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_guild ON files (guild_id, created_at);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id     TEXT NOT NULL,
  guild_id    TEXT NOT NULL,
  reporter_id TEXT NOT NULL,
  reason      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

-- Study tools: one row per AI request, so we can limit how many each person makes a day.
CREATE TABLE IF NOT EXISTS ai_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  guild_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_time ON ai_usage (created_at);

-- Saved AI results, so asking again for the same file doesn't use up the free AI allowance.
CREATE TABLE IF NOT EXISTS ai_results (
  file_id    TEXT NOT NULL,
  kind       TEXT NOT NULL,
  result     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (file_id, kind)
);

-- Quizzes in progress (so the answer buttons keep working after a restart).
CREATE TABLE IF NOT EXISTS quizzes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  file_name  TEXT NOT NULL,
  questions  TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  score      INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
`;

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return createStore(db);
}

// Updates databases made by older versions of StudyMax.
function migrate(db) {
  // Files used to expire after a few days. Now they're kept until someone deletes them.
  const columns = db.prepare('PRAGMA table_info(files)').all().map((c) => c.name);
  if (columns.includes('expires_at')) {
    db.exec('DROP INDEX IF EXISTS idx_files_expiry; ALTER TABLE files DROP COLUMN expires_at;');
  }
}

// All the queries the bot and the web server use live here.
function createStore(db) {
  const q = (sql) => db.prepare(sql);

  return {
    raw: db,

    // ----- settings -----
    getSettings(guildId) {
      return q('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId)
        ?? { guild_id: guildId, uploader_role_id: null, report_channel_id: null };
    },
    setUploaderRole(guildId, roleId) {
      q(`INSERT INTO guild_settings (guild_id, uploader_role_id) VALUES (?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET uploader_role_id = excluded.uploader_role_id`).run(guildId, roleId);
    },
    setReportChannel(guildId, channelId) {
      q(`INSERT INTO guild_settings (guild_id, report_channel_id) VALUES (?, ?)
         ON CONFLICT (guild_id) DO UPDATE SET report_channel_id = excluded.report_channel_id`).run(guildId, channelId);
    },

    // ----- folders -----
    createFolder(guildId, name, userId) {
      const info = q('INSERT INTO folders (guild_id, name, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run(guildId, name, userId, Date.now());
      return Number(info.lastInsertRowid);
    },
    findFolder(guildId, name) {
      return q('SELECT * FROM folders WHERE guild_id = ? AND name = ?').get(guildId, name);
    },
    getFolder(id) {
      return q('SELECT * FROM folders WHERE id = ?').get(id);
    },
    listFolders(guildId) {
      return q(`SELECT f.id, f.name, COUNT(fi.id) AS file_count, COALESCE(SUM(fi.size), 0) AS total_size
                FROM folders f LEFT JOIN files fi ON fi.folder_id = f.id
                WHERE f.guild_id = ? GROUP BY f.id ORDER BY f.name`).all(guildId);
    },
    searchFolders(guildId, prefix) {
      return q('SELECT id, name FROM folders WHERE guild_id = ? AND name LIKE ? ESCAPE \'\\\' ORDER BY name LIMIT 25')
        .all(guildId, `%${escapeLike(prefix)}%`);
    },
    deleteFolder(id) {
      // Files in the folder are kept; they just become "unfiled".
      q('UPDATE files SET folder_id = NULL WHERE folder_id = ?').run(id);
      q('UPDATE upload_sessions SET folder_id = NULL WHERE folder_id = ?').run(id);
      q('DELETE FROM folders WHERE id = ?').run(id);
    },

    // ----- upload sessions (one per /upload link) -----
    createSession(session) {
      q(`INSERT INTO upload_sessions (token, guild_id, channel_id, user_id, folder_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        session.token, session.guildId, session.channelId, session.userId,
        session.folderId ?? null, session.createdAt, session.expiresAt,
      );
    },
    getSession(token) {
      return q('SELECT * FROM upload_sessions WHERE token = ?').get(token);
    },
    countRecentSessions(userId, since) {
      return q('SELECT COUNT(*) AS n FROM upload_sessions WHERE user_id = ? AND created_at >= ?').get(userId, since).n;
    },
    setPending(token, key, name, type) {
      q('UPDATE upload_sessions SET pending_key = ?, pending_name = ?, pending_type = ? WHERE token = ?')
        .run(key, name, type, token);
    },
    markSessionUsed(token) {
      // Returns true only for the first caller, so a link can't be used twice.
      const info = q('UPDATE upload_sessions SET used_at = ? WHERE token = ? AND used_at IS NULL').run(Date.now(), token);
      return info.changes === 1;
    },
    deleteOldSessions(before) {
      q('DELETE FROM upload_sessions WHERE expires_at < ?').run(before);
    },
    unusedPendingKeys(before) {
      return q('SELECT token, pending_key FROM upload_sessions WHERE used_at IS NULL AND pending_key IS NOT NULL AND expires_at < ?')
        .all(before);
    },

    // ----- files -----
    addFile(file) {
      q(`INSERT INTO files (id, guild_id, channel_id, uploader_id, folder_id, name, size, content_type, storage_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        file.id, file.guildId, file.channelId, file.uploaderId, file.folderId ?? null,
        file.name, file.size, file.contentType ?? null, file.storageKey, file.createdAt,
      );
    },
    getFile(id) {
      return q(`SELECT fi.*, fo.name AS folder_name FROM files fi LEFT JOIN folders fo ON fo.id = fi.folder_id
                WHERE fi.id = ?`).get(id);
    },
    listFiles(guildId, { search = null, folderId = null, uploaderId = null, limit = 10 } = {}) {
      const where = ['fi.guild_id = ?'];
      const args = [guildId];
      if (search) { where.push("fi.name LIKE ? ESCAPE '\\'"); args.push(`%${escapeLike(search)}%`); }
      if (folderId) { where.push('fi.folder_id = ?'); args.push(folderId); }
      if (uploaderId) { where.push('fi.uploader_id = ?'); args.push(uploaderId); }
      args.push(limit);
      return q(`SELECT fi.*, fo.name AS folder_name FROM files fi LEFT JOIN folders fo ON fo.id = fi.folder_id
                WHERE ${where.join(' AND ')} ORDER BY fi.created_at DESC LIMIT ?`).all(...args);
    },
    searchFiles(guildId, text) {
      return q("SELECT id, name FROM files WHERE guild_id = ? AND name LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 25")
        .all(guildId, `%${escapeLike(text)}%`);
    },
    guildUsage(guildId) {
      return q('SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS files FROM files WHERE guild_id = ?').get(guildId);
    },
    // Space used by every server together, so we stay under the storage plan's limit.
    totalUsage() {
      return q('SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS files FROM files').get();
    },
    deleteFile(id) {
      q('DELETE FROM files WHERE id = ?').run(id);
    },

    // ----- study tools -----
    addAIUsage(userId, guildId, at = Date.now()) {
      q('INSERT INTO ai_usage (user_id, guild_id, created_at) VALUES (?, ?, ?)').run(userId, guildId, at);
    },
    countAIUsage(since, userId = null) {
      return userId
        ? q('SELECT COUNT(*) AS n FROM ai_usage WHERE created_at >= ? AND user_id = ?').get(since, userId).n
        : q('SELECT COUNT(*) AS n FROM ai_usage WHERE created_at >= ?').get(since).n;
    },
    getAIResult(fileId, kind) {
      return q('SELECT result FROM ai_results WHERE file_id = ? AND kind = ?').get(fileId, kind)?.result ?? null;
    },
    saveAIResult(fileId, kind, result) {
      q(`INSERT INTO ai_results (file_id, kind, result, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (file_id, kind) DO UPDATE SET result = excluded.result, created_at = excluded.created_at`)
        .run(fileId, kind, result, Date.now());
    },
    createQuiz(quiz) {
      q('INSERT INTO quizzes (id, user_id, file_name, questions, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(quiz.id, quiz.userId, quiz.fileName, JSON.stringify(quiz.questions), Date.now());
    },
    getQuiz(id) {
      const row = q('SELECT * FROM quizzes WHERE id = ?').get(id);
      return row ? { ...row, questions: JSON.parse(row.questions) } : null;
    },
    // Records an answer only if it's for the current question, so double clicks count once.
    answerQuiz(id, position, correct) {
      const info = q('UPDATE quizzes SET position = position + 1, score = score + ? WHERE id = ? AND position = ?')
        .run(correct ? 1 : 0, id, position);
      return info.changes === 1;
    },
    // Old usage rows, quizzes, and saved results for files that no longer exist.
    cleanupStudyData(before) {
      q('DELETE FROM ai_usage WHERE created_at < ?').run(before);
      q('DELETE FROM quizzes WHERE created_at < ?').run(before);
      q('DELETE FROM ai_results WHERE file_id NOT IN (SELECT id FROM files)').run();
    },

    // ----- reports -----
    addReport(fileId, guildId, reporterId, reason) {
      q('INSERT INTO reports (file_id, guild_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(fileId, guildId, reporterId, reason, Date.now());
    },
  };
}

function escapeLike(text) {
  return String(text).replace(/[\\%_]/g, (c) => `\\${c}`);
}
