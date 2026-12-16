'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeMastery, MASTERED } = require('../lib/mastery');
const fsrs = require('../lib/fsrs');

const graph = {
  nodes: [
    { id: 'a', competencies: ['x'] },
    { id: 'b', competencies: ['y'] },
    { id: 'c' },
  ],
  edges: [
    { from: 'a', to: 'b', type: 'requires' },
    { from: 'b', to: 'c', type: 'related' },
  ],
};
const now = new Date('2026-12-16T09:00:00Z');

test('без активности: корень available, зависимый locked, related не блокирует', () => {
  const m = computeMastery({ graph, now });
  assert.equal(m.get('a').status, 'available');
  assert.equal(m.get('b').status, 'locked');
  assert.deepEqual(m.get('b').blocked_by, ['a']);
  assert.equal(m.get('c').status, 'available');
});

test('компетенция без наблюдений - не сигнал; с наблюдениями - сигнал', () => {
  let m = computeMastery({ graph, competencies: { x: { p_known: 0.95, observations: 0 } }, now });
  assert.equal(m.get('a').mastery, 0);
  m = computeMastery({ graph, competencies: { x: { p_known: 0.95, observations: 3 } }, now });
  assert.equal(m.get('a').status, 'mastered');
  assert.equal(m.get('b').status, 'available');
});

test('карточка, повторённая 1 раз на Good, ещё не делает узел освоенным', () => {
  const card = fsrs.review(null, 3, new Date(now.getTime() - 3600000)).card;
  const m = computeMastery({ graph, cards: [{ id: 'k1', node: 'c' }], cardStates: new Map([['k1', card]]), now });
  assert.ok(m.get('c').mastery < 0.5, String(m.get('c').mastery));
  assert.equal(m.get('c').status, 'learning');
});

test('тренажёр 0..100 нормируется, частичный результат - learning', () => {
  const m = computeMastery({ graph, trainers: [{ id: 't', nodes: ['a'] }], trainerBest: new Map([['t', 50]]), now });
  assert.equal(m.get('a').mastery, 0.5);
  assert.equal(m.get('a').status, 'learning');
  assert.equal(m.get('b').status, 'locked');
});

test('карточки: свежие повторения дают высокую retrievability, веса перенормируются', () => {
  const card = fsrs.review(null, 4, new Date(now.getTime() - 3600000)).card;
  const m = computeMastery({
    graph,
    cards: [{ id: 'k1', node: 'a' }, { id: 'k2', node: 'a' }],
    cardStates: new Map([['k1', card], ['k2', card]]),
    trainers: [{ id: 't', nodes: ['a'] }],
    trainerBest: new Map([['t', 1]]),
    now,
  });
  assert.ok(m.get('a').mastery >= MASTERED, String(m.get('a').mastery));
  assert.equal(m.get('a').cards.reviewed, 2);
  assert.equal(m.get('a').status, 'mastered');
});
