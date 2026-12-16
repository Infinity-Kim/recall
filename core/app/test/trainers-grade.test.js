'use strict';
// Проверка тренажёров estimate, scenario, order (lib/schema-grade.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../lib/schema-grade.js');
const { fixture } = require('./trainers-helpers.js');

test('parseNumber: пробелы, запятая, суффиксы, мусор', () => {
  assert.equal(G.parseNumber('10 500'), 10500);
  assert.equal(G.parseNumber('1,5'), 1.5);
  assert.equal(G.parseNumber('10k'), 10000);
  assert.equal(G.parseNumber('2 млн'), 2e6);
  assert.equal(G.parseNumber('3 тыс'), 3000);
  assert.equal(G.parseNumber('7.3e3'), 7300);
  assert.equal(G.parseNumber(42), 42);
  assert.equal(G.parseNumber(''), null);
  assert.equal(G.parseNumber('abc'), null);
  assert.equal(G.parseNumber(null), null);
  assert.equal(G.parseNumber(NaN), null);
});

test('withinTolerance: граница допуска включительно, ноль', () => {
  assert.ok(G.withinTolerance(130, 100, 0.3));
  assert.ok(G.withinTolerance(70, 100, 0.3));
  assert.ok(!G.withinTolerance(131, 100, 0.3));
  assert.ok(G.withinTolerance(0.1, 0, 0.25));
  assert.ok(!G.withinTolerance(null, 100, 0.3));
});

test('estimate: эталонные ответы - 100, мимо и пусто - 0', () => {
  const t = fixture('estimate-feed');
  const right = G.gradeEstimate(t, t.questions.map((q) => String(q.answer)));
  assert.equal(right.score, 100);
  assert.equal(right.correct, t.questions.length);
  const wrong = G.gradeEstimate(t, t.questions.map((q) => q.answer * 10));
  assert.equal(wrong.score, 0);
  assert.equal(wrong.items[0].ratio, 10);
  const blank = G.gradeEstimate(t, []);
  assert.equal(blank.score, 0);
  assert.ok(blank.items.every((x) => x.empty));
  const half = G.gradeEstimate(t, ['3 400', '10k', '100', null, '7 000']);
  assert.equal(half.correct, 3);
  assert.equal(half.score, 60);
});

test('scenario: верные первые выборы, частично, без ответа', () => {
  const t = fixture('scenario-replica-lag');
  const good = t.steps.map((s) => s.options.findIndex((o) => o.correct));
  assert.equal(G.gradeScenario(t, good).score, 100);
  const one = G.gradeScenario(t, [good[0], (good[1] + 1) % 3, null]);
  assert.equal(one.correct, 1);
  assert.equal(one.score, 33);
  assert.equal(one.items[2].picked, null);
  assert.ok(one.items[1].why.length > 0);
});

test('order: верный порядок, один сдвиг, обратный, неполный', () => {
  const t = fixture('order-migration');
  const n = t.items.length;
  const id = [...Array(n).keys()];
  const exact = G.gradeOrder(t, id);
  assert.equal(exact.score, 100);
  assert.ok(exact.exact);
  // последний шаг поставлен первым: 5 из 6 сохраняют взаимный порядок
  const shifted = G.gradeOrder(t, [n - 1, ...id.slice(0, n - 1)]);
  assert.equal(shifted.lis, n - 1);
  assert.equal(shifted.in_place, 0);
  assert.equal(shifted.score, Math.round((100 * (n - 1)) / n));
  const rev = G.gradeOrder(t, [...id].reverse());
  assert.equal(rev.lis, 1);
  assert.equal(G.gradeOrder(t, [0, 1]).valid, false);
  assert.equal(G.gradeOrder(t, [0, 0, 1, 2, 3, 4]).score, 0);
});

test('shuffledOrder: перестановка, детерминирована, не исходный порядок', () => {
  for (let n = 2; n < 9; n++) {
    for (const seed of ['a', 'b', 1, 2]) {
      const o = G.shuffledOrder(n, seed);
      assert.equal(new Set(o).size, n);
      assert.ok(!o.every((v, i) => v === i));
      assert.deepEqual(o, G.shuffledOrder(n, seed));
    }
  }
  assert.deepEqual(G.shuffledOrder(1, 'x'), [0]);
});

test('grade: диспетчер по типу и отказ для schema', () => {
  const t = fixture('order-migration');
  assert.equal(G.grade(t, { order: [...Array(t.items.length).keys()] }).score, 100);
  assert.throws(() => G.grade({ type: 'schema' }, {}), /schema-validate/);
});
