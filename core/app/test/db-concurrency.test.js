'use strict';
// 6 параллельных процессов `recall state event` на новой и на существующей БД - без ошибок.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { openDb, SCHEMA_VERSION } = require('../lib/db');
const { tmpLearner, rm } = require('./helpers');

const CLI = path.join(__dirname, '..', '..', '..', 'bin', 'recall.js');
const N = 6;

function run(dir, i) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, 'state', 'event', 'par.test', JSON.stringify({ i }), `--dir=${dir}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (c) => (out += c));
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

async function burst(dir) {
  const res = await Promise.all(Array.from({ length: N }, (_, i) => run(dir, i)));
  for (const r of res) assert.equal(r.code, 0, `${r.out}\n${r.err}`);
  const db = openDb(dir);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    return db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'par.test'").get().n;
  } finally {
    db.close();
  }
}

test('новая БД: 6 параллельных state event, 3 раунда', async () => {
  for (let round = 0; round < 3; round++) {
    const dir = tmpLearner();
    try {
      assert.equal(await burst(dir), N);
    } finally {
      rm(dir);
    }
  }
});

test('существующая БД: 6 параллельных state event', async () => {
  const dir = tmpLearner();
  try {
    openDb(dir).close();
    assert.equal(await burst(dir), N);
    assert.equal(await burst(dir), 2 * N);
  } finally {
    rm(dir);
  }
});

test('БД старой версии: параллельная миграция не повторяет ALTER TABLE', async () => {
  const dir = tmpLearner();
  try {
    const { DatabaseSync } = require('node:sqlite');
    const fs = require('node:fs');
    fs.mkdirSync(path.join(dir, 'progress'), { recursive: true });
    const db = new DatabaseSync(path.join(dir, 'progress', 'recall.db'));
    db.exec(require('../lib/db').MIGRATIONS[0]);
    db.exec('PRAGMA user_version = 1');
    db.close();
    assert.equal(await burst(dir), N);
  } finally {
    rm(dir);
  }
});
