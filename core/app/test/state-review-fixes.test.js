'use strict';
// Состояние: битые JSON-файлы не перезаписываются, форма {cards:[...]}, limit, воронка, шкала попыток.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Recall, UserError, cli } = require('../lib/state');
const { start } = require('../server');
const { tmpLearner, clock, rm } = require('./helpers');

function setup() {
  const dir = tmpLearner();
  const r = new Recall(dir, { now: clock() });
  return { dir, r, done: () => (r.close(), rm(dir)) };
}

const BROKEN = '[{"id": "c1", "front": "f", "back": "b"},';

test('cardsAdd: битый custom.json - UserError с именем файла, файл не тронут', () => {
  const { dir, r, done } = setup();
  try {
    const f = path.join(dir, 'learning/cards/custom.json');
    fs.writeFileSync(f, BROKEN);
    assert.throws(() => r.cardsAdd({ id: 'n1', front: 'f', back: 'b' }), (e) => e instanceof UserError && /custom\.json/.test(e.message));
    assert.equal(fs.readFileSync(f, 'utf8'), BROKEN);
    assert.equal(r.events({ kind: 'cards.add' }).events.length, 0);
    // объект без cards - тоже не перезаписываем
    fs.writeFileSync(f, '{"note":"моё"}');
    assert.throws(() => r.cardsAdd({ id: 'n1', front: 'f', back: 'b' }), UserError);
    assert.equal(fs.readFileSync(f, 'utf8'), '{"note":"моё"}');
  } finally {
    done();
  }
});

test('cardsAdd: форма {cards:[...]} сохраняется вместе с прочими полями', () => {
  const { dir, r, done } = setup();
  try {
    const f = path.join(dir, 'learning/cards/custom.json');
    fs.writeFileSync(f, JSON.stringify({ title: 'мои', cards: [{ id: 'c1', front: 'f', back: 'b' }] }));
    const res = r.cardsAdd([{ id: 'c2', front: 'f2', back: 'b2' }, { id: 'c1', front: 'f1', back: 'b1' }]);
    assert.deepEqual(res.added, ['c2']);
    assert.deepEqual(res.updated, ['c1']);
    const v = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(v.title, 'мои');
    assert.deepEqual(v.cards.map((c) => [c.id, c.front]), [['c1', 'f1'], ['c2', 'f2']]);
    assert.ok(r.content.cards().byId.has('c2'));
    // массив остаётся массивом
    fs.writeFileSync(f, '[]');
    r.cardsAdd({ id: 'c3', front: 'f', back: 'b' });
    assert.ok(Array.isArray(JSON.parse(fs.readFileSync(f, 'utf8'))));
  } finally {
    done();
  }
});

test('seedMistakes: битый mistakes.json или mistakes_log.json - UserError, ничего не пишется', () => {
  const { dir, r, done } = setup();
  try {
    const cardsFile = path.join(dir, 'learning/cards/mistakes.json');
    const logFile = path.join(dir, 'progress/mistakes_log.json');
    const logBefore = fs.readFileSync(logFile, 'utf8');
    fs.writeFileSync(cardsFile, BROKEN);
    assert.throws(() => r.seedMistakes([{ mistake: 'q', fix: 'a' }]), (e) => e instanceof UserError && /mistakes\.json/.test(e.message));
    assert.equal(fs.readFileSync(cardsFile, 'utf8'), BROKEN);
    assert.equal(fs.readFileSync(logFile, 'utf8'), logBefore);

    fs.rmSync(cardsFile);
    fs.writeFileSync(logFile, '{"entries": [');
    assert.throws(() => r.seedMistakes([{ mistake: 'q', fix: 'a' }]), (e) => e instanceof UserError && /mistakes_log\.json/.test(e.message));
    assert.ok(!fs.existsSync(cardsFile), 'mistakes.json не должен появиться');
    assert.equal(fs.readFileSync(logFile, 'utf8'), '{"entries": [');
    assert.equal(r.events({ kind: 'mistakes.seed' }).events.length, 0);
  } finally {
    done();
  }
});

test('seedMistakes: форма {cards:[...]} в mistakes.json сохраняется', () => {
  const { dir, r, done } = setup();
  try {
    const cardsFile = path.join(dir, 'learning/cards/mistakes.json');
    fs.writeFileSync(cardsFile, JSON.stringify({ cards: [{ id: 'mist-001', front: 'старая', back: 'b', tags: ['mistake'] }] }));
    const res = r.seedMistakes([{ mistake: 'новая', fix: 'a' }, { mistake: 'старая', fix: 'b2' }]);
    assert.equal(res.added.length, 1);
    assert.deepEqual(res.updated, ['mist-001']);
    const v = JSON.parse(fs.readFileSync(cardsFile, 'utf8'));
    assert.ok(!Array.isArray(v) && Array.isArray(v.cards));
    assert.equal(v.cards.length, 2);
  } finally {
    done();
  }
});

test('reflectionAdd: битый reflection_log.json - UserError, файл не тронут; API - 400', async () => {
  const { dir, r, done } = setup();
  const f = path.join(dir, 'progress/reflection_log.json');
  fs.writeFileSync(f, '{"entries": [');
  try {
    assert.throws(() => r.reflectionAdd({ text: 'x' }), (e) => e instanceof UserError && /reflection_log\.json/.test(e.message));
    assert.equal(fs.readFileSync(f, 'utf8'), '{"entries": [');
    const app = await start({ dir, port: 0, quiet: true });
    try {
      const post = (p, b) => fetch(app.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      assert.equal((await post('/api/reflection', { text: 'x' })).status, 400);
      fs.writeFileSync(path.join(dir, 'learning/cards/custom.json'), BROKEN);
      assert.equal((await post('/api/cards', { id: 'n1', front: 'f', back: 'b' })).status, 400);
    } finally {
      await app.close();
    }
    assert.equal(fs.readFileSync(f, 'utf8'), '{"entries": [');
  } finally {
    done();
  }
});

test('limit: целое > 0, иначе дефолт', () => {
  const { dir, r, done } = setup();
  try {
    for (let i = 0; i < 60; i++) r.event('k', { i });
    for (const bad of [0, -3, 1.5, 'abc', '', null, undefined, NaN, '2.5']) {
      assert.equal(r.events({ limit: bad }).events.length, 50, String(bad));
    }
    assert.equal(r.events({ limit: '7' }).events.length, 7);
    assert.equal(r.events({ limit: 3 }).events.length, 3);
    for (let i = 0; i < 3; i++) r.attemptAdd('fund-estimate-feed', { score: 50 });
    assert.equal(r.attempts({ limit: 0 }).attempts.length, 3);
    assert.equal(r.attempts({ limit: 2 }).attempts.length, 2);
    assert.equal(r.due({ limit: 0 }).cards.length, r.due({ limit: 50 }).cards.length);
    assert.equal(r.due({ limit: 'x' }).cards.length, r.due({}).cards.length);
    assert.equal(r.interviewNext({ limit: -1 }).questions.length, 1);
    assert.equal(cli(['events', '--limit=4'], { dir }).events.length, 4);
    assert.equal(cli(['events', '--limit', '0'], { dir }).events.length, 50);
  } finally {
    done();
  }
});

test('воронка: пустая company - UserError; update + move атомарны', () => {
  const { r, done } = setup();
  try {
    const job = r.trackerAdd({ company: 'Acme', stage: 'applied' });
    for (const company of ['', '   ', null]) {
      assert.throws(() => r.trackerUpdate(job.id, { company }), UserError, JSON.stringify(company));
    }
    assert.equal(r.trackerUpdate(job.id, { company: '  Beta ' }).company, 'Beta');
    // неверная стадия откатывает правку полей
    assert.throws(() => r.trackerUpdate(job.id, { notes: 'n', stage: 'nope' }), UserError);
    assert.equal(r.trackerList().items[0].notes, null);
    const moved = r.trackerUpdate(job.id, { notes: 'n2', stage: 'hr' });
    assert.equal(moved.stage, 'hr');
    assert.equal(moved.notes, 'n2');
    assert.equal(r.events({ kind: 'tracker.move' }).events.length, 1);
    // после ошибки соединение не застряло в транзакции
    assert.equal(r.trackerMove(job.id, 'tech').stage, 'tech');
  } finally {
    done();
  }
});

test('review: состояние карточки читается в транзакции, два процесса подряд копят reps', () => {
  const { dir, r, done } = setup();
  const r2 = new Recall(dir, { now: clock() });
  try {
    const id = r.due({ limit: 1 }).cards[0].id;
    r.review(id, 3);
    r2.review(id, 3);
    assert.equal(r.db.prepare('SELECT reps FROM card_state WHERE card_id = ?').get(id).reps, 2);
    assert.equal(r.db.prepare('SELECT COUNT(*) AS n FROM review_log WHERE card_id = ?').get(id).n, 2);
  } finally {
    r2.close();
    done();
  }
});

test('попытки: в БД шкала 0..100, наружу 0..1', () => {
  const { r, done } = setup();
  try {
    const cases = [[0.8, 80], [80, 80], [1, 100], [100, 100], [0, 0], [150, 100], [-5, 0]];
    for (const [input, stored] of cases) {
      const a = r.attemptAdd('fund-url-shortener', { score: input });
      assert.equal(r.db.prepare('SELECT score FROM trainer_attempts WHERE id = ?').get(a.id).score, stored, String(input));
      assert.equal(a.score, stored / 100);
    }
    assert.equal(r.attemptAdd('fund-url-shortener', {}).score, null);
    const att = r.attempts({ trainer: 'fund-url-shortener' }).attempts;
    assert.ok(att.every((x) => x.score == null || (x.score >= 0 && x.score <= 1)));
    const avg = r.progress().trainers.avg_score;
    assert.ok(avg > 0 && avg <= 1, String(avg));
    assert.equal(r.trainersList().trainers.find((t) => t.id === 'fund-url-shortener').best, 1);
  } finally {
    done();
  }
});
