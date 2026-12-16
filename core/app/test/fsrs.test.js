'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fsrs = require('../lib/fsrs');

const DAY = 86400000;
const t0 = new Date('2026-12-16T09:00:00Z');

test('новая карточка: начальная стабильность = w[g-1], интервалы растут с оценкой', () => {
  const iv = fsrs.preview(null, t0);
  assert.equal(iv[1], 10 * 60 * 1000);
  assert.ok(iv[2] < iv[3] && iv[3] < iv[4], JSON.stringify(iv));
  const { card } = fsrs.review(null, 3, t0);
  assert.equal(card.stability, fsrs.DEFAULT_W[2]);
  assert.equal(card.state, fsrs.STATE.review);
  assert.equal(card.reps, 1);
});

test('при запрошенной удержанности 0.9 интервал ~ стабильности', () => {
  for (const s of [1, 5, 30, 200]) assert.equal(fsrs.nextIntervalDays(s), Math.round(s));
  assert.ok(Math.abs(fsrs.retrievability(10, 10) - 0.9) < 1e-9);
});

test('retrievability убывает со временем и равна 1 сразу после повторения', () => {
  assert.equal(fsrs.retrievability(0, 5), 1);
  assert.ok(fsrs.retrievability(5, 5) > fsrs.retrievability(20, 5));
  assert.equal(fsrs.cardRetrievability(null, t0), 0);
});

test('сложность: Again повышает, Easy понижает, в пределах 1..10', () => {
  const d = 5;
  assert.ok(fsrs.nextDifficulty(d, 1) > d);
  assert.ok(fsrs.nextDifficulty(d, 4) < d);
  for (const g of [1, 2, 3, 4]) {
    assert.ok(fsrs.initDifficulty(g) >= 1 && fsrs.initDifficulty(g) <= 10);
    assert.ok(fsrs.nextDifficulty(10, 1) <= 10 && fsrs.nextDifficulty(1, 4) >= 1);
  }
});

test('успешные повторения в срок растят стабильность, забывание - роняет и считает lapse', () => {
  let { card } = fsrs.review(null, 3, t0);
  let now = new Date(t0);
  const stab = [card.stability];
  for (let i = 0; i < 4; i++) {
    now = new Date(Date.parse(card.due));
    ({ card } = fsrs.review(card, 3, now));
    stab.push(card.stability);
  }
  for (let i = 1; i < stab.length; i++) assert.ok(stab[i] > stab[i - 1], stab.join(','));
  now = new Date(Date.parse(card.due));
  const before = card.stability;
  const r = fsrs.review(card, 1, now);
  assert.ok(r.card.stability < before);
  assert.equal(r.card.lapses, 1);
  assert.equal(r.card.state, fsrs.STATE.relearning);
  assert.equal(Date.parse(r.card.due) - now.getTime(), 10 * 60 * 1000);
});

test('повтор в тот же день - краткосрочная стабильность, Good после Again возвращает в review', () => {
  const a = fsrs.review(null, 1, t0).card;
  assert.equal(a.state, fsrs.STATE.learning);
  const b = fsrs.review(a, 3, new Date(t0.getTime() + 600000)).card;
  assert.equal(b.state, fsrs.STATE.review);
  assert.ok(b.stability > a.stability);
});

test('оценка вне 1..4 - ошибка', () => {
  assert.throws(() => fsrs.review(null, 0, t0));
  assert.throws(() => fsrs.review(null, 5, t0));
});

test('интервал ограничен maximumInterval', () => {
  const s = fsrs.createScheduler({ maximumInterval: 30 });
  assert.equal(s.nextIntervalDays(1000), 30);
  assert.ok(DAY > 0);
});
