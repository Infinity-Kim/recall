'use strict';
/**
 * progress/recall.db - SQLite через node:sqlite (Node >= 22.5; на 22.5-22.12 нужен флаг --experimental-sqlite).
 * Миграции - по PRAGMA user_version.
 */
const fs = require('node:fs');
const path = require('node:path');

function loadSqlite() {
  const orig = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const msg = typeof warning === 'string' ? warning : warning && warning.message;
    if (msg && /SQLite/i.test(msg)) return;
    return orig.call(this, warning, ...rest);
  };
  try {
    return require('node:sqlite');
  } catch (e) {
    const err = new Error(
      `Нужен Node >= 22.5 с модулем node:sqlite (сейчас ${process.version}). ` +
        'На Node 22.5-22.12 запускай с флагом --experimental-sqlite.'
    );
    err.cause = e;
    throw err;
  } finally {
    process.emitWarning = orig;
  }
}

const MIGRATIONS = [
  // 1: базовая схема из договора
  `
  CREATE TABLE IF NOT EXISTS card_state (
    card_id TEXT PRIMARY KEY,
    due TEXT,
    stability REAL,
    difficulty REAL,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    state INTEGER NOT NULL DEFAULT 0,
    last_review TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_card_state_due ON card_state(due);
  CREATE TABLE IF NOT EXISTS review_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    rating INTEGER NOT NULL,
    state_before INTEGER,
    elapsed_days REAL,
    scheduled_days REAL,
    retrievability REAL,
    stability REAL,
    difficulty REAL,
    due TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_review_log_card ON review_log(card_id);
  CREATE INDEX IF NOT EXISTS idx_review_log_ts ON review_log(ts);
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind, ts);
  CREATE TABLE IF NOT EXISTS trainer_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trainer_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    submission TEXT,
    result TEXT,
    score REAL
  );
  CREATE INDEX IF NOT EXISTS idx_trainer_attempts_trainer ON trainer_attempts(trainer_id);
  CREATE TABLE IF NOT EXISTS tracker (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company TEXT NOT NULL,
    role TEXT,
    source TEXT,
    stage TEXT NOT NULL DEFAULT 'found',
    stage_ts TEXT,
    salary_from INTEGER,
    salary_to INTEGER,
    notes TEXT,
    next_action TEXT,
    next_date TEXT
  );
  CREATE TABLE IF NOT EXISTS interview_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    answer_text TEXT,
    grade INTEGER,
    feedback TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_interview_attempts_q ON interview_attempts(question_id);
  `,
  // 2: воронка - дата создания, ссылка, максимальная достигнутая стадия (для конверсий после отказа)
  `
  ALTER TABLE tracker ADD COLUMN created_ts TEXT;
  ALTER TABLE tracker ADD COLUMN url TEXT;
  ALTER TABLE tracker ADD COLUMN max_stage TEXT;
  `,
  // 3: дневные снимки компетенций - база для «доказательств роста» (было - стало)
  `
  CREATE TABLE IF NOT EXISTS competency_history (
    date TEXT NOT NULL,
    key TEXT NOT NULL,
    p_known REAL NOT NULL,
    observations INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (date, key)
  );
  `,
];

const SCHEMA_VERSION = MIGRATIONS.length;

const userVersion = (db) => db.prepare('PRAGMA user_version').get().user_version;

/**
 * Миграции под BEGIN IMMEDIATE: версию перечитываем внутри транзакции, чтобы параллельный
 * процесс, успевший мигрировать первым, не привёл к повторному ALTER TABLE.
 */
function migrate(db) {
  if (userVersion(db) >= MIGRATIONS.length) return;
  db.exec('BEGIN IMMEDIATE'); // вне try: при SQLITE_BUSY откатывать нечего
  try {
    for (let i = userVersion(db); i < MIGRATIONS.length; i++) {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const isBusy = (e) => !!e && (e.errcode === 5 || e.errcode === 6 || /database is (locked|busy)|SQLITE_BUSY/i.test(String(e.message)));

/**
 * Повтор при SQLITE_BUSY. busy_timeout покрывает не всё: смена journal_mode на новой БД,
 * которую в ту же секунду открывают другие процессы, отдаёт BUSY сразу, без ожидания.
 */
function retryBusy(fn, ms = 5000) {
  const until = Date.now() + ms;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (!isBusy(e) || Date.now() > until) throw e;
      Atomics.wait(sleeper, 0, 0, Math.min(50, 5 * (i + 1)));
    }
  }
}

/** Открыть БД обучалки. dir - корень обучалки; файл progress/recall.db. */
function openDb(dir, { file } = {}) {
  const { DatabaseSync } = loadSqlite();
  const dbFile = file || path.join(dir, 'progress', 'recall.db');
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  // busy_timeout до WAL: переключение журнала на новой БД ждёт чужую блокировку, а не падает SQLITE_BUSY
  db.exec('PRAGMA busy_timeout = 3000');
  retryBusy(() => {
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') db.exec('PRAGMA journal_mode = WAL');
  });
  db.exec('PRAGMA foreign_keys = ON');
  retryBusy(() => migrate(db));
  return db;
}

/** Выполнить fn в транзакции. */
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, migrate, tx, SCHEMA_VERSION, MIGRATIONS };
